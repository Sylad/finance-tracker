import type { Loan } from '../../models/loan.model';
import type { MatchResult, MatchSignals } from './loans.service';
import { refsMatch } from './loans-identity.helper';

/**
 * Étapes du matcher unifié `LoansService.findExistingLoan` (L207, sorties de
 * loans.service.ts sans changement de comportement), par spécificité
 * décroissante : la première étape qui trouve un crédit l'emporte.
 */

type MatchStep = (signals: MatchSignals, all: Loan[]) => MatchResult | null;

const sameCreditor = (loan: Loan, creditor: string): boolean =>
  (loan.creditor ?? '').toLowerCase().trim() === creditor.toLowerCase().trim();

const hit = (loan: Loan | undefined, confidence: MatchResult['confidence'], reason: string): MatchResult | null =>
  loan ? { loan, confidence, reason } : null;

/** 1. contractRef → high */
const byContractRef: MatchStep = ({ contractRef }, all) => {
  if (!contractRef) return null;
  return hit(all.find((l) => l.contractRef && refsMatch(l.contractRef, contractRef)), 'high', 'contractRef match');
};

/** 2. rumNumber → high */
const byRumNumber: MatchStep = ({ rumNumber }, all) => {
  if (!rumNumber) return null;
  return hit(all.find((l) => (l.rumRefs ?? []).some((r) => refsMatch(r, rumNumber))), 'high', 'rumNumber match');
};

/**
 * 3. creditor exact + initialPrincipal ±1% → medium.
 * Cas plan d'amortissement : sa mensualité (capital + intérêts) exclut
 * l'assurance, donc le signal mensualité ±5% rate le prêt existant
 * (vécu 2026-08-13 : plan Sofinco 262,66 vs prêt 284,41 → doublon créé).
 * Le capital initial, lui, est stable entre les deux sources.
 */
const byCreditorAndPrincipal: MatchStep = ({ creditor, initialPrincipal }, all) => {
  if (!creditor || !initialPrincipal || initialPrincipal <= 0) return null;
  const found = all.find(
    (l) =>
      sameCreditor(l, creditor) &&
      l.initialPrincipal != null &&
      l.initialPrincipal > 0 &&
      Math.abs(l.initialPrincipal - initialPrincipal) <= initialPrincipal * 0.01,
  );
  return hit(found, 'medium', 'creditor + initialPrincipal ±1%');
};

/**
 * 4. creditor exact + endDate à ±62 jours → medium.
 * Filet pour les plans d'amortissement quand le prêt existant n'a pas
 * d'initialPrincipal renseigné : la date de fin du portail créancier et
 * la dernière échéance du plan divergent d'au plus ~1 mensualité.
 */
const byCreditorAndEndDate: MatchStep = ({ creditor, endDate }, all) => {
  if (!creditor || !endDate) return null;
  const target = new Date(endDate).getTime();
  if (!Number.isFinite(target)) return null;
  const found = all.find((l) => {
    if (!sameCreditor(l, creditor) || l.type !== 'classic' || !l.endDate) return false;
    const d = new Date(l.endDate).getTime();
    return Number.isFinite(d) && Math.abs(d - target) <= 62 * 24 * 3600 * 1000;
  });
  return hit(found, 'medium', 'creditor + endDate ±62j');
};

/** 5. creditor exact + monthlyAmount ±5% (au moins 0,50 € de marge) → medium */
const byCreditorAndMonthly: MatchStep = ({ creditor, monthlyAmount }, all) => {
  if (!creditor || !monthlyAmount || monthlyAmount <= 0) return null;
  const tol = Math.max(monthlyAmount * 0.05, 0.5);
  const found = all.find((l) => sameCreditor(l, creditor) && Math.abs(l.monthlyPayment - monthlyAmount) <= tol);
  return hit(found, 'medium', 'creditor + monthlyAmount ±5%');
};

const patternMatches = (pattern: string, text: string): boolean => {
  try {
    return new RegExp(pattern, 'i').test(text);
  } catch {
    return false;
  }
};

/** 6. description regex match → low */
const byDescription: MatchStep = ({ description }, all) => {
  if (!description) return null;
  const found = all.find((l) => !!l.matchPattern && patternMatches(l.matchPattern, description));
  return hit(found, 'low', 'description regex match');
};

const MATCH_STEPS: readonly MatchStep[] = [
  byContractRef,
  byRumNumber,
  byCreditorAndPrincipal,
  byCreditorAndEndDate,
  byCreditorAndMonthly,
  byDescription,
];

/** Premier match des étapes, dans l'ordre ; null si aucune ne trouve. */
export function matchExistingLoan(signals: MatchSignals, all: Loan[]): MatchResult | null {
  for (const step of MATCH_STEPS) {
    const result = step(signals, all);
    if (result) return result;
  }
  return null;
}
