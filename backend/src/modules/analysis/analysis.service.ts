import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { AnthropicService, ClaudeAnalysisResult } from './anthropic.service';
import { StorageService } from '../storage/storage.service';
import { SnapshotService } from '../snapshots/snapshot.service';
import { AutoSyncService } from '../auto-sync/auto-sync.service';
import { CategoryRulesService } from '../category-rules/category-rules.service';
import { ScoreCalculatorService } from '../score/score-calculator.service';
import { MonthlyStatement, AnalysisResponse, ExternalAccountBalance } from '../../models/monthly-statement.model';
import { Transaction, TransactionCategory } from '../../models/transaction.model';
import { RecurringCredit } from '../../models/recurring-credit.model';
import { applyMerchantDictionary, MERCHANT_DICTIONARY_VERSION } from '../category-rules/merchant-dictionary';
import { applyExceptionalIncomeRule, ExceptionalIncomeFlag } from './exceptional-income.helper';
import { resolveAccountHolder, UNKNOWN_HOLDER } from './account-holder.helper';

@Injectable()
export class AnalysisService {
  private readonly logger = new Logger(AnalysisService.name);

  constructor(
    private readonly anthropic: AnthropicService,
    private readonly storage: StorageService,
    private readonly snapshots: SnapshotService,
    private readonly autoSync: AutoSyncService,
    private readonly categoryRules: CategoryRulesService,
    private readonly scoreCalc: ScoreCalculatorService,
  ) {}

  async reanalyzeStatement(id: string, pdfBuffer: Buffer): Promise<AnalysisResponse> {
    // Re-traite un statement existant avec le prompt FR actuel.
    // Utilisé pour migrer les anciens commentaires anglais vers le français.
    const existing = await this.storage.getStatement(id);
    if (!existing) throw new NotFoundException(`Relevé ${id} introuvable`);
    const result = await this.anthropic.analyzeBankStatement(pdfBuffer);
    const candidate = this.buildStatement(result);
    if (candidate.id !== id) {
      throw new BadRequestException(
        `Le PDF fourni correspond au relevé ${candidate.id}, pas au relevé ${id} demandé. Re-upload le bon PDF.`,
      );
    }
    candidate.transactions = await this.categorize(candidate.transactions);
    await this.applyAccountHolder(candidate);
    await this.applyExceptionalIncome(candidate);
    await this.snapshots.takeSnapshot(`before-reanalyze-${id}`);
    await this.storage.saveStatement(candidate);
    try {
      // Chaque analyse régénère les UUID de transactions : purger les
      // occurrences/mouvements de l'ancienne version AVANT le re-sync, sinon
      // les dédups (statementId, transactionId) sont inopérantes et tirages +
      // virements épargne sont comptés en double (review 2026-08-13).
      await this.autoSync.removeForStatement(candidate.id);
      await this.autoSync.syncStatement(candidate, result.suggestedRecurringExpenses ?? [], { replay: true });
    } catch (e) {
      this.logger.error(`AutoSync failed for ${candidate.id}`, e as Error);
      // Don't block persistence — log and continue.
    }
    this.logger.log(`Re-analyzed statement ${id}`);
    return { statement: candidate, replaced: true };
  }

  /**
   * Priorité : règle utilisateur > dictionnaire de marchands > catégorie de
   * Claude (L75, R7). Le dictionnaire ne passe pas sur les transactions
   * reconnues par une règle, même si celle-ci ne change rien.
   */
  private async categorize(transactions: Transaction[]): Promise<Transaction[]> {
    const ruled = await this.categoryRules.applyWithHits(transactions);
    const { transactions: out, recategorized } = applyMerchantDictionary(ruled.transactions, ruled.matchedIds);
    this.logger.log(`Merchant dictionary v${MERCHANT_DICTIONARY_VERSION}: ${recategorized} transaction(s) recategorized`);
    return out;
  }

  /**
   * Règle « revenu exceptionnel » (solde de tout compte, prime) contre
   * l'historique stocké, puis score recalculé si quelque chose a bougé.
   * Mute `statement` en place ; ne persiste pas.
   */
  async applyExceptionalIncome(statement: MonthlyStatement): Promise<ExceptionalIncomeFlag[]> {
    const previous = (await this.storage.getAllStatements()).filter((s) => s.id !== statement.id);
    const flags = applyExceptionalIncomeRule(statement, previous);
    if (flags.length > 0) {
      statement.healthScore = this.scoreCalc.compute(statement, statement.healthScore.claudeComment);
      for (const f of flags) {
        this.logger.log(
          `Revenu exceptionnel sur ${statement.id} : +${f.exceptionalAmount} € hors récurrence (médiane salaire ${f.baseline} €)`,
        );
      }
    }
    return flags;
  }

  /**
   * Titulaire lu par Claude contrôlé contre l'historique stocké (L198) : un nom
   * vide, une adresse, un organisme ou un nom étranger au titulaire établi par
   * les relevés précédents est remplacé. Mute `statement` en place ; ne persiste pas.
   */
  async applyAccountHolder(statement: MonthlyStatement): Promise<void> {
    const previous = (await this.storage.getAllStatements()).filter((s) => s.id !== statement.id);
    const { holder, rejected } = resolveAccountHolder(statement.accountHolder, previous);
    if (rejected) {
      // Aucun nom dans le journal : ce sont des données personnelles.
      const why = rejected === 'implausible' ? 'vide, adresse ou organisme' : 'différent du titulaire des relevés précédents';
      const kept = holder === UNKNOWN_HOLDER ? 'titulaire inconnu' : 'titulaire des relevés précédents retenu';
      this.logger.warn(`Titulaire lu sur ${statement.id} refusé (${why}) : ${kept}`);
    }
    statement.accountHolder = holder;
  }

  async analyzeAndPersist(pdfBuffer: Buffer): Promise<AnalysisResponse> {
    const result = await this.anthropic.analyzeBankStatement(pdfBuffer);
    const statement = this.buildStatement(result);

    statement.transactions = await this.categorize(statement.transactions);
    await this.applyAccountHolder(statement);
    await this.applyExceptionalIncome(statement);
    const existing = await this.storage.getStatement(statement.id);
    const replaced = existing !== null;

    await this.snapshots.takeSnapshot(replaced ? `before-replace-${statement.id}` : `before-save-${statement.id}`);
    await this.storage.saveStatement(statement);
    try {
      if (replaced) {
        // Même purge que reanalyze : les tx du relevé remplacé ont de
        // nouveaux UUID, les anciennes occurrences doivent partir d'abord.
        await this.autoSync.removeForStatement(statement.id);
      }
      await this.autoSync.syncStatement(statement, result.suggestedRecurringExpenses ?? [], { replay: replaced });
    } catch (e) {
      this.logger.error(`AutoSync failed for ${statement.id}`, e as Error);
      // Don't block persistence — log and continue.
    }
    this.logger.log(`${replaced ? 'Replaced' : 'Saved'} statement ${statement.id} (score: ${statement.healthScore.total})`);

    return { statement, replaced };
  }

  buildStatement(result: ClaudeAnalysisResult): MonthlyStatement {
    const month = result.statementMonth;
    const year = result.statementYear;
    const id = `${year}-${String(month).padStart(2, '0')}`;
    const currency = result.currency ?? 'EUR';

    const transactions: Transaction[] = result.transactions.map((t) => ({
      id: randomUUID(),
      date: t.date,
      description: t.description,
      normalizedDescription: t.normalizedDescription,
      amount: t.amount,
      currency,
      category: (t.category as TransactionCategory) ?? 'other',
      subcategory: t.subcategory ?? '',
      isRecurring: t.isRecurring ?? false,
      recurringCreditEndDate: t.recurringCreditEndDate ?? null,
      confidence: t.confidence ?? 0.5,
      targetAccountNumber: t.targetAccountNumber ?? null,
    }));

    const recurringCredits: RecurringCredit[] = (result.recurringCredits ?? []).map((rc) => {
      const endDate = rc.contractEndDate ?? null;
      const isActive = endDate ? new Date(endDate) >= new Date() : true;
      return {
        id: randomUUID(),
        description: rc.description,
        normalizedDescription: rc.normalizedDescription,
        monthlyAmount: rc.monthlyAmount,
        currency,
        frequency: (rc.frequency as RecurringCredit['frequency']) ?? 'monthly',
        firstSeenDate: rc.firstSeenDate,
        lastSeenDate: rc.lastSeenDate,
        contractEndDate: endDate,
        endDateConfidence: (rc.endDateConfidence as RecurringCredit['endDateConfidence']) ?? 'none',
        category: (rc.category as RecurringCredit['category']) ?? 'other',
        isActive,
      };
    });

    const totalCredits = transactions
      .filter((t) => t.amount > 0)
      .reduce((sum, t) => sum + t.amount, 0);
    const totalDebits = transactions
      .filter((t) => t.amount < 0)
      .reduce((sum, t) => sum + Math.abs(t.amount), 0);

    const partial: MonthlyStatement = {
      id,
      month,
      year,
      uploadedAt: new Date().toISOString(),
      bankName: result.bankName ?? 'Unknown',
      accountHolder: result.accountHolder ?? UNKNOWN_HOLDER,
      currency,
      openingBalance: result.openingBalance ?? 0,
      closingBalance: result.closingBalance ?? 0,
      totalCredits,
      totalDebits,
      transactions,
      // healthScore filled in below; placeholder zeros to satisfy the type
      healthScore: { total: 0, breakdown: { savingsRate: 0, expenseControl: 0, debtBurden: 0, cashFlowBalance: 0, irregularSpending: 0 }, trend: 'insufficient_data', claudeComment: '' },
      recurringCredits,
      analysisNarrative: result.analysisNarrative ?? '',
      externalAccountBalances: (result.externalAccountBalances ?? []).map((b) => ({
        accountNumber: b.accountNumber,
        accountType: (['livret-a', 'pel', 'cel', 'ldds', 'pea'].includes(b.accountType) ? b.accountType : 'other') as ExternalAccountBalance['accountType'],
        balance: b.balance,
        label: b.label,
        asOfDate: b.asOfDate,
      })),
    };

    partial.healthScore = this.scoreCalc.compute(partial, result.claudeHealthComment ?? '');
    return partial;
  }
}
