import type { Loan } from '../../models/loan.model';
import { monthKey } from '../../common/month-key';
import { PAY_IN_N_PATTERN } from './loans-patterns';
import { loanKind } from './loans-identity.helper';

/**
 * Critères de `LoansService.getSuspiciousLoans` (L207, sortis de
 * loans.service.ts sans changement de comportement).
 */

export interface SuspiciousLoan {
  id: string;
  name: string;
  creditor?: string;
  monthlyPayment: number;
  occurrencesCount: number;
  lastOccurrenceDate: string | null;
  reason: string;
}

/** Mois (YYYY-MM) et id du relevé bancaire le plus récent. */
export interface LastStatementRef {
  month: string;
  ids: Set<string>;
}

const DAY_MS = 24 * 3600 * 1000;

export function lastOccurrenceDate(loan: Loan): string | null {
  if (loan.occurrencesDetected.length === 0) return null;
  return loan.occurrencesDetected.reduce(
    (max, o) => (o.date > max ? o.date : max),
    loan.occurrencesDetected[0].date,
  );
}

function suspect(loan: Loan, reason: string, lastDate = lastOccurrenceDate(loan)): SuspiciousLoan {
  return {
    id: loan.id,
    name: loan.name,
    creditor: loan.creditor,
    monthlyPayment: loan.monthlyPayment,
    occurrencesCount: loan.occurrencesDetected.length,
    lastOccurrenceDate: lastDate,
    reason,
  };
}

const statementMonth = (s: { year: number; month: number }): string =>
  `${s.year}-${String(s.month).padStart(2, '0')}`;

export function lastStatementRef(stmts: ReadonlyArray<{ id: string; year: number; month: number }>): LastStatementRef | null {
  if (stmts.length === 0) return null;
  const last = [...stmts].sort((a, b) => statementMonth(b).localeCompare(statementMonth(a)))[0];
  return { month: statementMonth(last), ids: new Set([last.id]) };
}

/** Critère 1 : regex pay-in-N sur name ou matchPattern. */
function payInNByName(loan: Loan): SuspiciousLoan | null {
  const nameMatch = PAY_IN_N_PATTERN.test(loan.name);
  const patternMatch = loan.matchPattern && PAY_IN_N_PATTERN.test(loan.matchPattern);
  if (!nameMatch && !patternMatch) return null;
  return suspect(loan, nameMatch ? `Nom matche pattern pay-in-N: "${loan.name}"` : `matchPattern matche pay-in-N`);
}

/** Nombre de mois calendaires couverts du premier au dernier mois (bornes incluses). */
function monthsSpan(sortedMonths: string[]): number {
  const firstM = sortedMonths[0];
  const lastM = sortedMonths[sortedMonths.length - 1];
  return (
    (Number(lastM.slice(0, 4)) - Number(firstM.slice(0, 4))) * 12 +
    (Number(lastM.slice(5, 7)) - Number(firstM.slice(5, 7))) +
    1
  );
}

/** Critère 2 : ≤4 occurrences sur ≤4 mois consécutifs, arrêtées depuis ≥ 60 jours. */
function shortStoppedSeries(loan: Loan, todayMs: number): SuspiciousLoan | null {
  const occCount = loan.occurrencesDetected.length;
  if (occCount === 0 || occCount > 4) return null;
  const months = new Set<string>(loan.occurrencesDetected.map((o) => monthKey(o.date)));
  if (months.size > 4) return null;
  const span = monthsSpan(Array.from(months).sort());
  if (span > 4) return null; // span > 4 mois → pas un pay-in-4
  const lastDate = lastOccurrenceDate(loan);
  if (!lastDate) return null;
  const daysSinceLast = (todayMs - new Date(lastDate + 'T00:00:00Z').getTime()) / DAY_MS;
  if (daysSinceLast < 60) return null;
  return suspect(
    loan,
    `${occCount} occurrence(s) sur ${span} mois, dernière il y a ${Math.round(daysSinceLast)}j — typique pay-in-N`,
    lastDate,
  );
}

/**
 * Critères 1 et 2. Les loans déjà modélisés comme installment sont légitimes
 * (c'est exactement le pattern qu'on veut détecter, pas un faux positif).
 */
export function payInNSuspect(loan: Loan, todayMs: number): SuspiciousLoan | null {
  if (loanKind(loan) === 'installment') return null;
  return payInNByName(loan) ?? shortStoppedSeries(loan, todayMs);
}

/**
 * Critère 3 : invariant "absent du dernier relevé". Un crédit actif
 * (classic/revolving) avec startDate ≤ mois du dernier relevé DOIT y avoir
 * une occurrence ; sinon il est terminé ou doublon. Un startDate postérieur
 * au dernier relevé est un faux positif (loan trop frais), exclu.
 */
export function absentFromLastStatement(loan: Loan, last: LastStatementRef): SuspiciousLoan | null {
  if (!loan.isActive || loanKind(loan) === 'installment') return null;
  if (loan.startDate && monthKey(loan.startDate) > last.month) return null;
  const seenInLast = loan.occurrencesDetected.some(
    (o) => last.ids.has(o.statementId) || monthKey(o.date) === last.month,
  );
  if (seenInLast) return null;
  return suspect(
    loan,
    `Absent du dernier relevé (${last.month}) — invariant "1 débit/mois max" violé : soit terminé, soit doublon`,
  );
}
