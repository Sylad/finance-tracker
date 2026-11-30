import type { MonthlyStatement, StatementSummary } from './api';

/** Nom lu sur le relevé puis écarté (L202) : montré à l'utilisateur, qui tranche. */
export interface AccountHolderReview {
  read: string;
  reason: 'implausible' | 'differs_from_history';
}

export type AccountHolderDecision = 'use-read' | 'keep';

/** Champs du titulaire posés par le serveur depuis L202 (absents des relevés plus anciens). */
export type StatementWithHolderReview = MonthlyStatement & {
  accountHolderReview?: AccountHolderReview;
  accountHolderConfirmedAt?: string;
};

export type SummaryWithHolderReview = StatementSummary & { accountHolderToReview?: boolean };
