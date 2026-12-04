import { BadGatewayException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { StorageService } from '../storage/storage.service';
import { LoansService } from '../loans/loans.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { SavingsService } from '../savings/savings.service';
import { CandidateClusteringService } from '../credit-detection/candidate-clustering.service';
import { Transaction } from '../../models/transaction.model';
import { pairNeutralTransactions } from '../../common/neutral-pairs';
import { monthKey } from '../../common/month-key';
import { round2 } from '../../common/money';

/**
 * ⚠️ PRIVACY — même exception documentée que credit-detection :
 * les LIBELLÉS de transactions sont envoyés au LLM parce qu'il est STRICTEMENT
 * LOCAL (Ollama sur Big-Blue, aucune donnée ne quitte la machine). Ne jamais
 * brancher ce prompt sur un provider cloud. Cf. CLAUDE.md du projet.
 */

export interface ExpenseTx {
  id: string;
  date: string;
  description: string;
  amount: number;
}

export interface ExpensesBreakdown {
  monthId: string;
  totalDebits: number;
  buckets: {
    credits: { total: number; transactions: ExpenseTx[] };
    subscriptions: { total: number; transactions: ExpenseTx[] };
    savings: { total: number; transactions: ExpenseTx[] };
    neutral: { total: number; transactions: ExpenseTx[] };
  };
  categories: Array<{ category: string; total: number; count: number; transactions: ExpenseTx[] }>;
}

export interface CutSuggestion {
  key: string;
  label: string;
  kind: 'abonnement' | 'achat_ponctuel' | 'autre';
  cuttable: boolean;
  monthlyEstimate: number;
  monthsSeen: number;
  occurrences: number;
  lastSeenDate: string;
  advice: string;
  sampleAmounts: number[];
}

export interface CutSuggestionsResult {
  suggestions: CutSuggestion[];
  analyzedClusters: number;
  skippedClusters: number;
  months: string[];
  errors: string[];
}

const OLLAMA_TIMEOUT_MS = 90_000;
const MAX_CLUSTERS = 40;
const CHUNK_SIZE = 8;

const KIND_VALUES = ['abonnement', 'achat_ponctuel', 'autre'] as const;

type Verdict = { kind: CutSuggestion['kind']; cuttable: boolean; advice: string };
type ClusterForLlm = {
  key: string;
  occurrences: Array<{ date: string; amount: number; description: string }>;
  monthsSeen: number;
  monthlyEstimate: number;
};
type EnrichedCluster = ClusterForLlm & { label: string; lastSeenDate: string };

const toExpenseTx = (t: Transaction): ExpenseTx => ({
  id: t.id, date: t.date, description: t.description, amount: t.amount,
});
const byAmountAsc = (a: ExpenseTx, b: ExpenseTx) => a.amount - b.amount;

/** Ids de transactions portés par des occurrences / mouvements (transactionId renseigné). */
const txIdsOf = (items: Array<ReadonlyArray<{ transactionId?: string | null }>>): Set<string> =>
  new Set(items.flat().flatMap((o) => (o.transactionId ? [o.transactionId] : [])));

/** Une ligne de série pour le prompt : 6 dernières occurrences, libellés tronqués à 50 caractères. */
function clusterPromptLine(c: ClusterForLlm): string {
  const occ = c.occurrences
    .slice(-6)
    .map((o) => `${o.date} ${o.amount.toFixed(2)}€ "${o.description.slice(0, 50)}"`)
    .join(' ; ');
  return `- key="${c.key}" | vu sur ${c.monthsSeen} mois | ~${c.monthlyEstimate}€/mois | ${occ}`;
}

/**
 * Verdict d'un item de la réponse ; null si sa clé n'est pas une série
 * demandée. Garde déterministe : abonnement exige ≥2 mois distincts, quoi
 * qu'en dise le LLM.
 */
function parseVerdict(raw: unknown, monthsByKey: Map<string, number>): [string, Verdict] | null {
  const r = raw as Record<string, unknown>;
  const key = typeof r.key === 'string' ? r.key : null;
  if (!key || !monthsByKey.has(key)) return null;
  let kind = (KIND_VALUES as readonly string[]).includes(r.kind as string)
    ? (r.kind as CutSuggestion['kind'])
    : 'autre';
  if (kind === 'abonnement' && (monthsByKey.get(key) ?? 0) < 2) kind = 'achat_ponctuel';
  const advice = typeof r.advice === 'string' && r.advice.trim() ? r.advice.trim() : 'À examiner.';
  return [key, { kind, cuttable: r.cuttable === true, advice }];
}

function toCutSuggestion(c: EnrichedCluster, verdict: Verdict | undefined): CutSuggestion {
  return {
    key: c.key,
    label: c.label,
    kind: verdict?.kind ?? 'autre',
    cuttable: verdict?.cuttable ?? false,
    monthlyEstimate: c.monthlyEstimate,
    monthsSeen: c.monthsSeen,
    occurrences: c.occurrences.length,
    lastSeenDate: c.lastSeenDate,
    advice: verdict?.advice ?? 'Classification indisponible — à trier manuellement.',
    sampleAmounts: c.occurrences.slice(-3).map((o) => Math.round(Math.abs(o.amount) * 100) / 100),
  };
}

@Injectable()
export class ExpensesService {
  private readonly logger = new Logger(ExpensesService.name);

  constructor(
    private readonly storage: StorageService,
    private readonly loans: LoansService,
    private readonly subscriptions: SubscriptionsService,
    private readonly savings: SavingsService,
    private readonly clustering: CandidateClusteringService,
    private readonly config: ConfigService,
  ) {}

  // ---------------------------------------------------------------- breakdown

  async getBreakdown(monthId?: string): Promise<ExpensesBreakdown> {
    const statements = await this.storage.getAllStatements();
    if (statements.length === 0) throw new NotFoundException('Aucun relevé importé');
    const statement = monthId
      ? statements.find((s) => s.id === monthId)
      : statements[0];
    if (!statement) throw new NotFoundException(`Relevé ${monthId} introuvable`);

    const { loanTxIds, subTxIds, savingsTxIds, loanPatterns } = await this.collectAllocatedTxIds();
    // Fenêtre de 3 relevés (voisins chronologiques inclus) : une paire à cheval
    // sur 2 mois est neutre ici comme pour /health. Seuls les débits du relevé
    // consulté sont ensuite classés (les ids des voisins ne s'y trouvent pas).
    const idx = statements.indexOf(statement);
    const window = statements.slice(Math.max(0, idx - 1), idx + 2);
    const neutralTxIds = ExpensesService.findNeutralOutgoingTxIds(
      window.flatMap((s) => s.transactions),
      new Set([...loanTxIds, ...subTxIds, ...savingsTxIds]),
      loanPatterns,
    );

    const special = new Map<string, ExpenseTx[]>();
    const bucketOf = (id: string): keyof ExpensesBreakdown['buckets'] | null => {
      if (loanTxIds.has(id)) return 'credits';
      if (subTxIds.has(id)) return 'subscriptions';
      if (savingsTxIds.has(id)) return 'savings';
      return neutralTxIds.has(id) ? 'neutral' : null;
    };
    const byCategory = new Map<string, ExpenseTx[]>();
    const debits = statement.transactions.filter((t) => t.amount < 0);
    for (const t of debits) {
      const bucket = bucketOf(t.id);
      const [map, key] = bucket ? [special, bucket] : [byCategory, t.category];
      map.set(key, [...(map.get(key) ?? []), toExpenseTx(t)]);
    }
    // Total accumulé dans l'ordre des transactions (même arrondi qu'avant), puis tri par montant.
    const summarize = (txs: ExpenseTx[] = []) => ({
      total: round2(txs.reduce((sum, t) => sum + -t.amount, 0)),
      transactions: txs.sort(byAmountAsc),
    });
    const buckets: ExpensesBreakdown['buckets'] = {
      credits: summarize(special.get('credits')),
      subscriptions: summarize(special.get('subscriptions')),
      savings: summarize(special.get('savings')),
      neutral: summarize(special.get('neutral')),
    };
    const categories = [...byCategory.entries()]
      .map(([category, txs]) => {
        const { total, transactions } = summarize(txs);
        return { category, total, count: transactions.length, transactions };
      })
      .sort((a, b2) => b2.total - a.total);
    const totalDebits = debits.reduce((sum, t) => sum + -t.amount, 0);

    return { monthId: statement.id, totalDebits: round2(totalDebits), buckets, categories };
  }

  // ------------------------------------------------------------ cut proposals

  async proposeCuts(): Promise<CutSuggestionsResult> {
    const statements = (await this.storage.getAllStatements()).slice(0, 3);
    if (statements.length === 0) throw new NotFoundException('Aucun relevé importé');

    const { loanTxIds, subTxIds, savingsTxIds, loanPatterns } = await this.collectAllocatedTxIds();
    const excluded = new Set<string>([...loanTxIds, ...subTxIds, ...savingsTxIds]);
    // Un seul appariement sur les relevés ensemble : les paires à cheval sur 2 mois comptent.
    const neutralIds = ExpensesService.findNeutralOutgoingTxIds(
      statements.flatMap((st) => st.transactions),
      excluded,
      loanPatterns,
    );
    for (const id of neutralIds) {
      excluded.add(id);
    }

    // minOccurrences=1 : un achat ponctuel important est aussi une coupe possible.
    const clusters = this.clustering.buildClusters(statements, excluded, 1);
    const monthsCount = statements.length;
    const enriched: EnrichedCluster[] = clusters
      .map((c) => {
        const total = c.occurrences.reduce((s, o) => s + Math.abs(o.amount), 0);
        const months = new Set(c.occurrences.map((o) => monthKey(o.date)));
        return {
          key: c.key,
          label: c.occurrences[c.occurrences.length - 1].description,
          occurrences: c.occurrences,
          monthsSeen: months.size,
          monthlyEstimate: Math.round((total / monthsCount) * 100) / 100,
          lastSeenDate: c.occurrences[c.occurrences.length - 1].date,
        };
      })
      // Sous 5€/mois estimé : pas la peine d'occuper le LLM ni l'écran.
      .filter((c) => c.monthlyEstimate >= 5)
      .sort((a, b) => b.monthlyEstimate - a.monthlyEstimate);

    const kept = enriched.slice(0, MAX_CLUSTERS);
    const skippedClusters = enriched.length - kept.length;
    if (skippedClusters > 0) {
      this.logger.log(`proposeCuts: ${skippedClusters} clusters sous le cap de ${MAX_CLUSTERS} non analysés`);
    }

    const { suggestions, errors } = await this.classifyInChunks(kept);
    suggestions.sort((a, b) => b.monthlyEstimate - a.monthlyEstimate);
    return {
      suggestions,
      analyzedClusters: kept.length,
      skippedClusters,
      months: statements.map((s) => s.id),
      errors,
    };
  }

  /**
   * Classe les séries par paquets de CHUNK_SIZE ; un paquet en échec est noté
   * dans `errors`. Aucun paquet réussi (et au moins une série) → 502.
   */
  private async classifyInChunks(kept: EnrichedCluster[]): Promise<{ suggestions: CutSuggestion[]; errors: string[] }> {
    const errors: string[] = [];
    const suggestions: CutSuggestion[] = [];
    let anySuccess = false;
    for (let i = 0; i < kept.length; i += CHUNK_SIZE) {
      const chunk = kept.slice(i, i + CHUNK_SIZE);
      try {
        const classified = await this.classifyChunk(chunk);
        anySuccess = true;
        suggestions.push(...chunk.map((c) => toCutSuggestion(c, classified.get(c.key))));
      } catch (e) {
        errors.push(`clusters ${i + 1}-${i + chunk.length}: ${(e as Error).message}`);
        this.logger.warn(`proposeCuts chunk failed: ${(e as Error).message}`);
      }
    }
    if (!anySuccess && kept.length > 0) {
      throw new BadGatewayException(`Ollama indisponible : ${errors[0] ?? 'aucune réponse'}`);
    }
    return { suggestions, errors };
  }

  private async classifyChunk(clusters: ClusterForLlm[]): Promise<Map<string, Verdict>> {
    const baseUrl = this.config.get<string>('ollamaAdviceBaseUrl') ?? 'http://localhost:11434';
    const model = this.config.get<string>('ollamaDetectionModel') ?? 'qwen3:32b';
    const lines = clusters.map(clusterPromptLine);

    const prompt =
      "Tu es un conseiller budgétaire français. On te donne des séries de DÉBITS bancaires regroupés par contrepartie " +
      "(les crédits, abonnements déjà connus et virements d'épargne sont déjà exclus). Pour CHAQUE série, classe :\n" +
      "- kind: 'abonnement' (dépense récurrente ~mensuelle à montant stable : streaming, logiciel, salle de sport, presse, télésurveillance, assurance…), " +
      "'achat_ponctuel' (achat commerce/loisir non récurrent), 'autre' (frais bancaires, factures variables, inclassable)\n" +
      "- cuttable: true si cette dépense est raisonnablement supprimable ou réductible pour quelqu'un qui doit économiser " +
      "(loisirs, gadgets, abonnements de confort) ; false pour l'essentiel (alimentation de base, énergie, santé, impôts)\n" +
      "- advice: UNE phrase courte et concrète en français (ex: « Résilier si non utilisé — 12€/mois économisés »)\n\n" +
      "Une série vue sur 1 seul mois n'est JAMAIS kind='abonnement'. N'invente aucun chiffre.\n\n" +
      "Séries :\n" + lines.join('\n') + "\n\n" +
      'Réponds UNIQUEMENT en JSON : {"items":[{"key":"...","kind":"...","cuttable":true|false,"advice":"..."}]} — ' +
      'une entrée par série, key recopiée exactement.';

    const response = await fetch(`${baseUrl.replace(/\/$/, '')}/api/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, stream: false, format: 'json', prompt }),
      signal: AbortSignal.timeout(OLLAMA_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Ollama HTTP ${response.status}`);
    const payload = (await response.json()) as { response?: string };
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload.response ?? '');
    } catch {
      throw new Error('Réponse Ollama invalide: JSON illisible');
    }

    const items = (parsed as { items?: unknown[] })?.items;
    if (!Array.isArray(items)) throw new Error('Réponse Ollama invalide: items manquant');
    const monthsByKey = new Map(clusters.map((c) => [c.key, c.monthsSeen]));
    return new Map(items.map((raw) => parseVerdict(raw, monthsByKey)).filter((v): v is [string, Verdict] => v !== null));
  }

  // ------------------------------------------------------------------ helpers

  private async collectAllocatedTxIds(): Promise<{
    loanTxIds: Set<string>; subTxIds: Set<string>; savingsTxIds: Set<string>; loanPatterns: string[];
  }> {
    const [loans, subs, savings] = await Promise.all([
      this.loans.getAll(),
      this.subscriptions.getAll(),
      this.savings.getAll(),
    ]);
    const loanTxIds = txIdsOf(loans.map((l) => l.occurrencesDetected));
    const subTxIds = txIdsOf(subs.map((s) => s.occurrencesDetected));
    const savingsTxIds = txIdsOf(savings.map((a) => a.movements));
    const loanPatterns = loans.filter((l) => l.isActive && l.matchPattern).map((l) => l.matchPattern);
    return { loanTxIds, subTxIds, savingsTxIds, loanPatterns };
  }

  /**
   * Jambes sortantes des paires neutres (débit compensé par un crédit de même
   * montant à ≤7 jours). Les transactions peuvent venir de plusieurs relevés
   * adjacents. Règle unique partagée avec /health : `pairNeutralTransactions`.
   */
  static findNeutralOutgoingTxIds(
    transactions: Transaction[],
    excludedTxIds: Set<string> = new Set(),
    loanMatchPatterns: string[] = [],
  ): Set<string> {
    return new Set(
      pairNeutralTransactions(transactions, excludedTxIds, loanMatchPatterns).map((p) => p.outId),
    );
  }
}
