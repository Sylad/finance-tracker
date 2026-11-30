import { Transaction } from './transaction.model';
import { FinancialHealthScore } from './financial-health-score.model';
import { RecurringCredit } from './recurring-credit.model';

export interface ExternalAccountBalance {
  accountNumber: string;
  accountType: 'livret-a' | 'pel' | 'cel' | 'ldds' | 'pea' | 'other';
  balance: number;
  label?: string;
  asOfDate?: string;
}

/**
 * Nom lu sur le relevé puis écarté par la validation du titulaire (L202),
 * gardé pour que l'utilisateur le voie et puisse le valider.
 */
export interface AccountHolderReview {
  read: string;
  reason: 'implausible' | 'differs_from_history';
}

export interface MonthlyStatement {
  id: string;
  month: number;
  year: number;
  uploadedAt: string;
  bankName: string;
  accountHolder: string;
  /** Présent tant que l'utilisateur n'a pas tranché sur un nom lu écarté (L202). */
  accountHolderReview?: AccountHolderReview;
  /** Date ISO à laquelle l'utilisateur a validé `accountHolder` (L202) : il prime sur l'historique. */
  accountHolderConfirmedAt?: string;
  currency: string;
  openingBalance: number;
  closingBalance: number;
  totalCredits: number;
  totalDebits: number;
  transactions: Transaction[];
  healthScore: FinancialHealthScore;
  recurringCredits: RecurringCredit[];
  analysisNarrative: string;
  externalAccountBalances?: ExternalAccountBalance[];
}

export interface AnalysisResponse {
  statement: MonthlyStatement;
  replaced: boolean;
}

export interface StatementSummary {
  id: string;
  month: number;
  year: number;
  uploadedAt: string;
  bankName: string;
  accountHolder: string;
  /** Vrai quand un nom lu a été écarté et attend la décision de l'utilisateur (L202). */
  accountHolderToReview: boolean;
  currency: string;
  openingBalance: number;
  closingBalance: number;
  totalCredits: number;
  totalDebits: number;
  healthScore: number;
  trend: string;
  transactionCount: number;
}
