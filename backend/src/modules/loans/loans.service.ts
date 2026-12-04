import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { atomicWriteJson } from '../../common/atomic-write';
import { Loan, LoanInput, LoanOccurrence, LoanOccurrenceSource, LoanStatementSnapshot, AmortizationLine, LoanKind, InstallmentLine } from '../../models/loan.model';
import { EventBusService } from '../events/event-bus.service';
import { RequestDataDirService } from '../demo/request-data-dir.service';
import { StorageService } from '../storage/storage.service';
import { refsMatch, loanKind } from './loans-identity.helper';
import { applyLoanPatch } from './loans-merge-patch.helper';
import { matchExistingLoan } from './loans-matcher.helper';
import { SuspiciousLoan, LastStatementRef, payInNSuspect, lastStatementRef, absentFromLastStatement } from './loans-suspicious.helper';
import { findDuplicateGroups, mergeLoansInto } from './loans-duplicates.helper';
import { creditGroups, averageAbs, splitLoanName, loanFromGroup } from './loans-split.helper';
import { monthKey } from '../../common/month-key';

export interface CreditStatementSnapshotInput {
  creditor: string;
  creditType: 'revolving' | 'classic';
  currentBalance: number;
  maxAmount?: number;
  monthlyPayment: number;
  endDate: string | null;
  taeg: number | null;
  statementDate: string;
}

/**
 * Priorité des sources d'occurrence pour la dédup mensuelle (plus haut = plus
 * prioritaire), partagée par `addOccurrence` et `mergeDuplicates`.
 * credit_statement = source canonique (émise par l'organisme prêteur), donc
 * elle remplace bank_statement et manual ; undefined = legacy = bank.
 */
export function occurrenceSourcePriority(s: LoanOccurrenceSource | undefined): number {
  if (s === 'credit_statement') return 3;
  if (s === 'bank_statement' || s === undefined) return 2;
  return 1; // manual
}

/**
 * Source d'un patch appliqué à un Loan. Détermine la priorité d'écrasement
 * dans `mergeLoanPatch` : user > amortization > credit_statement >
 * bank_statement > suggestion. Cf doc dans CLAUDE.md du repo.
 */
export type LoanPatchSource =
  | 'user'              // édition manuelle via formulaire
  | 'amortization'      // PDF tableau d'amortissement initial
  | 'credit_statement'  // PDF relevé mensuel crédit (Cofidis, Sofinco…)
  | 'bank_statement'    // analyse bank LBP via Claude
  | 'suggestion';       // suggestion Claude (recurringExpenses) auto-créée

/**
 * Patch partiel appliqué à un Loan via `mergeLoanPatch`. Tous les champs
 * sont optionnels — seul ce qui est défini est candidat à mise à jour.
 * `mergeLoanPatch` filtre selon la source quel champ peut écrire.
 */
export interface LoanPatch {
  creditor?: string;
  contractRef?: string;
  rumRefs?: string[];                  // additif (union, pas écrase)
  startDate?: string;
  endDate?: string;
  initialPrincipal?: number;
  monthlyPayment?: number;
  maxAmount?: number;
  usedAmount?: number;
  taeg?: number | null;
  amortizationSchedule?: AmortizationLine[];
  lastStatementSnapshot?: LoanStatementSnapshot;
  /** Type/kind reclassification depuis source PDF — credit_statement peut
   *  corriger un type erroné (ex. classic→revolving) si l'user n'a pas
   *  validé manuellement. */
  type?: 'classic' | 'revolving';
  kind?: LoanKind;
}

/**
 * Signaux disponibles pour identifier un Loan existant à partir d'une
 * source d'import (relevé crédit, tableau d'amortissement, suggestion
 * Claude). Tous optionnels — la méthode `findExistingLoan` essaie chaque
 * signal par ordre de spécificité décroissante.
 */
export interface MatchSignals {
  contractRef?: string | null;       // numéro de contrat (ou accountNumber côté credit_statement)
  rumNumber?: string | null;         // RUM SEPA
  creditor?: string | null;          // organisme prêteur
  monthlyAmount?: number | null;     // mensualité (pour matching heuristique)
  initialPrincipal?: number | null;  // capital initial (plans d'amortissement)
  endDate?: string | null;           // date de fin (plans d'amortissement)
  description?: string | null;       // libellé de transaction (pour matchPattern regex)
}

/**
 * Résultat d'un match : le Loan trouvé, le niveau de confiance (high/medium/low)
 * et la raison textuelle (debug + UI).
 */
export interface MatchResult {
  loan: Loan;
  confidence: 'high' | 'medium' | 'low';
  reason: string;
}

/**
 * Payload extrait par AmortizationService.analyzeAmortization() — utilisé
 * par LoansService.applyAmortizationSchedule pour pré-remplir un Loan.
 */
export interface AmortizationSnapshotInput {
  creditor: string;
  initialPrincipal: number;
  monthlyPayment: number;
  startDate: string;
  endDate: string;
  taeg?: number | null;
  accountNumber?: string | null;
  schedule: AmortizationLine[];
}

export type LoanHealth = 'complete' | 'partial' | 'gap';

export interface OccurrenceInput {
  statementId: string;
  date: string;
  amount: number;
  transactionId: string | null;
  description?: string;
  source?: LoanOccurrenceSource;
}

@Injectable()
export class LoansService {
  private readonly logger = new Logger(LoansService.name);

  constructor(
    private readonly dataDir: RequestDataDirService,
    private readonly bus: EventBusService,
    private readonly storage: StorageService,
  ) {}

  private get filepath(): string {
    return path.resolve(this.dataDir.getDataDir(), 'loans.json');
  }

  /**
   * Lecture avec cache (L13 t1) : un scan d'import relisait et reparsait
   * `loans.json` des dizaines de fois. Le cache est validé par la signature du
   * fichier (mtime, taille, inode — l'écriture atomique change l'inode), donc
   * une écriture externe (seed démo, restauration) est vue. Clé = chemin, donc
   * le dossier démo isolé a son propre cache. Chaque appel reçoit une COPIE :
   * les appelants mutent puis `persist` ; une mutation abandonnée ne doit pas
   * corrompre le cache.
   */
  private readonly cache = new Map<string, { sig: string; data: Loan[] }>();

  private static fileSig(st: fs.Stats): string {
    return `${st.mtimeMs}|${st.size}|${st.ino}`;
  }

  async getAll(): Promise<Loan[]> {
    const file = this.filepath;
    try {
      const sig = LoansService.fileSig(await fs.promises.stat(file));
      const hit = this.cache.get(file);
      if (hit && hit.sig === sig) return structuredClone(hit.data);
      const c = await fs.promises.readFile(file, 'utf8');
      const data = JSON.parse(c) as Loan[];
      this.cache.set(file, { sig, data });
      return structuredClone(data);
    } catch (err: unknown) {
      this.cache.delete(file);
      const e = err as NodeJS.ErrnoException;
      if (e?.code !== 'ENOENT') {
        this.logger.warn(`Failed to read ${file}: ${e?.message ?? err}`);
      }
      return [];
    }
  }

  async getOne(id: string): Promise<Loan> {
    const l = (await this.getAll()).find((x) => x.id === id);
    if (!l) throw new NotFoundException(`Crédit ${id} introuvable`);
    return l;
  }

  async create(input: LoanInput): Promise<Loan> {
    const all = await this.getAll();
    const now = new Date().toISOString();
    const loan: Loan = { ...input, id: randomUUID(), occurrencesDetected: [], createdAt: now, updatedAt: now };
    all.push(loan);
    await this.persist(all);
    this.logger.log(`Created loan ${loan.id} (${loan.name})`);
    return loan;
  }

  async update(id: string, input: LoanInput): Promise<Loan> {
    const all = await this.getAll();
    const idx = all.findIndex((l) => l.id === id);
    if (idx === -1) throw new NotFoundException(`Crédit ${id} introuvable`);
    all[idx] = {
      ...all[idx],
      ...input,
      id: all[idx].id,
      occurrencesDetected: all[idx].occurrencesDetected,
      createdAt: all[idx].createdAt,
      updatedAt: new Date().toISOString(),
    };
    await this.persist(all);
    return all[idx];
  }

  async delete(id: string): Promise<void> {
    const all = await this.getAll();
    const target = all.find((l) => l.id === id);
    if (!target) throw new NotFoundException(`Crédit ${id} introuvable`);
    this.logger.log(
      `Deleting loan ${id} (${target.name}) — ${target.occurrencesDetected.length} occurrences, usedAmount=${target.usedAmount ?? 'n/a'}`,
    );
    await this.persist(all.filter((l) => l.id !== id));
  }

  /**
   * Ajoute une occurrence à un loan, avec dédup multi-niveau :
   *
   * 1. Dédup stricte sur (statementId, transactionId) — empêche un même
   *    relevé de réinjecter la même transaction au re-scan.
   * 2. Dédup mensuelle sur (loanId, YYYY-MM) — empêche le double-comptage
   *    quand la mensualité apparaît dans un relevé compte ET un relevé
   *    crédit (typique : 1-3 jours d'écart). La nouvelle occurrence
   *    remplace l'existante uniquement si elle a une priorité de source
   *    supérieure : credit_statement > bank_statement > manual.
   */
  async addOccurrence(
    id: string,
    occ: OccurrenceInput,
  ): Promise<Loan> {
    const all = await this.getAll();
    const loan = all.find((l) => l.id === id);
    if (!loan) throw new NotFoundException(`Crédit ${id} introuvable`);
    if (this.applyOccurrence(loan, occ)) await this.persist(all);
    return loan;
  }

  /**
   * Même règles que `addOccurrence`, appliquées dans l'ordre à un lot sur UN
   * SEUL read-modify-write (L13 t1) : une seule lecture, une seule écriture,
   * un seul `loans-changed`. Aucune écriture si le lot ne change rien.
   */
  async addOccurrences(id: string, occs: OccurrenceInput[]): Promise<Loan> {
    const all = await this.getAll();
    const loan = all.find((l) => l.id === id);
    if (!loan) throw new NotFoundException(`Crédit ${id} introuvable`);
    let changed = false;
    for (const occ of occs) changed = this.applyOccurrence(loan, occ) || changed;
    if (changed) await this.persist(all);
    return loan;
  }

  private applyOccurrence(loan: Loan, occ: OccurrenceInput): boolean {
    const source: LoanOccurrenceSource = occ.source ?? 'bank_statement';

    // Niveau 1 : dédup stricte (statementId, transactionId)
    const dupKey = (o: { statementId: string; transactionId: string | null }) =>
      `${o.statementId}|${o.transactionId ?? ''}`;
    const newKey = dupKey(occ);
    if (loan.occurrencesDetected.some((o) => dupKey(o) === newKey)) {
      this.logger.debug(`Skipping exact duplicate occurrence on loan ${loan.id} (${newKey})`);
      return false;
    }

    // Niveau 2 : dédup mensuelle (YYYY-MM, loanId) — gère les décalages temporels.
    // Ne s'applique qu'aux DÉBITS (invariant "1 débit/mois") : les tirages
    // (amount > 0) peuvent être multiples dans le mois et ne bloquent pas la
    // mensualité du même mois.
    if (occ.amount > 0) {
      loan.occurrencesDetected.push({ id: randomUUID(), ...occ, source });
      if (LoansService.tracksBalance(loan)) {
        loan.usedAmount = Math.round((loan.usedAmount + occ.amount) * 100) / 100;
      }
      loan.updatedAt = new Date().toISOString();
      return true;
    }
    // Un remboursement anticipé n'est pas une mensualité : il échappe à
    // l'invariant "1 débit/mois" dans les deux sens (il n'est pas bloqué par
    // la mensualité du mois, et ne bloque pas celle-ci).
    const newMonth = monthKey(occ.date);
    const existingSameMonth =
      source === 'early_repayment'
        ? undefined
        : loan.occurrencesDetected.find(
            (o) => o.amount < 0 && o.source !== 'early_repayment' && monthKey(o.date) === newMonth,
          );
    if (existingSameMonth && !this.replaceMonthlyDebit(loan, existingSameMonth, source, newMonth)) return false;

    loan.occurrencesDetected.push({ id: randomUUID(), ...occ, source, recordedAt: new Date().toISOString() });
    // Décrément d'encours : PAS pour une occurrence credit_statement (le
    // snapshot officiel qui l'accompagne pose déjà usedAmount = solde du
    // relevé, mensualité incluse — la décrémenter en plus = double comptage,
    // review 2026-08-13), et PAS pour un débit daté ≤ statementDate du
    // dernier relevé de crédit (déjà dans la baseline — miroir du garde
    // `afterBaseline` des tirages).
    if (LoansService.tracksBalance(loan) && source !== 'credit_statement' && LoansService.afterBaseline(loan, occ.date)) {
      loan.usedAmount = Math.max(0, Math.round((loan.usedAmount - Math.abs(occ.amount)) * 100) / 100);
    }
    loan.updatedAt = new Date().toISOString();
    return true;
  }

  /** Revolving dont l'encours est suivi : les mouvements le font varier. */
  private static tracksBalance(loan: Loan): loan is Loan & { usedAmount: number } {
    return loan.type === 'revolving' && loan.usedAmount != null;
  }

  /** Date postérieure à la baseline (statementDate du dernier relevé de crédit), ou pas de baseline. */
  private static afterBaseline(loan: Loan, date: string): boolean {
    const baseline = loan.lastStatementSnapshot?.extractedValues?.statementDate;
    return !baseline || date > baseline;
  }

  /**
   * Dédup mensuelle : la nouvelle occurrence remplace celle du mois seulement
   * si sa source est plus prioritaire (retourne false sinon : rien ne change).
   */
  private replaceMonthlyDebit(
    loan: Loan,
    existing: LoanOccurrence,
    source: LoanOccurrenceSource,
    month: string,
  ): boolean {
    if (occurrenceSourcePriority(source) <= occurrenceSourcePriority(existing.source)) {
      this.logger.debug(
        `Skipping occurrence on loan ${loan.id} for ${month} — existing ${existing.source ?? 'bank'} has equal/higher priority`,
      );
      return false;
    }
    this.logger.log(`Replacing ${existing.source ?? 'bank'} occurrence with ${source} on loan ${loan.id} for ${month}`);
    loan.occurrencesDetected = loan.occurrencesDetected.filter((o) => o.id !== existing.id);
    // L'occurrence remplacée avait déjà décrémenté l'encours (hors relevé de
    // crédit et après la baseline) : on rend ce montant, sinon la nouvelle
    // occurrence le décrémente une seconde fois. Sauf si la remplaçante est
    // un relevé de crédit : son snapshot, appliqué juste avant (ordre réel de
    // l'import), a posé usedAmount = solde du relevé et écrasé ce décrément.
    // Un snapshot appliqué APRÈS l'enregistrement de l'occurrence a aussi
    // écrasé son décrément : rien à rendre (sans recordedAt, repli sur la date).
    const snapshotAt = loan.lastStatementSnapshot?.date;
    const overwritten = !!snapshotAt && !!existing.recordedAt && existing.recordedAt < snapshotAt;
    const counted =
      existing.source !== 'credit_statement' && source !== 'credit_statement' && !overwritten;
    if (LoansService.tracksBalance(loan) && counted && LoansService.afterBaseline(loan, existing.date)) {
      loan.usedAmount = Math.round((loan.usedAmount + Math.abs(existing.amount)) * 100) / 100;
    }
    return true;
  }

  async removeOccurrencesForStatement(statementId: string): Promise<void> {
    const all = await this.getAll();
    let dirty = false;
    for (const loan of all) {
      const removed = loan.occurrencesDetected.filter((o) => o.statementId === statementId);
      if (removed.length === 0) continue;
      loan.occurrencesDetected = loan.occurrencesDetected.filter((o) => o.statementId !== statementId);
      // Reverse des effets sur l'encours (miroir de addOccurrence — même
      // asymétrie corrigée que savings.removeMovementsForStatement) : sans ce
      // reverse, chaque cycle delete+réimport faisait dériver usedAmount
      // d'une mensualité (review 2026-08-13).
      const delta = LoansService.tracksBalance(loan) ? LoansService.removalDelta(loan, removed) : 0;
      if (delta !== 0) {
        loan.usedAmount = Math.max(0, Math.round((loan.usedAmount! + delta) * 100) / 100);
      }
      dirty = true;
      loan.updatedAt = new Date().toISOString();
    }
    if (dirty) await this.persist(all);
  }

  /** Variation d'encours quand on retire des occurrences : tirage → l'encours redescend, mensualité comptée → il remonte. */
  private static removalDelta(loan: Loan, removed: LoanOccurrence[]): number {
    let delta = 0;
    for (const o of removed) {
      if (o.amount > 0) delta -= o.amount;
      else if (o.source !== 'credit_statement' && LoansService.afterBaseline(loan, o.date)) delta += Math.abs(o.amount);
    }
    return delta;
  }

  async resetRevolving(id: string, newUsedAmount: number): Promise<Loan> {
    const all = await this.getAll();
    const idx = all.findIndex((l) => l.id === id);
    if (idx === -1) throw new NotFoundException(`Crédit ${id} introuvable`);
    if (all[idx].type !== 'revolving') throw new BadRequestException('Reset valide uniquement pour revolving');
    if (all[idx].maxAmount != null && newUsedAmount > all[idx].maxAmount) {
      throw new BadRequestException('usedAmount > maxAmount');
    }
    all[idx].usedAmount = newUsedAmount;
    all[idx].lastManualResetAt = new Date().toISOString();
    all[idx].updatedAt = new Date().toISOString();
    await this.persist(all);
    return all[idx];
  }

  async clearOccurrencesAndResetBalance(id: string, baselineUsedAmount?: number): Promise<void> {
    const all = await this.getAll();
    const idx = all.findIndex((l) => l.id === id);
    if (idx === -1) throw new NotFoundException(`Crédit ${id} introuvable`);
    const loan = all[idx];
    loan.occurrencesDetected = [];
    if (loan.type === 'revolving' && baselineUsedAmount !== undefined) {
      if (loan.maxAmount != null && baselineUsedAmount > loan.maxAmount) {
        throw new BadRequestException('baselineUsedAmount > maxAmount');
      }
      loan.usedAmount = baselineUsedAmount;
    }
    loan.updatedAt = new Date().toISOString();
    await this.persist(all);
  }

  /**
   * Découpe un loan en plusieurs sous-loans selon les groupes distincts
   * trouvés dans ses occurrencesDetected. La clé de groupement combine :
   * - le montant arrondi à l'euro
   * - une référence numérique extraite du libellé (numéro de contrat, IBAN
   *   destinataire, etc. — toute suite de >= 8 chiffres). Si pas de réf,
   *   le montant seul fait office de clé.
   *
   * Utile pour Klarna / Cofidis / Carrefour Banque qui ont N sous-prêts
   * distincts mensualisés séparément.
   */
  async splitByAmount(id: string): Promise<{ split: boolean; createdCount: number; groups: Array<{ key: string; amount: number; ref?: string; count: number }> }> {
    const all = await this.getAll();
    const idx = all.findIndex((l) => l.id === id);
    if (idx === -1) throw new NotFoundException(`Crédit ${id} introuvable`);
    const original = all[idx];
    if (original.occurrencesDetected.length < 2) {
      return { split: false, createdCount: 0, groups: [] };
    }

    // Débits uniquement : les montants positifs (avoirs, tirages) ne sont pas
    // des remboursements de crédit.
    const debits = original.occurrencesDetected.filter((o) => o.amount < 0);
    if (debits.length < 2) {
      return { split: false, createdCount: 0, groups: [] };
    }
    const groups = creditGroups(original.occurrencesDetected, debits);
    if (groups.size < 2) {
      const first = [...groups.values()][0];
      return { split: false, createdCount: 0, groups: [{ key: '0', amount: first?.amount ?? 0, ref: first?.ref, count: original.occurrencesDetected.length }] };
    }

    // Le plus gros groupe (en occurrences) reste sur l'original.
    const sorted = [...groups.values()].sort((a, b) => b.occurrences.length - a.occurrences.length);
    const [keepGroup, ...otherGroups] = sorted;

    // Update original : ne retirer QUE les occurrences migrées vers les
    // nouveaux loans. Les tirages (amount > 0) et les débits hors clusters
    // qualifiés restent sur l'original — les supprimer perdait l'historique
    // draws et permettait leur re-comptage au prochain replay (review
    // 2026-08-13).
    const movedIds = new Set(otherGroups.flatMap((g) => g.occurrences.map((o) => o.id)));
    original.occurrencesDetected = original.occurrencesDetected.filter((o) => !movedIds.has(o.id));
    original.monthlyPayment = Math.round(averageAbs(keepGroup.occurrences) * 100) / 100;
    original.name = splitLoanName(original, original.monthlyPayment, keepGroup.ref);
    original.updatedAt = new Date().toISOString();

    // Un nouveau Loan par groupe restant
    const now = new Date().toISOString();
    for (const group of otherGroups) {
      const newLoan = loanFromGroup(original, group, now);
      all.push(newLoan);
      this.logger.log(`Split: created ${newLoan.name} from ${original.id} with ${group.occurrences.length} occurrences`);
    }
    await this.persist(all);
    return {
      split: true,
      createdCount: otherGroups.length,
      groups: [...groups.entries()].map(([key, g]) => ({ key, amount: g.amount, ref: g.ref || undefined, count: g.occurrences.length })),
    };
  }

  /**
   * Met à jour un loan à partir des valeurs extraites d'un relevé de crédit
   * (PDF analysé par Claude). Délégue à `mergeLoanPatch` avec source
   * 'credit_statement' qui applique les règles de priorité par champ.
   * Stocke le snapshot extrait dans `lastStatementSnapshot`.
   */
  async applyStatementSnapshot(
    id: string,
    extracted: CreditStatementSnapshotInput,
  ): Promise<Loan> {
    const all = await this.getAll();
    const idx = all.findIndex((l) => l.id === id);
    if (idx === -1) throw new NotFoundException(`Crédit ${id} introuvable`);
    const loan = all[idx];

    // Monotonie : un relevé plus ANCIEN que le snapshot déjà appliqué ne doit
    // jamais rembobiner l'encours (import multi-PDF dans le désordre — même
    // garde que le recalibrage épargne, review 2026-08-13).
    const existingDate = loan.lastStatementSnapshot?.extractedValues?.statementDate;
    if (existingDate && extracted.statementDate && extracted.statementDate < existingDate) {
      throw new BadRequestException(
        `Relevé du ${extracted.statementDate} ignoré : un relevé plus récent (${existingDate}) est déjà appliqué sur « ${loan.name} ».`,
      );
    }

    const snapshot: LoanStatementSnapshot = {
      date: new Date().toISOString(),
      source: 'pdf-import',
      extractedValues: {
        currentBalance: extracted.currentBalance,
        maxAmount: extracted.maxAmount,
        monthlyPayment: extracted.monthlyPayment,
        endDate: extracted.endDate,
        statementDate: extracted.statementDate,
        taeg: extracted.taeg,
      },
    };

    // Build patch — n'inclure que les champs définis (sinon mergeLoanPatch les
    // ignore). Pour un revolving on update maxAmount + usedAmount ; pour un
    // classic on update endDate uniquement (les autres champs revolving-only
    // sont irrelevant).
    const patch: LoanPatch = {
      monthlyPayment: extracted.monthlyPayment > 0 ? extracted.monthlyPayment : undefined,
      creditor: extracted.creditor || undefined,
      taeg: extracted.taeg ?? undefined,
      lastStatementSnapshot: snapshot,
      // Reclassification : si Claude détecte un creditType différent de ce
      // qu'on a déjà (ex. un Cofidis Crédit Pass mal classé 'classic' au
      // premier import, et le re-import révèle le vrai type 'revolving'),
      // mergeLoanPatch corrige le type. Skipped si l'user a déjà un kind
      // explicite (kind=installment), qui est plus précis que type.
      type: extracted.creditType,
    };
    if (extracted.creditType === 'revolving') {
      if (extracted.maxAmount != null && extracted.maxAmount > 0) {
        patch.maxAmount = extracted.maxAmount;
      }
      patch.usedAmount = Math.max(0, extracted.currentBalance);
    } else {
      // classic : on peut renseigner endDate si extraite ; idem startDate
      // (qui était bug avant — credit_statement peut écrire startDate si vide)
      if (extracted.endDate) patch.endDate = extracted.endDate;
    }

    LoansService.mergeLoanPatch(loan, patch, 'credit_statement');
    await this.persist(all);
    return loan;
  }

  /**
   * MERGE LOAN PATCH — applique un patch partiel à un Loan en respectant
   * les règles de priorité par champ et par source.
   *
   * Règles de priorité (du plus fort au plus faible) :
   *   user > amortization > credit_statement > bank_statement > suggestion
   *
   * Pour chaque champ du patch :
   *   - certains champs ne peuvent être écrits que par certaines sources
   *   - certains champs ne sont écrits que si l'existant est vide (preserve user)
   *   - rumRefs[] est additif (union, pas écrasement)
   *   - lastStatementSnapshot ne s'écrit que depuis credit_statement
   *   - amortizationSchedule ne s'écrit que depuis amortization
   *
   * Mute le loan en place et update `updatedAt`. NE PERSISTE PAS — le caller
   * doit appeler `persist()` après. C'est intentionnel pour permettre le
   * batching de plusieurs mutations dans une seule écriture.
   */
  static mergeLoanPatch(loan: Loan, patch: LoanPatch, source: LoanPatchSource): void {
    applyLoanPatch(loan, patch, source);
  }

  /**
   * MATCHER UNIFIÉ — point d'entrée unique pour identifier un Loan
   * existant à partir d'un set de signaux (extrait de relevé crédit,
   * tableau d'amortissement, ou suggestion bank statement Claude).
   *
   * Scoring confidence (descend dès qu'un match est trouvé) :
   *   high   : contractRef match tolérant (lowercase + strip espaces/tirets, substring)
   *   high   : rumNumber match dans rumRefs[] (même normalisation)
   *   medium : creditor exact (case-insensitive trim) ET monthlyAmount ±5%
   *   low    : description matche loan.matchPattern regex (et pas de meilleur match)
   *
   * Utilisé par tous les chemins (importCreditStatementsAuto,
   * importAmortization, autoCreateLoansFromSuggestions) via
   * ImportOrchestratorService pour éviter les doublons.
   */
  async findExistingLoan(signals: MatchSignals, loans?: Loan[]): Promise<MatchResult | null> {
    // `loans` : liste déjà lue par l'appelant (scan de détection : une lecture
    // par scan au lieu d'une par garde, L13 t2).
    const all = loans ?? (await this.getAll());
    if (all.length === 0) return null;
    return matchExistingLoan(signals, all);
  }

  /**
   * Détecte les Loans probablement créés à tort par un pattern pay-in-N
   * (paiements échelonnés 2-4 fois — Cofidis 4X CB, Alma 4X, Klarna 3X…).
   * Heuristique :
   *   1. name OU matchPattern matche PAY_IN_N_PATTERN → suspect
   *   2. OU : ≤4 occurrences distinctes ET sur ≤4 mois consécutifs ET
   *      pas d'occurrence depuis ≥60 jours
   *
   * Retourne la liste des candidats avec une raison (pour UI). Aucune
   * suppression — la décision est manuelle (cleanupSuspiciousLoans).
   */
  async getSuspiciousLoans(now?: string): Promise<SuspiciousLoan[]> {
    const today = now ?? new Date().toISOString().slice(0, 10);
    const todayMs = new Date(today + 'T00:00:00Z').getTime();
    const all = await this.getAll();
    const suspicious = all
      .map((loan) => payInNSuspect(loan, todayMs))
      .filter((s): s is SuspiciousLoan => s !== null);

    // Critère 3 : invariant "absent du dernier relevé" (sans relevé lisible,
    // le critère est sauté), pour les loans pas encore suspects.
    const last = await this.lastStatement();
    if (last) {
      const alreadySuspectIds = new Set(suspicious.map((s) => s.id));
      for (const loan of all) {
        if (alreadySuspectIds.has(loan.id)) continue;
        const absent = absentFromLastStatement(loan, last);
        if (absent) suspicious.push(absent);
      }
    }
    return suspicious;
  }

  /** Dernier relevé bancaire ; null sans relevé ou si la lecture échoue. */
  private async lastStatement(): Promise<LastStatementRef | null> {
    try {
      return lastStatementRef(await this.storage.getAllStatements());
    } catch {
      return null;
    }
  }

  /**
   * Supprime en bulk les loans marqués comme suspects par l'utilisateur
   * (validation manuelle via UI). Aucune heuristique automatique — l'user
   * fournit explicitement les IDs à supprimer.
   */
  async cleanupSuspiciousLoans(loanIds: string[]): Promise<{ deletedCount: number }> {
    if (!loanIds || loanIds.length === 0) {
      throw new BadRequestException('Aucun loanId fourni');
    }
    const all = await this.getAll();
    const idSet = new Set(loanIds);
    const filtered = all.filter((l) => !idSet.has(l.id));
    const deletedCount = all.length - filtered.length;
    if (deletedCount === 0) {
      throw new NotFoundException('Aucun des IDs fournis ne correspond à un loan existant');
    }
    await this.persist(filtered);
    this.logger.log(`Cleanup pay-in-N : ${deletedCount} loan(s) supprimé(s)`);
    return { deletedCount };
  }

  /**
   * Convertit un Loan existant (typiquement classic créé à tort) en
   * `kind='installment'`. Reconstruit `installmentSchedule[]` depuis les
   * `occurrencesDetected` triées : chaque occurrence devient une échéance
   * `paid:true`. Désactive le loan si toutes les échéances sont passées
   * (paiement N fois terminé).
   *
   * Use-case : modal Suspects propose "Convertir en paiement échelonné"
   * pour les loans classic ≤4 occurrences arrêtés ≥60j.
   */
  async convertToInstallment(loanId: string): Promise<Loan> {
    const all = await this.getAll();
    const idx = all.findIndex((l) => l.id === loanId);
    if (idx === -1) throw new NotFoundException(`Crédit ${loanId} introuvable`);
    const loan = all[idx];
    const occurrences = [...(loan.occurrencesDetected ?? [])].sort((a, b) =>
      a.date.localeCompare(b.date),
    );
    if (occurrences.length === 0) {
      throw new BadRequestException(
        `Loan ${loanId} sans occurrence — impossible de reconstruire un échéancier`,
      );
    }
    // totalCount=null : convertToInstallment n'a pas de compte cible connu,
    // on ne projette donc aucune échéance future — comportement historique
    // préservé (schedule = uniquement les occurrences observées).
    const schedule = LoansService.buildInstallmentSchedule(occurrences, null);
    // buildInstallmentSchedule ne connaît pas `statementId` (signature
    // générique {date, amount}) — on reporte paidOccurrenceId après coup en
    // s'appuyant sur le fait que les deux tris (occurrences puis schedule)
    // sont stables sur la même clé `date`, donc alignés index à index.
    occurrences.forEach((o, i) => {
      schedule[i].paidOccurrenceId = o.id;
    });
    loan.kind = 'installment';
    loan.installmentSchedule = schedule;
    loan.installmentSignatureDate = loan.installmentSignatureDate ?? schedule[0].dueDate;
    loan.installmentMerchant = loan.installmentMerchant ?? loan.creditor ?? undefined;
    // Si toutes les échéances sont passées, le paiement N fois est terminé → désactive
    const today = new Date().toISOString().slice(0, 10);
    const allPast = schedule.every((s) => s.dueDate <= today);
    if (allPast) {
      loan.isActive = false;
      loan.endDate = schedule[schedule.length - 1].dueDate;
    }
    loan.updatedAt = new Date().toISOString();
    await this.persist(all);
    this.logger.log(
      `Converted loan ${loanId} → installment (${schedule.length} échéances, active=${loan.isActive})`,
    );
    return loan;
  }

  /**
   * Reconstruit un échéancier `InstallmentLine[]` depuis des occurrences
   * observées `{date, amount}`. Factorisé depuis `convertToInstallment`
   * (Task 4, chantier détection crédits LLM) pour être réutilisé par
   * `LoanSuggestionsService.acceptInstallment`.
   *
   * - Occurrences observées (triées par date) → lignes `paid: true`.
   * - Si `totalCount` dépasse le nombre d'occurrences observées, complète
   *   avec des lignes futures projetées `paid: false` : pas (en jours) =
   *   médiane des écarts entre occurrences consécutives observées (fallback
   *   30j si <2 observations), montant = médiane des montants observés.
   * - `totalCount: null` → aucune projection (comportement historique de
   *   `convertToInstallment`, qui ne connaît pas de compte cible).
   */
  static buildInstallmentSchedule(
    occurrences: { date: string; amount: number }[],
    totalCount: number | null,
  ): InstallmentLine[] {
    const sorted = [...occurrences].sort((a, b) => a.date.localeCompare(b.date));
    const observed: InstallmentLine[] = sorted.map((o) => ({
      dueDate: o.date,
      amount: Math.abs(o.amount),
      paid: true,
    }));
    if (observed.length === 0) return observed;

    const missing = totalCount != null ? totalCount - observed.length : 0;
    if (missing <= 0) return observed;

    const medianAmount = LoansService.medianOf(sorted.map((o) => Math.abs(o.amount)));
    const stepDays = LoansService.medianStepDays(sorted.map((o) => o.date));

    const projected: InstallmentLine[] = [];
    let cursor = sorted[sorted.length - 1].date;
    for (let i = 0; i < missing; i++) {
      cursor = LoansService.addDays(cursor, stepDays);
      projected.push({ dueDate: cursor, amount: medianAmount, paid: false });
    }
    return [...observed, ...projected];
  }

  private static medianOf(values: number[]): number {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const value = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
    return Math.round(value * 100) / 100;
  }

  /** Médiane (arrondie au jour) des écarts en jours entre dates consécutives triées. Fallback 30j si <2 dates. */
  private static medianStepDays(datesAsc: string[]): number {
    if (datesAsc.length < 2) return 30;
    const diffs: number[] = [];
    for (let i = 1; i < datesAsc.length; i++) {
      diffs.push(LoansService.daysBetween(datesAsc[i - 1], datesAsc[i]));
    }
    const sorted = [...diffs].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0
      ? Math.round((sorted[mid - 1] + sorted[mid]) / 2)
      : sorted[mid];
  }

  private static daysBetween(a: string, b: string): number {
    const msA = new Date(`${a}T00:00:00Z`).getTime();
    const msB = new Date(`${b}T00:00:00Z`).getTime();
    return Math.round((msB - msA) / 86_400_000);
  }

  private static addDays(date: string, days: number): string {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  }

  /**
   * Retourne le kind canonique d'un Loan : explicit (`loan.kind`) sinon
   * déduit depuis `type` (rétro-compat pré-APEX 05). Pas de mutation.
   */
  static getLoanKind(loan: Pick<Loan, 'kind' | 'type'>): LoanKind {
    return loanKind(loan);
  }

  /**
   * Évalue la santé des données d'un Loan :
   *   - 'complete' : tableau d'amortissement présent OU statement récent (≤60j),
   *                  ET ≥3 occurrences sur les 6 derniers mois
   *   - 'partial'  : 1-2 critères manquants
   *   - 'gap'      : 0 statement récent ET ≤1 occurrence
   *
   * Permet à l'user d'identifier visuellement les crédits qui manquent de
   * données pour un suivi fiable.
   */
  static getLoanHealth(loan: Loan, now?: string): LoanHealth {
    const today = now ?? new Date().toISOString().slice(0, 10);
    if (LoansService.getLoanKind(loan) === 'installment') {
      return LoansService.installmentHealth(loan.installmentSchedule ?? [], today);
    }

    // Classic / revolving : heuristique standard
    const todayMs = new Date(today + 'T00:00:00Z').getTime();
    const hasAmortization = (loan.amortizationSchedule?.length ?? 0) > 0;
    const sixMonthsAgo = new Date(todayMs - 180 * 24 * 3600 * 1000)
      .toISOString()
      .slice(0, 10);
    const occurrencesRecent = (loan.occurrencesDetected ?? []).filter(
      (o) => o.date >= sixMonthsAgo && o.date <= today,
    ).length;

    const dataPresent = hasAmortization || LoansService.hasRecentSnapshot(loan, todayMs);
    if (dataPresent && occurrencesRecent >= 3) return 'complete';
    if (!dataPresent && occurrencesRecent <= 1) return 'gap';
    return 'partial';
  }

  /**
   * Fraîcheur = période couverte par le relevé de crédit (≤ 60 j), pas le
   * jour de l'import (un vieux relevé importé aujourd'hui n'est pas récent).
   * Date d'import en repli pour les saisies manuelles sans statementDate.
   */
  private static hasRecentSnapshot(loan: Loan, todayMs: number): boolean {
    const snapshot = loan.lastStatementSnapshot;
    const lastSnapshotDate = snapshot?.extractedValues?.statementDate || snapshot?.date || null;
    if (!lastSnapshotDate) return false;
    return todayMs - new Date(lastSnapshotDate).getTime() <= 60 * 24 * 3600 * 1000;
  }

  /** Cas installment : santé = toutes les échéances passées sont-elles payées ? */
  private static installmentHealth(schedule: InstallmentLine[], today: string): LoanHealth {
    if (schedule.length === 0) return 'gap';
    const past = schedule.filter((l) => l.dueDate < today);
    // Aucune échéance encore due → schedule présent mais en attente
    if (past.length === 0) return 'complete';
    if (past.every((l) => l.paid)) return 'complete';
    // 0 paid n'est PAS forcément un trou : si aucun relevé bancaire ne
    // couvre les dueDates, le matcher n'a rien pu vérifier. On reste sur
    // 'partial' (jaune) pour signaler "à compléter via import relevé"
    // plutôt que 'gap' (rouge) qui suggère un problème.
    return 'partial';
  }

  /**
   * Marque la ligne `installmentSchedule[index]` d'un loan kind='installment'
   * comme `paid: true` avec le `paidOccurrenceId` qui a satisfait l'échéance.
   * Idempotent — re-marquer une ligne déjà paid est no-op.
   */
  async markInstallmentPaid(loanId: string, lineIndex: number, paidOccurrenceId?: string): Promise<Loan> {
    const all = await this.getAll();
    const idx = all.findIndex((l) => l.id === loanId);
    if (idx === -1) throw new NotFoundException(`Crédit ${loanId} introuvable`);
    const loan = all[idx];
    if (!loan.installmentSchedule || lineIndex < 0 || lineIndex >= loan.installmentSchedule.length) {
      throw new BadRequestException(`installmentSchedule[${lineIndex}] introuvable sur loan ${loanId}`);
    }
    if (loan.installmentSchedule[lineIndex].paid) {
      return loan; // idempotent
    }
    loan.installmentSchedule[lineIndex] = {
      ...loan.installmentSchedule[lineIndex],
      paid: true,
      paidOccurrenceId,
    };
    loan.updatedAt = new Date().toISOString();
    await this.persist(all);
    return loan;
  }

  /**
   * Enregistre, pour un crédit N×, un lot de paiements `{ lineIndex, occ }` en
   * UN SEUL read-modify-write (L13 t3) : chaque occurrence passe par les règles
   * d'`addOccurrence`, puis l'échéance `lineIndex` est marquée payée avec l'id
   * de l'occurrence retrouvée (transactionId + date ; absent si la dédup l'a
   * écartée, comme avant). Une échéance déjà payée n'est pas retouchée. Tous
   * les indices sont validés AVANT toute mutation. Rien n'est écrit si rien ne
   * change.
   */
  async recordInstallmentPayments(
    loanId: string,
    payments: Array<{ lineIndex: number; occ: OccurrenceInput }>,
  ): Promise<Loan> {
    const all = await this.getAll();
    const loan = all.find((l) => l.id === loanId);
    if (!loan) throw new NotFoundException(`Crédit ${loanId} introuvable`);
    const schedule = loan.installmentSchedule;
    for (const { lineIndex } of payments) {
      if (!schedule || lineIndex < 0 || lineIndex >= schedule.length) {
        throw new BadRequestException(`installmentSchedule[${lineIndex}] introuvable sur loan ${loanId}`);
      }
    }
    let changed = false;
    for (const { lineIndex, occ } of payments) {
      changed = this.applyOccurrence(loan, occ) || changed;
      if (schedule![lineIndex].paid) continue;
      const added = loan.occurrencesDetected.find(
        (o) => o.transactionId === occ.transactionId && o.date === occ.date,
      );
      schedule![lineIndex] = { ...schedule![lineIndex], paid: true, paidOccurrenceId: added?.id };
      loan.updatedAt = new Date().toISOString();
      changed = true;
    }
    if (changed) await this.persist(all);
    return loan;
  }

  /**
   * Ajoute un RUM à la liste rumRefs[] d'un loan si pas déjà présent
   * (comparaison normalisée). No-op si le RUM est déjà connu.
   * Utilisé après matching réussi quand le relevé courant porte un
   * nouveau RUM (renouvellement de mandat SEPA).
   */
  async attachRumRef(loanId: string, rum: string): Promise<Loan> {
    const trimmed = rum.trim();
    if (!trimmed) throw new BadRequestException('RUM vide');
    const all = await this.getAll();
    const idx = all.findIndex((x) => x.id === loanId);
    if (idx === -1) throw new NotFoundException(`Crédit ${loanId} introuvable`);
    const existing = all[idx].rumRefs ?? [];
    const alreadyKnown = existing.some((r) => refsMatch(r, trimmed));
    if (alreadyKnown) return all[idx];
    all[idx] = {
      ...all[idx],
      rumRefs: [...existing, trimmed],
      updatedAt: new Date().toISOString(),
    };
    await this.persist(all);
    this.logger.log(`Attached RUM "${trimmed}" to loan ${loanId}`);
    return all[idx];
  }

  /**
   * Applique un tableau d'amortissement extrait depuis un PDF (Claude) à un
   * Loan classique : update partiel des champs canoniques (initialPrincipal,
   * monthlyPayment, startDate, endDate) + assignation du schedule[]. Ne
   * touche pas à `name`, `category`, `matchPattern`, `occurrencesDetected`,
   * `createdAt`. Force `type` à `'classic'` (les revolving n'ont pas de
   * tableau d'amortissement par construction).
   */
  async applyAmortizationSchedule(
    id: string,
    extracted: AmortizationSnapshotInput,
  ): Promise<Loan> {
    if (!extracted.schedule || extracted.schedule.length === 0) {
      throw new BadRequestException('Schedule vide — extraction PDF échouée');
    }
    const all = await this.getAll();
    const idx = all.findIndex((l) => l.id === id);
    if (idx === -1) throw new NotFoundException(`Crédit ${id} introuvable`);
    const loan = all[idx];

    if (loan.type !== 'classic') {
      throw new BadRequestException(
        `Le tableau d'amortissement ne s'applique qu'aux crédits classiques (type=classic). Crédit ${id} est ${loan.type}.`,
      );
    }

    // Délégué à mergeLoanPatch — l'amortization est la source la plus
    // canonique pour : initialPrincipal, monthlyPayment, startDate, endDate,
    // schedule[], taeg.
    const sortedSchedule = [...extracted.schedule].sort((a, b) =>
      a.date.localeCompare(b.date),
    );
    LoansService.mergeLoanPatch(
      loan,
      {
        creditor: extracted.creditor || undefined,
        initialPrincipal: extracted.initialPrincipal,
        monthlyPayment: extracted.monthlyPayment,
        startDate: extracted.startDate,
        endDate: extracted.endDate,
        taeg: extracted.taeg ?? undefined,
        amortizationSchedule: sortedSchedule,
      },
      'amortization',
    );

    await this.persist(all);
    this.logger.log(
      `Applied amortization schedule to ${loan.id}: ${(loan.amortizationSchedule ?? []).length} lines`,
    );
    return loan;
  }

  /**
   * Détecte les doublons probables dans la base loans.
   * Heuristique : même créancier (normalisé) + même type + monthlyPayment ±5% +
   * identifiants (contractRef / rumRefs) qui ne se contredisent PAS.
   *
   * Retourne des "groupes" de candidats où le user choisira lequel conserver
   * comme canonical. Pas d'auto-merge — décision humaine (les faux positifs
   * pourraient écraser de vrais crédits distincts).
   */
  async detectDuplicates(): Promise<DuplicateGroup[]> {
    return findDuplicateGroups(await this.getAll());
  }

  /**
   * Fusionne plusieurs loans dans un canonical. Migre les `occurrencesDetected`
   * (déduplication par `(statementId, transactionId)`), union des `rumRefs[]`,
   * adoption du `contractRef` du dup si canonical n'en a pas, puis suppression
   * des duplicates.
   *
   * Un seul débit par mois calendaire est conservé (source la plus prioritaire).
   * L'encours (`usedAmount`, `maxAmount`, `lastStatementSnapshot`) est celui du
   * porteur : le loan au relevé de crédit le plus récent, à défaut le plus gros
   * `usedAmount` ; le canonical l'emporte à égalité.
   */
  async mergeDuplicates(canonicalId: string, duplicateIds: string[]): Promise<Loan> {
    if (!duplicateIds || duplicateIds.length === 0) {
      throw new BadRequestException('Aucun duplicate à merger');
    }
    if (duplicateIds.includes(canonicalId)) {
      throw new BadRequestException('Le canonical ne peut pas figurer dans la liste des duplicates');
    }
    const all = await this.getAll();
    const canonical = all.find((l) => l.id === canonicalId);
    if (!canonical) throw new NotFoundException(`Canonical ${canonicalId} introuvable`);

    const dups: Loan[] = [];
    for (const dupId of duplicateIds) {
      const dup = all.find((l) => l.id === dupId);
      if (!dup) throw new NotFoundException(`Duplicate ${dupId} introuvable`);
      if (dup.creditor?.toLowerCase().trim() !== canonical.creditor?.toLowerCase().trim()) {
        throw new BadRequestException(
          `Refus de merger : ${dup.id} a un créancier différent de ${canonical.id}`,
        );
      }
      if (dup.type !== canonical.type) {
        throw new BadRequestException(`Refus de merger : types différents`);
      }
      dups.push(dup);
    }

    mergeLoansInto(canonical, dups, occurrenceSourcePriority);

    // Retire les dups de la liste
    const dupIdSet = new Set(duplicateIds);
    const next = all.filter((l) => !dupIdSet.has(l.id));
    await this.persist(next);
    this.logger.log(
      `Merged ${duplicateIds.length} duplicate(s) into ${canonicalId} (${canonical.name})`,
    );
    return canonical;
  }

  /**
   * Purge totale des loans — utilisé par /loans/reset. À combiner avec
   * `LoanSuggestionsService.deleteAll()` puis replay auto-sync sur les
   * statements existants.
   */
  async deleteAll(): Promise<{ deletedCount: number }> {
    const all = await this.getAll();
    await this.persist([]);
    this.logger.log(`Deleted all ${all.length} loans`);
    return { deletedCount: all.length };
  }

  private async persist(all: Loan[]): Promise<void> {
    const file = this.filepath;
    await atomicWriteJson(file, all);
    try {
      this.cache.set(file, { sig: LoansService.fileSig(await fs.promises.stat(file)), data: structuredClone(all) });
    } catch {
      this.cache.delete(file);
    }
    this.bus.emit('loans-changed');
  }
}

export interface DuplicateGroup {
  creditor: string;
  type: 'classic' | 'revolving';
  loans: Array<{
    id: string;
    name: string;
    monthlyPayment: number;
    contractRef?: string;
    rumRefs?: string[];
    maxAmount?: number;
    usedAmount?: number;
    startDate?: string;
    endDate?: string;
    occurrencesCount: number;
    isActive: boolean;
    createdAt: string;
  }>;
  reasons: string[];
}
