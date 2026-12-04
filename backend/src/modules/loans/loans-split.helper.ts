import { randomUUID } from 'crypto';
import type { Loan, LoanOccurrence } from '../../models/loan.model';
import { monthKey } from '../../common/month-key';
import { clusterByAmount } from '../../common/amount-clustering';
import { formatDecimalFr } from '../../common/money';

/**
 * Découpe d'un crédit en sous-crédits (L207, sortie de
 * `LoansService.splitByAmount` sans changement de comportement).
 */

export interface SplitGroup {
  amount: number;
  ref: string;
  occurrences: LoanOccurrence[];
}

/** Toutes les suites de ≥ 8 chiffres d'un libellé (n° de contrat, référence de virement…). */
const extractAllRefs = (desc: string | undefined): string[] =>
  desc ? [...desc.matchAll(/\d{8,}/g)].map((m) => m[0]) : [];

/**
 * Référence stable d'une occurrence : une suite qui revient dans ≥ 2
 * occurrences (n° de contrat) ; une suite unique (référence de virement) est
 * écartée. La plus longue, puis la plus fréquente ; '' si aucune.
 */
function stableRefPicker(all: LoanOccurrence[]): (desc: string | undefined) => string {
  const refCounts = new Map<string, number>();
  for (const r of all.flatMap((o) => extractAllRefs(o.description))) {
    refCounts.set(r, (refCounts.get(r) ?? 0) + 1);
  }
  const count = (r: string) => refCounts.get(r) ?? 0;
  return (desc) => {
    const refs = extractAllRefs(desc).filter((r) => count(r) >= 2);
    if (refs.length === 0) return '';
    return refs.sort((a, b) => b.length - a.length || count(b) - count(a))[0];
  };
}

/**
 * 1) Groupe strictement par référence stable (signal très fort) ;
 * 2) dans chaque groupe (ou « sans réf »), regroupe les montants à ±5 % pour
 *    absorber les variations d'intérêts d'un même prêt. Clé : médiane arrondie | réf.
 */
function bucketsByRefAndAmount(debits: LoanOccurrence[], stableRef: (desc: string | undefined) => string): Map<string, SplitGroup> {
  const refGroups = new Map<string, LoanOccurrence[]>();
  for (const o of debits) {
    const ref = stableRef(o.description);
    refGroups.set(ref, [...(refGroups.get(ref) ?? []), o]);
  }
  const allGroups = new Map<string, SplitGroup>();
  for (const [ref, occList] of refGroups.entries()) {
    for (const occurrences of clusterByAmount(occList, (o) => o.amount)) {
      const amount = Math.round(occurrences.reduce((s, x) => s + Math.abs(x.amount), 0) / occurrences.length);
      allGroups.set(`${amount}|${ref}`, { amount, ref, occurrences });
    }
  }
  return allGroups;
}

/**
 * Un groupe RESSEMBLE à un crédit : vu sur ≥ 3 mois distincts (≥ 4 sous
 * 30 €, sinon probablement un abonnement) et au plus 1 occurrence par mois
 * (exclut les paiements carte).
 */
function looksLikeCredit(g: SplitGroup): boolean {
  const monthsSeen = new Set(g.occurrences.map((o) => monthKey(o.date)));
  const maxPerMonth = Math.max(...[...monthsSeen].map((m) => g.occurrences.filter((o) => o.date.startsWith(m)).length));
  const minMonths = g.amount < 30 ? 4 : 3;
  return monthsSeen.size >= minMonths && maxPerMonth <= 1;
}

/** Groupes de débits qui ressemblent chacun à un crédit distinct. */
export function creditGroups(all: LoanOccurrence[], debits: LoanOccurrence[]): Map<string, SplitGroup> {
  const buckets = bucketsByRefAndAmount(debits, stableRefPicker(all));
  return new Map([...buckets.entries()].filter(([, g]) => looksLikeCredit(g)));
}

export const averageAbs = (occs: LoanOccurrence[]): number =>
  occs.reduce((s, o) => s + Math.abs(o.amount), 0) / occs.length;

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Nom d'un sous-crédit : créancier (ou nom sans suffixe) + « (12,34 €/mois · …1234) ». */
export function splitLoanName(original: Loan, amount: number, ref: string): string {
  const refTail = ref ? `…${ref.slice(-4)}` : '';
  const suffix = `(${formatDecimalFr(amount)} €/mois${refTail ? ` · ${refTail}` : ''})`;
  return `${original.creditor ?? original.name.split(' (')[0]} ${suffix}`;
}

/** Sous-crédit créé depuis un groupe : reprend type, catégorie, motif, état et dates de l'original, sans encours. */
export function loanFromGroup(original: Loan, group: SplitGroup, now: string): Loan {
  const monthlyPayment = round2(averageAbs(group.occurrences));
  return {
    id: randomUUID(),
    name: splitLoanName(original, monthlyPayment, group.ref),
    type: original.type,
    category: original.category,
    monthlyPayment,
    matchPattern: original.matchPattern,
    isActive: original.isActive,
    creditor: original.creditor,
    startDate: original.startDate,
    endDate: original.endDate,
    initialPrincipal: undefined,
    maxAmount: undefined,
    usedAmount: undefined,
    occurrencesDetected: group.occurrences,
    createdAt: now,
    updatedAt: now,
  };
}
