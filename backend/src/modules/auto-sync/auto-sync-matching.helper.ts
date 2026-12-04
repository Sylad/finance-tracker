import type { Transaction } from '../../models/transaction.model';
import type { Loan, InstallmentLine } from '../../models/loan.model';
import type { Subscription } from '../../models/subscription.model';
import type { OccurrenceInput } from '../loans/loans.service';
import { foldAccents } from '../../common/text';
import { monthKey } from '../../common/month-key';

/**
 * Choix des transactions d'un relevé rattachées à un crédit ou un abonnement
 * (L207, sortis d'auto-sync.service.ts sans changement de comportement).
 * Fonctions pures : l'écriture reste au service.
 */

const DAY_MS = 24 * 3600 * 1000;

/** Identifiant de contrat/RUM comparable : minuscules, sans espaces, points ni tirets. */
export function normalizeIdentifier(s: string): string {
  return s.toLowerCase().replace(/[\s.-]/g, '');
}

/** Plancher absolu d'un remboursement anticipé (en plus de 3 × mensualité). */
export const EARLY_REPAYMENT_MIN_AMOUNT = 1000;

/**
 * Remboursement anticipé = virement SORTANT vers le créancier dont le
 * montant dépasse largement la mensualité. Un prélèvement, même gros, reste
 * une échéance (régularisation, dernière mensualité majorée…).
 */
export function isEarlyRepayment(
  t: { description: string; amount: number },
  monthlyPayment: number | undefined,
): boolean {
  if (t.amount >= 0) return false;
  if (!/virement/i.test(t.description)) return false;
  const threshold = Math.max(3 * (monthlyPayment ?? 0), EARLY_REPAYMENT_MIN_AMOUNT);
  return Math.abs(t.amount) >= threshold;
}

/** Transactions de ce relevé déjà rattachées (occurrences avec transactionId), hors l'élément `exceptId`. */
export function allocatedTxIds(
  items: ReadonlyArray<{ id: string; occurrencesDetected: ReadonlyArray<{ statementId: string; transactionId?: string | null }> }>,
  statementId: string,
  exceptId?: string,
): Set<string> {
  const ids = new Set<string>();
  for (const item of items) {
    if (item.id === exceptId) continue;
    for (const occ of item.occurrencesDetected) {
      if (occ.statementId === statementId && occ.transactionId) ids.add(occ.transactionId);
    }
  }
  return ids;
}

/** Une transaction par mois : celle dont le montant (absolu) est le plus proche de `expected` (la première à égalité). */
function closestPerMonth(txs: Transaction[], expected: number): Transaction[] {
  const byMonth = new Map<string, Transaction[]>();
  for (const t of txs) byMonth.set(monthKey(t.date), [...(byMonth.get(monthKey(t.date)) ?? []), t]);
  const gap = (t: Transaction) => Math.abs(Math.abs(t.amount) - expected);
  return [...byMonth.values()].map((list) => list.reduce((b, t) => (gap(t) < gap(b) ? t : b)));
}

/**
 * Abonnement : débits non attribués qui matchent son motif, hors mois déjà
 * vus — invariant 1 retrait/mois max, la tx la plus proche du montant mensuel.
 */
export function pickSubscriptionTxs(
  sub: Subscription,
  regex: RegExp,
  transactions: Transaction[],
  usedTxIds: ReadonlySet<string>,
): Transaction[] {
  const monthsAlreadySeen = new Set(sub.occurrencesDetected.map((o) => monthKey(o.date)));
  const candidates = transactions.filter(
    (t) => t.amount < 0 && !usedTxIds.has(t.id) && regex.test(t.description) && !monthsAlreadySeen.has(monthKey(t.date)),
  );
  return closestPerMonth(candidates, sub.monthlyAmount);
}

/**
 * Échéance N× : débit non alloué dont le libellé contient le créancier ou le
 * marchand (accents et casse repliés), daté dans [échéance − 3 j, échéance
 * + 15 j] (Cofidis prélève 7-11 j après l'échéance), montant à ±0,50 € ; la
 * date la plus proche de l'échéance l'emporte (la première à égalité).
 */
function bestTxForLine(
  line: InstallmentLine,
  txs: Transaction[],
  names: string[],
  excluded: (id: string) => boolean,
): Transaction | null {
  const dueDateMs = new Date(line.dueDate + 'T00:00:00Z').getTime();
  const expected = -Math.abs(line.amount);
  let best: Transaction | null = null;
  let bestDelta = Infinity;
  for (const t of txs) {
    if (t.amount >= 0 || excluded(t.id)) continue;
    const desc = foldAccents(t.description);
    if (!names.some((n) => desc.includes(n))) continue;
    const txMs = new Date(t.date + 'T00:00:00Z').getTime();
    const inWindow = txMs >= dueDateMs - 3 * DAY_MS && txMs <= dueDateMs + 15 * DAY_MS;
    const delta = Math.abs(txMs - dueDateMs);
    if (inWindow && Math.abs(t.amount - expected) <= 0.5 && delta < bestDelta) {
      best = t;
      bestDelta = delta;
    }
  }
  return best;
}

/** Paiements des échéances non payées d'un crédit N× trouvés dans le relevé (une tx par échéance au plus). */
export function matchInstallmentPayments(
  loan: Loan,
  statementId: string,
  txs: Transaction[],
  usedTxIds: ReadonlySet<string>,
): Array<{ lineIndex: number; occ: OccurrenceInput }> {
  const schedule = loan.installmentSchedule ?? [];
  const names = [foldAccents(loan.creditor ?? ''), foldAccents(loan.installmentMerchant ?? '')].filter((n) => n);
  if (names.length === 0) return [];
  const localUsed = new Set<string>();
  const excluded = (id: string) => usedTxIds.has(id) || localUsed.has(id);
  const payments: Array<{ lineIndex: number; occ: OccurrenceInput }> = [];
  schedule.forEach((line, lineIndex) => {
    if (line.paid) return;
    const tx = bestTxForLine(line, txs, names, excluded);
    if (!tx) return;
    localUsed.add(tx.id);
    payments.push({
      lineIndex,
      occ: {
        statementId,
        date: tx.date,
        amount: tx.amount,
        transactionId: tx.id,
        description: tx.description,
        source: 'bank_statement',
      },
    });
  });
  return payments;
}

const containsAny = (desc: string, ids: string[]): boolean => {
  const norm = normalizeIdentifier(desc);
  return ids.some((id) => norm.includes(id));
};

/**
 * Crédit classic / revolving : transactions retenues parmi les débits
 * candidats. Identifiant dans le libellé = match certain (tous retenus). Regex
 * seule (sans identifiant de CE crédit ni d'un AUTRE) = match probable : au
 * plus 1 par mois calendaire non déjà couvert, la tx la plus proche de la
 * mensualité ; les remboursements anticipés échappent à ce plafond et ne
 * « prennent » pas le mois. Ordre : forts, anticipés, puis un par mois.
 */
export function pickStandardLoanTxs(
  loan: Loan,
  candidates: Transaction[],
  regex: RegExp | null,
  normalizedIds: string[],
  foreignIds: string[],
): Transaction[] {
  const isEarly = (t: Transaction) => isEarlyRepayment(t, loan.monthlyPayment);
  const strong = candidates.filter((t) => containsAny(t.description, normalizedIds));
  if (!regex) return strong;
  // Mois déjà couverts : occurrences existantes (idempotence au re-run — sans
  // ça, un re-pick no-op consommerait la tx au détriment d'un autre loan)
  // + matches par identifiant de ce run.
  const takenMonths = new Set([
    ...loan.occurrencesDetected.filter((o) => o.source !== 'early_repayment').map((o) => monthKey(o.date)),
    ...strong.filter((t) => !isEarly(t)).map((t) => monthKey(t.date)),
  ]);
  const weak = candidates.filter(
    (t) =>
      !containsAny(t.description, normalizedIds) &&
      !containsAny(t.description, foreignIds) &&
      regex.test(t.description),
  );
  const weakEarly = weak.filter(isEarly);
  const weakMonthly = weak.filter((t) => !isEarly(t) && !takenMonths.has(monthKey(t.date)));
  return [...strong, ...weakEarly, ...closestPerMonth(weakMonthly, loan.monthlyPayment ?? 0)];
}

