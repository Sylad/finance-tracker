import type { Loan } from '../../models/loan.model';
import type { LoanPatch, LoanPatchSource } from './loans.service';
import { unionRefs } from './loans-identity.helper';

/**
 * Règles de `LoansService.mergeLoanPatch` (L207, sorties de loans.service.ts
 * sans changement de comportement). Priorité des sources :
 *   user > amortization > credit_statement > bank_statement > suggestion
 */

type OverwriteField =
  | 'endDate'
  | 'initialPrincipal'
  | 'maxAmount'
  | 'usedAmount'
  | 'amortizationSchedule'
  | 'lastStatementSnapshot';

/**
 * Champs écrasés tels quels quand la source fait autorité :
 *   - endDate : amortization gagne, credit_statement auto-update OK, user override
 *   - initialPrincipal, amortizationSchedule : amortization-only (sauf user)
 *   - maxAmount, usedAmount : credit_statement-only (revolving) sauf user —
 *     amortization n'a aucune autorité sur l'encours d'un revolving
 *   - lastStatementSnapshot : credit_statement-only
 */
const OVERWRITE_RULES: ReadonlyArray<readonly [OverwriteField, readonly LoanPatchSource[]]> = [
  ['endDate', ['user', 'amortization', 'credit_statement']],
  ['initialPrincipal', ['user', 'amortization']],
  ['maxAmount', ['user', 'credit_statement']],
  ['usedAmount', ['user', 'credit_statement']],
  ['amortizationSchedule', ['user', 'amortization']],
  ['lastStatementSnapshot', ['credit_statement']],
];

function applyOverwrites(loan: Loan, patch: LoanPatch, source: LoanPatchSource): void {
  for (const [field, writers] of OVERWRITE_RULES) {
    if (patch[field] !== undefined && writers.includes(source)) {
      Object.assign(loan, { [field]: patch[field] });
    }
  }
}

/** creditor, contractRef : preserve user-set, auto-fill si vide ; user écrase (vide → undefined). */
function applyIdentifiers(loan: Loan, patch: LoanPatch, isUser: boolean): void {
  if (patch.creditor !== undefined) {
    if (isUser) loan.creditor = patch.creditor || undefined;
    else if (!loan.creditor) loan.creditor = patch.creditor;
  }
  if (patch.contractRef !== undefined) {
    if (isUser) loan.contractRef = patch.contractRef || undefined;
    else if (!loan.contractRef && patch.contractRef) loan.contractRef = patch.contractRef;
  }
  // rumRefs : ADDITIF (union dédup-normalisée)
  if (patch.rumRefs && patch.rumRefs.length > 0) {
    const merged = unionRefs(loan.rumRefs ?? [], patch.rumRefs);
    loan.rumRefs = merged.length > 0 ? merged : undefined;
  }
}

/**
 * startDate : amortization gagne (source canonique), user peut tout écraser,
 * les autres sources auto-fill si vide. taeg : amortization > credit_statement
 * (auto-fill si vide), user override. monthlyPayment : toute source, si > 0.
 */
function applyCanonicalValues(loan: Loan, patch: LoanPatch, source: LoanPatchSource): void {
  const canonical = source === 'user' || source === 'amortization';
  if (patch.startDate !== undefined && (canonical || (!loan.startDate && patch.startDate))) {
    loan.startDate = patch.startDate;
  }
  if (patch.taeg !== undefined && (canonical || (source === 'credit_statement' && loan.taeg == null))) {
    loan.taeg = patch.taeg;
  }
  if (patch.monthlyPayment !== undefined && Number.isFinite(patch.monthlyPayment) && patch.monthlyPayment > 0) {
    loan.monthlyPayment = patch.monthlyPayment;
  }
}

/**
 * type / kind : reclassification autorisée par credit_statement (source PDF
 * officielle) et user. Skip si le loan a un kind='installment' explicite —
 * plus précis qu'un type='classic|revolving', jamais écrasé par un import de
 * relevé mensuel.
 */
function applyTypeAndKind(loan: Loan, patch: LoanPatch, source: LoanPatchSource): void {
  const isUser = source === 'user';
  const authoritative = isUser || source === 'credit_statement';
  const installmentLocked = loan.kind === 'installment';
  if (patch.type !== undefined && authoritative && !installmentLocked && loan.type !== patch.type) {
    loan.type = patch.type;
    // Si type bascule classic↔revolving via PDF, sync kind aussi
    if (loan.kind) loan.kind = patch.type;
  }
  if (patch.kind !== undefined && (isUser || (authoritative && loan.kind !== 'installment'))) {
    loan.kind = patch.kind;
  }
}

/** Applique `patch` à `loan` selon les règles de priorité (mutation en place, sans persistance). */
export function applyLoanPatch(loan: Loan, patch: LoanPatch, source: LoanPatchSource): void {
  applyIdentifiers(loan, patch, source === 'user');
  applyCanonicalValues(loan, patch, source);
  applyOverwrites(loan, patch, source);
  applyTypeAndKind(loan, patch, source);
  loan.updatedAt = new Date().toISOString();
}
