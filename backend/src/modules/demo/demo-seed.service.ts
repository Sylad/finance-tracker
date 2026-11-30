import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { atomicWriteJsonSync } from '../../common/atomic-write';
import { Loan } from '../../models/loan.model';
import { MonthlyStatement } from '../../models/monthly-statement.model';
import { buildYearlySummary } from '../storage/yearly-summary.builder';
import { capUploadDates, monthsToShift, shiftDemoFixtures } from './demo-date-shift';
import {
  attachDemoInstallmentDebit,
  buildDemoInstallmentLoan,
  DEMO_INSTALLMENT_ID,
  upsertDemoInstallmentDebit,
} from './demo-installment';
import { RequestDataDirService } from './request-data-dir.service';

/** Un tick par heure suffit à suivre le changement de jour sans lire les fixtures à chaque requête. */
const REFRESH_INTERVAL_MS = 60 * 60 * 1000;

@Injectable()
export class DemoSeedService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(DemoSeedService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly config: ConfigService,
    private readonly dataDir: RequestDataDirService,
  ) {}

  /**
   * Fixtures recalées (L63) : leur dernier relevé devient le mois précédant la
   * date du jour. Le décalage retenu est renvoyé pour être mémorisé (`.shift`),
   * avec l'empreinte du fichier de fixtures (`.fixtures`, L98).
   */
  private loadFixtures(): { fixtures: Record<string, unknown>; shift: number; fingerprint: string } {
    const fixturePath = path.join(__dirname, 'demo-fixtures.json');
    const text = fs.readFileSync(fixturePath, 'utf-8');
    const raw = JSON.parse(text) as Record<string, unknown>;
    const last = (raw.statements as MonthlyStatement[]).reduce((a, s) =>
      s.year * 12 + s.month > a.year * 12 + a.month ? s : a,
    );
    const shift = monthsToShift(last.year, last.month, new Date());
    const now = new Date();
    const shifted = shiftDemoFixtures(raw, shift);
    const installment = attachDemoInstallmentDebit(shifted.statements as MonthlyStatement[], buildDemoInstallmentLoan(now));
    return {
      fixtures: capUploadDates(
        { ...shifted, statements: installment.statements, loans: [...(shifted.loans as unknown[]), installment.loan] },
        now,
      ),
      shift,
      fingerprint: createHash('sha256').update(text).digest('hex'),
    };
  }

  private readMarker(demoDir: string, name: '.shift' | '.fixtures'): string | null {
    try {
      return fs.readFileSync(path.join(demoDir, name), 'utf-8');
    } catch {
      return null;
    }
  }

  /**
   * Aucun client n'appelle `POST /demo/seed` sur une démo déjà amorcée : le
   * rattrapage L62 et le recalage des dates (L63) se jouent donc au démarrage
   * du backend, puis toutes les heures (L147) — le paiement en plusieurs fois
   * est daté du jour, sans cela son échéance passait « en retard » le lendemain
   * d'un démarrage.
   */
  onApplicationBootstrap(): void {
    this.refreshIfSeeded();
    this.timer = setInterval(() => this.refreshIfSeeded(), REFRESH_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  private refreshIfSeeded(): void {
    const demoDir = path.join(this.config.get<string>('dataDir')!, 'demo');
    if (!fs.existsSync(path.join(demoDir, '.seeded'))) return;
    try {
      this.refreshSeeded(demoDir);
    } catch (e) {
      this.logger.warn(`Rattrapage de la démo impossible : ${(e as Error).message}`);
    }
  }

  async seed(force = false): Promise<{ seeded: boolean; reason?: string }> {
    const demoDir = path.join(this.config.get<string>('dataDir')!, 'demo');
    const sentinel = path.join(demoDir, '.seeded');
    if (!force && fs.existsSync(sentinel)) {
      this.refreshSeeded(demoDir);
      return { seeded: false, reason: 'already-seeded' };
    }
    fs.mkdirSync(path.join(demoDir, 'statements', 'archive'), { recursive: true });
    fs.mkdirSync(path.join(demoDir, 'yearly'), { recursive: true });
    fs.mkdirSync(path.join(demoDir, 'uploads'), { recursive: true });

    this.writeAll(demoDir, this.loadFixtures());
    this.logger.log(`Demo seeded at ${demoDir}`);
    return { seeded: true };
  }

  /**
   * Démo déjà amorcée : si le décalage des dates n'est plus celui du jour
   * (mois écoulé, ou démo antérieure à L63) ou si les fixtures ont changé
   * (empreinte `.fixtures` différente ou absente, L98), les données
   * synthétiques sont réécrites ; sinon seuls les fichiers absents sont
   * rattrapés (L62).
   */
  private refreshSeeded(demoDir: string): void {
    const loaded = this.loadFixtures();
    if (
      this.readMarker(demoDir, '.shift') === String(loaded.shift) &&
      this.readMarker(demoDir, '.fixtures') === loaded.fingerprint
    ) {
      this.writeHistory(demoDir, loaded.fixtures, false);
      this.refreshInstallment(demoDir, loaded.fixtures);
      this.restoreHolderReviews(demoDir, loaded.fixtures);
      return;
    }
    for (const f of fs.readdirSync(path.join(demoDir, 'statements'))) {
      if (f.endsWith('.json')) fs.rmSync(path.join(demoDir, 'statements', f));
    }
    // Bilans de l'ancien décalage : writeHistory ne réécrit que ceux du nouveau.
    for (const f of fs.existsSync(path.join(demoDir, 'yearly')) ? fs.readdirSync(path.join(demoDir, 'yearly')) : []) {
      if (f.endsWith('.json')) fs.rmSync(path.join(demoDir, 'yearly', f));
    }
    this.writeAll(demoDir, loaded);
    this.logger.log(`Demo réécrite à ${demoDir} (décalage de ${loaded.shift} mois, fixtures ${loaded.fingerprint.slice(0, 8)})`);
  }

  /**
   * Le paiement en plusieurs fois (L146) est daté du jour, pas d'un décalage
   * de mois : il est remplacé à chaque démarrage puis chaque heure, le reste de loans.json intact.
   * Le débit de son échéance 1 (L150), dans le relevé du mois, suit la même date.
   */
  private refreshInstallment(demoDir: string, f: Record<string, unknown>): void {
    const file = path.join(demoDir, 'loans.json');
    const fresh = (f.loans as { id: string }[]).find((l) => l.id === DEMO_INSTALLMENT_ID);
    try {
      const current = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      if (!Array.isArray(current) || !fresh) return;
      atomicWriteJsonSync(file, [...current.filter((l: { id?: string }) => l?.id !== DEMO_INSTALLMENT_ID), fresh]);
      const occurrence = (fresh as unknown as Loan).occurrencesDetected[0];
      const stmtFile = occurrence && path.join(demoDir, 'statements', `${occurrence.statementId}.json`);
      if (stmtFile && fs.existsSync(stmtFile)) {
        const stmt = JSON.parse(fs.readFileSync(stmtFile, 'utf8')) as MonthlyStatement;
        atomicWriteJsonSync(stmtFile, upsertDemoInstallmentDebit(stmt, occurrence));
      }
    } catch (e) {
      this.logger.warn(`Recalage du paiement en plusieurs fois impossible : ${(e as Error).message}`);
    }
  }

  /**
   * L204 : la démo montre l'encadré « Titulaire à vérifier » (L202). Un
   * visiteur qui tranche (valider le nom lu, le laisser de côté) le fait
   * disparaître : à chaque rafraîchissement, le titulaire et la revue des
   * fixtures sont remis en place, le reste du relevé intact.
   */
  private restoreHolderReviews(demoDir: string, f: Record<string, unknown>): void {
    for (const fixture of f.statements as MonthlyStatement[]) {
      if (!fixture.accountHolderReview) continue;
      const file = path.join(demoDir, 'statements', `${fixture.id}.json`);
      try {
        const stmt = JSON.parse(fs.readFileSync(file, 'utf8')) as MonthlyStatement;
        const intact =
          stmt.accountHolder === fixture.accountHolder &&
          !stmt.accountHolderConfirmedAt &&
          JSON.stringify(stmt.accountHolderReview) === JSON.stringify(fixture.accountHolderReview);
        if (intact) continue;
        delete stmt.accountHolderConfirmedAt;
        atomicWriteJsonSync(file, { ...stmt, accountHolder: fixture.accountHolder, accountHolderReview: fixture.accountHolderReview });
      } catch (e) {
        this.logger.warn(`Remise en place du titulaire à vérifier impossible : ${(e as Error).message}`);
      }
    }
  }

  private writeAll(demoDir: string, loaded: { fixtures: Record<string, unknown>; shift: number; fingerprint: string }): void {
    const f = loaded.fixtures;
    for (const stmt of f.statements as { id: string }[]) {
      atomicWriteJsonSync(path.join(demoDir, 'statements', `${stmt.id}.json`), stmt);
    }
    this.writeHistory(demoDir, f, true);
    atomicWriteJsonSync(path.join(demoDir, 'savings-accounts.json'), f['savings-accounts']);
    atomicWriteJsonSync(path.join(demoDir, 'loans.json'), f.loans);
    atomicWriteJsonSync(path.join(demoDir, 'loan-suggestions.json'), f['loan-suggestions']);
    atomicWriteJsonSync(path.join(demoDir, 'declarations.json'), f.declarations);
    atomicWriteJsonSync(path.join(demoDir, 'budgets.json'), f.budgets);
    fs.writeFileSync(path.join(demoDir, '.shift'), String(loaded.shift));
    fs.writeFileSync(path.join(demoDir, '.fixtures'), loaded.fingerprint);
    fs.writeFileSync(path.join(demoDir, '.seeded'), new Date().toISOString());
  }

  /**
   * Historique des imports et bilans des années révolues (comme l'archivage de
   * StorageService : sans eux /upload et /yearly restaient vides). `overwrite`
   * faux = n'écrit que ce qui manque.
   */
  private writeHistory(demoDir: string, f: Record<string, unknown>, overwrite: boolean): void {
    const write = (file: string, data: unknown) => {
      if (overwrite || !fs.existsSync(file)) atomicWriteJsonSync(file, data);
    };
    // Un bilan écrit avant L65 (monthlyCashFlow) ou L104 (savingsDeposited)
    // n'a pas ces champs, et la démo n'a pas d'archive d'où les recalculer
    // (StorageService.withCashFlow) : on le réécrit depuis les relevés.
    const writeYearly = (file: string, data: unknown) => {
      const stale = () => {
        try {
          const written = JSON.parse(fs.readFileSync(file, 'utf8'));
          return !('monthlyCashFlow' in written) || !('savingsDeposited' in written);
        } catch {
          return true;
        }
      };
      if (overwrite || !fs.existsSync(file) || stale()) atomicWriteJsonSync(file, data);
    };
    fs.mkdirSync(path.join(demoDir, 'yearly'), { recursive: true });
    write(path.join(demoDir, 'import-logs.json'), f['import-logs']);
    const statements = f.statements as MonthlyStatement[];
    const lastYear = Math.max(...statements.map((s) => s.year));
    // Bilan de chaque année révolue ; recalée, la démo peut tenir toute dans
    // l'année en cours : le bilan est alors celui de cette année, calculé
    // depuis les mêmes relevés que /history (mêmes mois, même année).
    const years = new Set(statements.map((s) => s.year));
    const revolved = [...years].filter((y) => y < lastYear);
    const wanted = revolved.length > 0 ? revolved : [lastYear];
    // Un bilan d'une autre année (reste d'un recalage ou d'une démo plus
    // ancienne) sortirait dans /yearly avec des mois absents de /history.
    for (const f of fs.readdirSync(path.join(demoDir, 'yearly'))) {
      const m = /^(\d{4})\.json$/.exec(f);
      if (m && !wanted.includes(Number(m[1]))) fs.rmSync(path.join(demoDir, 'yearly', f));
    }
    for (const year of wanted) {
      const summary = buildYearlySummary(
        year,
        statements.filter((s) => s.year === year).sort((a, b) => a.month - b.month),
      );
      if (summary) writeYearly(path.join(demoDir, 'yearly', `${year}.json`), summary);
    }
  }

  async reset(): Promise<void> {
    const demoDir = path.join(this.config.get<string>('dataDir')!, 'demo');
    if (fs.existsSync(demoDir)) {
      fs.rmSync(demoDir, { recursive: true, force: true });
      this.logger.log(`Demo reset at ${demoDir}`);
    }
  }

  status(): { available: boolean; seeded: boolean; forced: boolean } {
    const available = this.config.get<boolean>('demoModeAvailable') ?? true;
    const sentinel = path.join(this.config.get<string>('dataDir')!, 'demo', '.seeded');
    return { available, seeded: fs.existsSync(sentinel), forced: this.dataDir.isForced() };
  }
}
