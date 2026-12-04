import { Injectable, Logger } from '@nestjs/common';
import { SavingsService } from '../savings/savings.service';
import { LoansService } from '../loans/loans.service';
import { LoanSuggestionsService } from '../loan-suggestions/loan-suggestions.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { StorageService } from '../storage/storage.service';
import { EventBusService } from '../events/event-bus.service';
import { MonthlyStatement } from '../../models/monthly-statement.model';
import { Transaction } from '../../models/transaction.model';
import { SavingsAccount } from '../../models/savings-account.model';
import type { Loan } from '../../models/loan.model';
import type { IncomingSuggestion } from '../../models/loan-suggestion.model';
import { PAY_IN_N_PATTERN as PAY_IN_N_PATTERN_SHARED } from '../loans/loans-patterns';
import {
  MORTGAGE_BANKS,
  canonicalInstitution,
  hasCreditWord,
  isCreditInstitution,
  mortgageBankMatchPattern,
} from '../loans/credit-institutions';
import { escapeRegex } from '../../common/regex.util';
import { foldAccents } from '../../common/text';
import { monthKey } from '../../common/month-key';
import { normalizeAccountNumber } from '../../common/account-number';
import { formatDecimalFr } from '../../common/money';
import {
  allocatedTxIds,
  isEarlyRepayment,
  matchInstallmentPayments,
  normalizeIdentifier,
  pickStandardLoanTxs,
  pickSubscriptionTxs,
} from './auto-sync-matching.helper';

type PendingSuggestion = Awaited<ReturnType<LoanSuggestionsService['getPending']>>[number];
type SuggWithCreditor = PendingSuggestion & { creditor: string };

@Injectable()
export class AutoSyncService {
  private readonly logger = new Logger(AutoSyncService.name);

  constructor(
    private readonly savings: SavingsService,
    private readonly loans: LoansService,
    private readonly suggestions: LoanSuggestionsService,
    private readonly subscriptions: SubscriptionsService,
    private readonly storage: StorageService,
    private readonly bus: EventBusService,
  ) {}

  /** `replay` : relevé déjà connu (reanalyze, remplacement) — `removeForStatement`
   *  a supprimé l'intérêt estimé du relevé ; le solde du jour n'étant pas celui de
   *  l'époque, il est recréé sur le solde reconstruit (jamais sur le solde courant). */
  async syncStatement(
    statement: MonthlyStatement,
    claudeSuggestions: IncomingSuggestion[] = [],
    opts: { replay?: boolean } = {},
  ): Promise<void> {
    await this.autoDiscoverSavings(statement);
    await this.syncSavings(statement, { replay: opts.replay ?? false, estimateInterestForAll: opts.replay ?? false });
    await this.syncLoans(statement);
    await this.syncSubscriptions(statement);
    if (claudeSuggestions.length > 0) {
      await this.suggestions.upsertMany(statement.id, claudeSuggestions);
    }
    await this.autoCreateLoansFromSuggestions();
    await this.autoDeactivateStaleLoans();
    this.bus.emit('accounts-synced');
  }

  /**
   * Reset des subscriptions : purge tous les subs, puis (l'user re-accepte
   * manuellement les suggestions). Pas de auto-create depuis suggestions
   * pour les subs (contrairement aux loans) — c'est l'user qui valide.
   */
  async resetSubscriptions(): Promise<{ deletedSubscriptions: number; resetSuggestions: number }> {
    const deletedSubscriptions = (await this.subscriptions.deleteAll()).deletedCount;
    // Reset les suggestions de type 'subscription' à pending (toutes les
    // suggestions en fait, comme on fait pour loans : leur status sera
    // re-évalué au prochain accept user).
    const resetSuggestions = (await this.suggestions.resetAllToPending()).resetCount;
    this.bus.emit('accounts-synced');
    this.logger.log(
      `Reset subscriptions: ${deletedSubscriptions} supprimées, ${resetSuggestions} suggestions reset à pending`,
    );
    return { deletedSubscriptions, resetSuggestions };
  }

  /**
   * Matcher live pour les subscriptions à l'arrivée d'un nouveau relevé.
   * Pour chaque sub actif avec matchPattern, parcourt les transactions du
   * relevé, dédupe per-month (invariant 1 retrait/mois max par sub) +
   * cross-sub (1 tx ↔ 1 sub unique).
   */
  private async syncSubscriptions(statement: MonthlyStatement): Promise<void> {
    const subs = await this.subscriptions.getAll();
    if (subs.length === 0) return;
    // Cross-sub dedup : tx déjà attribuées à un autre sub dans ce statement
    const usedTxIds = allocatedTxIds(subs, statement.id);
    for (const sub of subs) {
      if (!sub.isActive || !sub.matchPattern) continue;
      const regex = this.compilePattern(sub.matchPattern, `subscription ${sub.id}`);
      if (!regex) continue;
      for (const best of pickSubscriptionTxs(sub, regex, statement.transactions, usedTxIds)) {
        await this.subscriptions.addOccurrence(sub.id, {
          statementId: statement.id,
          date: best.date,
          amount: best.amount,
          transactionId: best.id,
          description: best.description,
          source: 'bank_statement',
        });
        usedTxIds.add(best.id);
      }
    }
  }

  /** Motif compilé (insensible à la casse) ; null + avertissement s'il est invalide. */
  private compilePattern(pattern: string, owner: string): RegExp | null {
    try {
      return new RegExp(pattern, 'i');
    } catch {
      this.logger.warn(`Invalid regex on ${owner}: ${pattern}`);
      return null;
    }
  }

  /**
   * Reset total des loans : supprime tous les loans + reset toutes les
   * suggestions à 'pending', puis :
   *  1. autoCreateLoansFromSuggestions() avec le nouvel invariant "1 débit
   *     /mois max par crédit" → recrée des loans propres depuis les patterns
   *     suggérés (déjà analysés par Claude lors des imports précédents).
   *  2. syncLoans() sur chaque statement en ordre chronologique → repopule
   *     les occurrencesDetected sur les loans fraîchement créés.
   *  3. autoDeactivateStaleLoans() → marque inactifs les loans absents des
   *     2 derniers relevés (corollaire de l'invariant).
   *
   * Suggestions non supprimées (les PDFs sources ne sont pas persistés ;
   * sans Claude on ne pourrait pas les reconstruire). Si l'user veut un
   * vrai reset depuis zéro, il peut ré-importer 1-2 relevés pour relancer
   * l'analyse Claude.
   */
  async resetAndReplayLoans(): Promise<{
    deletedLoans: number;
    resetSuggestions: number;
    replayedStatements: number;
    finalLoans: number;
  }> {
    const deletedLoans = (await this.loans.deleteAll()).deletedCount;
    const resetSuggestions = (await this.suggestions.resetAllToPending()).resetCount;

    // 1. Re-créer les loans depuis les suggestions (avec nouvel invariant)
    await this.autoCreateLoansFromSuggestions();

    // 2. Replay syncLoans sur statements existants en ordre chronologique
    const allStatements = await this.storage.getAllStatements();
    const sorted = [...allStatements].sort((a, b) => {
      const ka = `${a.year}-${String(a.month).padStart(2, '0')}`;
      const kb = `${b.year}-${String(b.month).padStart(2, '0')}`;
      return ka.localeCompare(kb);
    });
    for (const stmt of sorted) {
      await this.syncLoans(stmt);
    }

    // 3. Désactive les loans absents des 2 derniers relevés
    await this.autoDeactivateStaleLoans();
    this.bus.emit('accounts-synced');

    const finalLoans = (await this.loans.getAll()).length;
    this.logger.log(
      `Reset+replay loans: deleted=${deletedLoans} loans, reset=${resetSuggestions} suggestions to pending, replayed=${sorted.length} statements, final=${finalLoans} loans`,
    );
    return { deletedLoans, resetSuggestions, replayedStatements: sorted.length, finalLoans };
  }

  /**
   * Re-évalue le statut actif/inactif de tous les crédits sans avoir besoin
   * de ré-importer un PDF. Utile après un changement de seuil ou pour rafraîchir
   * manuellement.
   */
  async recomputeLoanStatuses(): Promise<{ deactivated: number }> {
    const before = (await this.loans.getAll()).filter((l) => l.isActive).length;
    await this.autoDeactivateStaleLoans();
    const after = (await this.loans.getAll()).filter((l) => l.isActive).length;
    this.bus.emit('accounts-synced');
    return { deactivated: before - after };
  }

  /**
   * Auto-discovery : pour chaque compte épargne externe affiché dans le PDF qui n'est
   * pas encore connu (par accountNumber), on le crée avec defaults intelligents.
   */
  private async autoDiscoverSavings(statement: MonthlyStatement): Promise<void> {
    const externals = statement.externalAccountBalances ?? [];
    for (const eb of externals) {
      if (!eb.accountNumber || eb.balance == null) continue;
      try {
        const result = await this.savings.upsertFromBankExtract(eb, statement.month, statement.year);
        if (result.created) {
          this.logger.log(`Auto-discovered savings account: ${result.account.name} (${eb.accountType})`);
        }
      } catch (e) {
        this.logger.warn(`Failed to auto-discover savings for accountNumber=${eb.accountNumber}: ${(e as Error).message}`);
      }
    }
  }

  async removeForStatement(statementId: string): Promise<void> {
    await this.savings.removeMovementsForStatement(statementId);
    await this.loans.removeOccurrencesForStatement(statementId);
    // Les occurrences d'abonnements aussi — sinon monthsAlreadySeen bloque à
    // jamais le rattachement au ré-import du mois (review 2026-08-13).
    await this.subscriptions.removeOccurrencesForStatement(statementId);
    this.bus.emit('accounts-synced');
  }

  /** Replays ciblés (resync) : uniquement la brique demandée, sans
   *  auto-création/désactivation ni sync des autres domaines. */
  async replaySavings(statement: MonthlyStatement, opts: { estimateInterestFor?: string } = {}): Promise<void> {
    // Par défaut, jamais d'intérêts estimés : rejouer UN relevé ancien les
    // appliquerait au solde courant, pas à celui de l'époque. Le resync complet
    // (ASC, après clearDetectedMovements) passe estimateInterestFor : le solde
    // du SEUL compte remis à zéro y est reconstruit relevé après relevé, son
    // estimation redevient juste ; les autres comptes gardent leur solde courant.
    await this.syncSavings(statement, { replay: true, estimateInterestFor: opts.estimateInterestFor });
  }

  async replayLoans(statement: MonthlyStatement): Promise<void> {
    await this.syncLoans(statement);
  }

  private async syncSavings(
    statement: MonthlyStatement,
    opts: { replay?: boolean; estimateInterestFor?: string; estimateInterestForAll?: boolean } = {},
  ): Promise<void> {
    const accounts = await this.savings.getAll();
    const replay = opts.replay ?? false;
    for (const acc of accounts) {
      // Priority 1: bank-extract recalibration (if account has an accountNumber).
      // Pas d'intérêts estimés ici : le solde officiel du relevé inclut déjà
      // les intérêts crédités par la banque (sinon double comptage).
      if (await this.recalibrateFromExtract(acc, statement)) continue;
      // Priority 2: match by targetAccountNumber on transactions ; Priority 3: regex fallback
      await this.addDetectedMovements(acc, statement);
      await this.maybeAddInterest(acc, statement, replay && !opts.estimateInterestForAll && acc.id !== opts.estimateInterestFor, replay);
    }
  }

  /** Recalibre le solde sur le relevé bancaire quand il cite ce compte ; false si le relevé ne le cite pas. */
  private async recalibrateFromExtract(acc: SavingsAccount, statement: MonthlyStatement): Promise<boolean> {
    if (!acc.accountNumber) return false;
    const normAcc = normalizeAccountNumber(acc.accountNumber);
    const match = (statement.externalAccountBalances ?? []).find(
      (eb) => normalizeAccountNumber(eb.accountNumber) === normAcc,
    );
    if (!match) return false;
    // Idempotence: skip if a bank-extract movement for this statement already exists.
    // Un relevé plus ANCIEN qu'un recalibrage déjà appliqué ne doit jamais
    // écraser le solde (import dans le désordre → le solde serait rembobiné
    // vers une valeur périmée). Les statementId "YYYY-MM" se comparent
    // lexicographiquement.
    const blocked = acc.movements.some(
      (m) => m.source === 'bank-extract' && (m.statementId === statement.id || (m.statementId != null && m.statementId > statement.id)),
    );
    if (!blocked) {
      await this.savings.addMovement(acc.id, {
        date: match.asOfDate ?? `${statement.year}-${String(statement.month).padStart(2, '0')}-01`,
        amount: Math.round((match.balance - acc.currentBalance) * 100) / 100,
        source: 'bank-extract',
        statementId: statement.id,
        transactionId: null,
        note: 'Solde recalibré depuis le relevé',
      });
    }
    return true;
  }

  /**
   * Mouvements détectés dans les transactions : par compte destinataire si le
   * relevé en cite (priorité 2), sinon par motif (priorité 3). Convention : un
   * débit côté courant (amount<0) = dépôt sur compte épargne (+).
   */
  private async addDetectedMovements(acc: SavingsAccount, statement: MonthlyStatement): Promise<void> {
    const normAcc = acc.accountNumber ? normalizeAccountNumber(acc.accountNumber) : null;
    const byTarget = normAcc
      ? statement.transactions.filter(
          (t) => t.targetAccountNumber && normalizeAccountNumber(t.targetAccountNumber) === normAcc,
        )
      : [];
    const matches = byTarget.length > 0 ? byTarget : this.savingsRegexMatches(acc, statement.transactions);
    for (const t of matches) await this.safeAddMovement(acc, t, -t.amount, statement.id);
  }

  /** Transactions qui matchent le motif du compte ; un mouvement daté avant le solde initial est déjà compris dans ce solde (compte ouvert après coup, re-scan) → ignoré. */
  private savingsRegexMatches(acc: SavingsAccount, transactions: Transaction[]): Transaction[] {
    if (!acc.matchPattern) return [];
    const regex = this.compilePattern(acc.matchPattern, `savings ${acc.id}`);
    if (!regex) return [];
    return transactions.filter(
      (t) => regex.test(t.description) && (!acc.initialBalanceDate || t.date >= acc.initialBalanceDate),
    );
  }

  private async safeAddMovement(acc: SavingsAccount, t: Transaction, amount: number, statementId: string): Promise<void> {
    const dup = acc.movements.some((m) => m.statementId === statementId && m.transactionId === t.id);
    if (dup) return;
    await this.savings.addMovement(acc.id, {
      date: t.date,
      amount,
      source: 'detected',
      statementId,
      transactionId: t.id,
      note: `Auto: ${t.description}`,
    });
  }

  private async maybeAddInterest(
    acc: SavingsAccount,
    statement: MonthlyStatement,
    skip: boolean,
    reconstruct: boolean,
  ): Promise<void> {
    // `skip` = rejeu sans estimation (solde du jour sans rapport avec l'époque
    // du relevé : vécu, +10,38 € sur un PEL ouvert après coup). Ce n'est PAS la
    // règle de tout replay : reanalyze, remplacement de relevé et resync
    // estiment, sur le solde RECONSTRUIT (`reconstruct`), pour ne pas perdre
    // l'intérêt supprimé par removeForStatement — ne pas rétablir `skip` partout.
    if (skip) return;
    if (statement.month !== acc.interestAnniversaryMonth) return;
    // Pas d'intérêts pour une période où le compte n'existait pas encore
    // (vécu : replay du relevé de janvier → +10,38 € d'intérêts sur un PEL
    // ouvert fin mars de la même année).
    const stmtKey = `${statement.year}-${String(statement.month).padStart(2, '0')}`;
    if (acc.initialBalanceDate && stmtKey < monthKey(acc.initialBalanceDate)) return;
    const alreadyDone = acc.movements.some((m) => m.source === 'interest' && m.date.startsWith(`${statement.year}-`));
    if (alreadyDone) return;
    // Estimation simple : balance × taux annuel. En rejeu (resync), le solde
    // courant contient encore les mouvements manual / bank-extract postérieurs
    // au relevé : on les retire pour retrouver le solde à la fin du mois du relevé.
    // Dernier jour RÉEL du mois (jour 0 du mois suivant) : jamais un « 31/06 » ni un « 31/02 ».
    const lastDay = new Date(Date.UTC(statement.year, statement.month, 0)).getUTCDate();
    const monthEnd = `${statement.year}-${String(statement.month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
    const balance = reconstruct
      ? acc.currentBalance - acc.movements.filter((m) => m.date > monthEnd).reduce((s, m) => s + m.amount, 0)
      : acc.currentBalance;
    const interest = Math.round(balance * acc.interestRate * 100) / 100;
    if (interest <= 0) return;
    await this.savings.addMovement(acc.id, {
      date: monthEnd,
      amount: interest,
      source: 'interest',
      statementId: statement.id,
      transactionId: null,
      note: `Intérêts ${statement.year} (${(acc.interestRate * 100).toFixed(2)}%)`,
    });
  }

  private async syncLoans(statement: MonthlyStatement): Promise<void> {
    const loans = await this.loans.getAll();
    // Invariant "1 transaction bancaire ↔ 1 crédit" : les tx déjà occurrences
    // d'un loan sur ce statement (runs précédents inclus) ne sont pas réallouées.
    const allocated = allocatedTxIds(loans, statement.id);
    // Identifiants (contrat/RUM) de TOUS les crédits actifs : une tx qui porte
    // l'identifiant d'un autre crédit ne peut pas être un match regex-only du
    // crédit courant (sinon le 1er Sofinco traité vole les virements du 2e).
    const active = loans.filter((l) => l.isActive);
    const idsOf = (l: Loan) =>
      [l.contractRef ?? '', ...(l.rumRefs ?? [])].map(normalizeIdentifier).filter((x) => x.length >= 4);
    for (const loan of active) {
      if (LoansService.getLoanKind(loan) === 'installment') {
        await this.syncInstallmentLoan(loan, statement);
      } else {
        const foreignIds = active.filter((l) => l.id !== loan.id).flatMap(idsOf);
        await this.syncStandardLoan(loan, statement, allocated, foreignIds);
      }
    }
    await this.syncDraws(statement, allocated);
  }

  /**
   * Tirages sur réserves renouvelables : un virement ENTRANT (amount > 0) dont
   * le libellé matche un revolving actif = argent tiré de la réserve vers le
   * compte → usedAmount augmente (occurrence source='draw').
   *
   * - Ignoré si daté ≤ statementDate du dernier relevé de crédit (le tirage
   *   est déjà compté dans le solde de baseline).
   * - Si plusieurs réserves du même créancier matchent (2 SOFINCO…), affecté à
   *   celle qui a la plus grande marge sous plafond, avec un warn — le TOTAL
   *   reste juste, le prochain relevé de crédit recale la répartition.
   */
  private async syncDraws(statement: MonthlyStatement, allocatedTxIds: Set<string>): Promise<void> {
    const loans = await this.loans.getAll();
    const revolvings = loans.filter((l) => l.isActive && LoansService.getLoanKind(l) === 'revolving');
    if (revolvings.length === 0) return;

    const matchesLoan = (loan: Loan, desc: string): boolean => {
      const lower = desc.toLowerCase();
      const ids = [loan.contractRef ?? '', ...(loan.rumRefs ?? [])]
        .map((s) => s.toLowerCase().trim())
        .filter((s) => s.length >= 4);
      if (ids.some((id) => lower.includes(id))) return true;
      if (!loan.matchPattern) return false;
      try { return new RegExp(loan.matchPattern, 'i').test(desc); }
      catch { return false; }
    };
    const afterBaseline = (loan: Loan, date: string): boolean => {
      const baseline = loan.lastStatementSnapshot?.extractedValues?.statementDate;
      return !baseline || date > baseline;
    };

    const drawsByLoan = new Map<string, Parameters<LoansService['addOccurrences']>[1]>();
    for (const t of statement.transactions) {
      if (t.amount <= 0 || allocatedTxIds.has(t.id)) continue;
      const candidates = revolvings.filter((l) => matchesLoan(l, t.description) && afterBaseline(l, t.date));
      if (candidates.length === 0) continue;
      const headroom = (l: Loan) => (l.maxAmount ?? 0) - (l.usedAmount ?? 0);
      const target = candidates.reduce((best, l) => (headroom(l) > headroom(best) ? l : best));
      if (candidates.length > 1) {
        this.logger.warn(
          `Tirage +${t.amount}€ "${t.description}" ambigu entre ${candidates.map((l) => l.name).join(' / ')} — affecté à ${target.name} (plus grande marge sous plafond)`,
        );
      }
      allocatedTxIds.add(t.id);
      const batch = drawsByLoan.get(target.id) ?? [];
      batch.push({
        statementId: statement.id,
        date: t.date,
        amount: t.amount,
        transactionId: t.id,
        description: t.description,
        source: 'draw' as const,
      });
      drawsByLoan.set(target.id, batch);
      // Répercute localement pour que le choix de marge des tirages suivants
      // du même statement reste cohérent.
      target.usedAmount = (target.usedAmount ?? 0) + t.amount;
    }
    // Un RMW par crédit, après le choix des cibles (L13).
    for (const [loanId, occs] of drawsByLoan) await this.loans.addOccurrences(loanId, occs);
  }

  /**
   * Matcher spécialisé pour les loans `kind='installment'` (paiements en N
   * fois). Pour chaque ligne `installmentSchedule[i]` non payée, cherche une
   * transaction qui matche dans le statement courant :
   *   - description contient le creditor OU le merchant (case + accents normalisés)
   *   - date dans [dueDate-3j, dueDate+15j] : Cofidis prélève typiquement
   *     7-11j après l'échéance contractuelle
   *   - amount ±0.50€
   *   - transactionId pas déjà alloué à un autre loan installment (cross-loan
   *     dedup, invariant 1 débit ↔ 1 loan)
   *   - choisit la transaction dont la date est la plus proche de dueDate
   *
   * Si match → addOccurrence + marque la ligne paid=true.
   */
  private async syncInstallmentLoan(loan: Loan, statement: MonthlyStatement): Promise<void> {
    const schedule = loan.installmentSchedule;
    if (!schedule || schedule.length === 0) return;
    if (!foldAccents(loan.creditor ?? '') && !foldAccents(loan.installmentMerchant ?? '')) return;
    // Cross-loan dedup : tx déjà allouées à d'autres loans actifs (toutes kinds)
    const usedTxIds = allocatedTxIds(await this.loans.getAll(), statement.id, loan.id);
    const payments = matchInstallmentPayments(loan, statement.id, statement.transactions, usedTxIds);
    // Un seul read-modify-write pour tout le relevé (L13 t3) : l'occurrence et
    // la ligne payée sont écrites ensemble (dédup par addOccurrence conservée).
    if (payments.length > 0) {
      await this.loans.recordInstallmentPayments(loan.id, payments);
      this.logger.log(`syncInstallmentLoan ${loan.id} : ${payments.length} échéance(s) marquée(s) payée(s)`);
    }
  }

  /**
   * Matcher pour kind='classic'|'revolving'.
   *
   * Les identifiants (contractRef/rumRefs) sont un signal de RENFORT, pas une
   * condition nécessaire : les libellés bancaires LBP ne portent presque jamais
   * la référence contrat ("Prélèvement Floa"). Exiger identifier AND regex
   * (comportement 2026-05 → 2026-08) rendait le matching bancaire impossible
   * pour tout loan enrichi depuis un relevé de crédit → 0 occurrence →
   * désactivation massive par autoDeactivateStaleLoans.
   *
   * L'ambiguïté multi-crédits même créancier (la raison d'être du AND) est
   * résolue par : débits uniquement, 1 occurrence max par mois calendaire
   * (la plus proche du monthlyPayment), et cross-loan dedup via allocatedTxIds.
   */
  private async syncStandardLoan(
    loan: Loan,
    statement: MonthlyStatement,
    allocatedTxIds: Set<string>,
    foreignIds: string[] = [],
  ): Promise<void> {
    let regex: RegExp | null = null;
    if (loan.matchPattern) {
      regex = this.compilePattern(loan.matchPattern, `loan ${loan.id}`);
      if (!regex) return;
    }
    // Comparaison sans espaces/points/tirets des deux côtés : le n° de
    // contrat est stocké « 471 283 395 60 » (relevé de crédit) mais le
    // libellé bancaire dit « 47128339560 » (vécu 2026-08, 22 691 € de
    // remboursements anticipés non rattachés).
    const normalizedIds = [...(loan.contractRef ? [loan.contractRef] : []), ...(loan.rumRefs ?? [])]
      .map((s) => normalizeIdentifier(s))
      .filter((s) => s.length >= 4);
    if (normalizedIds.length === 0 && !regex) return;

    const NOT_A_CREDIT = /\b(COMPTANT|PAIEMENT CB|ACHAT CB|CB CARREFOUR|RETRAIT)\b/i;
    // Débits uniquement : un crédit n'est jamais crédité, et addOccurrence
    // décrémente usedAmount en valeur absolue — un virement entrant qui
    // matcherait la regex fausserait l'encours.
    const candidates = statement.transactions.filter(
      (t) => t.amount < 0 && !allocatedTxIds.has(t.id) && !NOT_A_CREDIT.test(t.description),
    );
    const picked = pickStandardLoanTxs(loan, candidates, regex, normalizedIds, foreignIds);

    // Un seul read-modify-write pour tout le lot du relevé (L13) ; l'ordre est
    // conservé, donc la dédup mensuelle de addOccurrence s'applique comme avant.
    for (const t of picked) allocatedTxIds.add(t.id);
    if (picked.length === 0) return;
    await this.loans.addOccurrences(
      loan.id,
      picked.map((t) => ({
        statementId: statement.id,
        date: t.date,
        amount: t.amount,
        transactionId: t.id,
        description: t.description,
        ...(isEarlyRepayment(t, loan.monthlyPayment) ? { source: 'early_repayment' as const } : {}),
      })),
    );
  }

  // Whitelist stricte des organismes de crédit : liste UNIQUE partagée avec
  // credit-detection (loans/credit-institutions.ts, L44). Si Claude met
  // `creditor` à autre chose (BPCE Assurances, Predica, EDF…), on n'auto-crée
  // PAS de Loan : la suggestion reste pending pour tri manuel.

  // Pattern factorisé dans loans/loans-patterns.ts (réutilisé par item 6
  // cleanup rétrospectif).
  private static readonly PAY_IN_N_PATTERN = PAY_IN_N_PATTERN_SHARED;

  /**
   * Seuil minimum d'occurrences pour auto-créer un Loan depuis une suggestion.
   * Un paiement en 4 fois a 4 occurrences MAX. Un vrai crédit conso ou auto
   * dépasse normalement les 6 mois. Au-dessous de ce seuil, snooze pour tri
   * manuel — l'user peut accepter via UI s'il sait que c'est un vrai crédit.
   */
  private static readonly MIN_OCCURRENCES_AUTO_CREATE = 5;

  private async autoCreateLoansFromSuggestions(): Promise<void> {
    const byKey = await this.bucketLoanSuggestions(await this.suggestions.getPending());
    // For each (creditor, amount) bucket, auto-create one Loan UNLESS a similar
    // Loan already exists.
    for (const [groupKey, sugs] of byKey.entries()) {
      await this.autoCreateFromBucket(groupKey, sugs, [...byKey.keys()]);
    }
  }

  /**
   * Suggestion de crédit candidate à l'auto-création : flux Claude classique,
   * type loan, créancier de la liste partagée des établissements de crédit.
   */
  private static isCreditSuggestion(s: PendingSuggestion): s is SuggWithCreditor {
    // Round 4 fix I-1 : verrou "suggestions only" — les suggestions de la
    // détection LLM (credit-detection module) ne sont JAMAIS auto-créées
    // ni snoozées par ce flux, quel que soit le creditor ou le nombre
    // d'occurrences. Elles attendent le clic explicite de l'user
    // (`/loan-suggestions/:id/accept` ou `/accept-installment`).
    if (s.source === 'llm_detection') return false;
    if (s.suggestedType !== 'loan' || !s.creditor) return false;
    const creditorKey = s.creditor.toLowerCase().trim();
    if (!isCreditInstitution(creditorKey)) return false;
    // L44 : une grande banque n'est un crédit qu'avec un mot de crédit hors
    // de son nom (« BNP PARIBAS CARDIF ASSURANCE EMPRUNTEUR » n'en est pas).
    return !MORTGAGE_BANKS.has(canonicalInstitution(creditorKey) ?? '') || hasCreditWord(`${s.label} ${s.matchPattern}`);
  }

  /**
   * Group loan-type suggestions by (creditor + monthlyAmount rounded).
   * A single creditor can have multiple credits (e.g., Carrefour Banque a une
   * réserve + une carte Pass), each with a distinct monthly payment.
   * Grouping by montant arrondi évite de fusionner ces sous-crédits.
   * Les paiements échelonnés (4X/3X/FacilyPay/PayLater) sont reportés.
   */
  private async bucketLoanSuggestions(suggestions: PendingSuggestion[]): Promise<Map<string, SuggWithCreditor[]>> {
    const byKey = new Map<string, SuggWithCreditor[]>();
    for (const s of suggestions) {
      if (!AutoSyncService.isCreditSuggestion(s)) continue;
      if (AutoSyncService.PAY_IN_N_PATTERN.test(s.label) || AutoSyncService.PAY_IN_N_PATTERN.test(s.matchPattern)) {
        this.logger.log(`Skipping pay-in-N pattern: "${s.label}" (creditor=${s.creditor}) — pas un vrai crédit`);
        // Snooze pour ne pas re-proposer en boucle, mais laisser l'user trier
        await this.snoozeQuietly([s]);
        continue;
      }
      // Round to nearest euro for the bucket key (accommodates 99.37 vs 99.50 etc.)
      const groupKey = `${s.creditor.toLowerCase().trim()}|${Math.round(s.monthlyAmount).toString()}`;
      byKey.set(groupKey, [...(byKey.get(groupKey) ?? []), s]);
    }
    return byKey;
  }

  private async snoozeQuietly(sugs: PendingSuggestion[]): Promise<void> {
    for (const s of sugs) {
      try { await this.suggestions.snooze(s.id, 'auto'); } catch { /* noop */ }
    }
  }

  /**
   * Un bucket (créancier, montant) : déjà couvert par un crédit existant
   * (matcher unifié `findExistingLoan`, signaux creditor+monthlyAmount) ou
   * sous le seuil d'occurrences → report ; sinon création d'un Loan.
   */
  private async autoCreateFromBucket(groupKey: string, sugs: SuggWithCreditor[], allKeys: string[]): Promise<void> {
    const [creditorKey, amountStr] = groupKey.split('|');
    const bucketAmount = Number(amountStr);
    const creditor = sugs[0].creditor;
    const existingMatch = await this.loans.findExistingLoan({ creditor, monthlyAmount: bucketAmount });
    if (existingMatch) {
      this.logger.log(
        `Skipping auto-create for ${creditorKey} @${bucketAmount}€ : matched ${existingMatch.loan.id} (${existingMatch.confidence}, ${existingMatch.reason})`,
      );
      await this.snoozeQuietly(sugs);
      return;
    }
    // Seuil min d'occurrences : un pay-in-4 a 4 occurrences max. On somme les
    // `occurrencesSeen` du bucket (les suggestions du même creditor+amount
    // fusionnées sur plusieurs statements parses).
    const totalOccurrences = sugs.reduce((s, sg) => s + sg.occurrencesSeen, 0);
    if (totalOccurrences < AutoSyncService.MIN_OCCURRENCES_AUTO_CREATE) {
      this.logger.log(
        `Skipping auto-create for ${creditorKey} @${bucketAmount}€ : ${totalOccurrences} occurrences (< ${AutoSyncService.MIN_OCCURRENCES_AUTO_CREATE}). Snooze pour tri manuel.`,
      );
      await this.snoozeQuietly(sugs);
      return;
    }
    const avgMonthly = Math.round((sugs.reduce((sum, s) => sum + s.monthlyAmount, 0) / sugs.length) * 100) / 100;
    // Name disambiguation: if more than one bucket exists for this creditor,
    // suffix with the amount so the user sees them as distinct.
    const sameCreditorBuckets = allKeys.filter((k) => k.startsWith(creditorKey + '|'));
    const name = sameCreditorBuckets.length > 1 ? `${creditor} (${formatDecimalFr(avgMonthly)} €/mois)` : creditor;
    // L44 : grande banque → nom ET mot de crédit (sinon le motif capte
    // assurance, cotisation carte, virements…) ; autres inchangés.
    const matchPattern =
      mortgageBankMatchPattern(canonicalInstitution(creditor) ?? '') ?? escapeRegex(creditor).split(/\s+/).join('.*');
    await this.loans.create({
      name,
      type: 'classic',
      category: 'consumer',
      monthlyPayment: avgMonthly,
      matchPattern,
      isActive: true,
      creditor,
    });
    this.logger.log(`Auto-created Loan ${name} (avg ${avgMonthly}€/mois)`);
    for (const s of sugs) {
      try {
        await this.suggestions.snooze(s.id, 'auto');
      } catch (err: unknown) {
        this.logger.warn(`Failed to snooze suggestion ${s.id}: ${(err as Error)?.message ?? err}`);
      }
    }
  }

  private async autoDeactivateStaleLoans(): Promise<void> {
    const loans = await this.loans.getAll();
    const allStatements = await this.storage.getAllStatements();
    // Build sorted list of statement months (YYYY-MM)
    const sortedMonths = allStatements
      .map((s) => `${s.year}-${String(s.month).padStart(2, '0')}`)
      .sort();
    if (sortedMonths.length < 2) return; // not enough history yet
    // A loan is considered stale if NOT seen in the 2 most recent statement
    // months (we tolerate one month gap since a monthly debit can occasionally
    // skip — e.g., creditor changes payment date).
    const recentMonths = new Set(sortedMonths.slice(-2));

    // Skip loans created in the last 60 seconds — they were just auto-created
    // and haven't had a chance to accumulate occurrences yet (sync runs the
    // create+detect+deactivate trio in one pass).
    const freshThresholdMs = Date.now() - 60_000;

    for (const loan of loans) {
      if (!loan.isActive) continue;
      if (new Date(loan.createdAt).getTime() > freshThresholdMs) continue;
      const seenInRecent = loan.occurrencesDetected.some((o) => {
        const m = monthKey(o.date);
        return recentMonths.has(m);
      });
      if (!seenInRecent) {
        // Garde-fou : un revolving avec un encours > 0 n'est pas terminé, quoi
        // qu'en disent les occurrences (le plus souvent c'est le MATCHER qui n'a
        // pas trouvé les prélèvements, pas le crédit qui est soldé). Le fermer
        // silencieusement fait disparaître son encours du dashboard — vécu
        // 2026-08-12 : 26 800 € d'encours revolving évaporés en un import.
        if (loan.type === 'revolving' && (loan.usedAmount ?? 0) > 0) {
          this.logger.warn(
            `Loan ${loan.name} absent des 2 derniers relevés mais encours ${loan.usedAmount}€ > 0 — conservé actif (matcher à vérifier)`,
          );
          continue;
        }
        const { id: _id, occurrencesDetected: _occ, createdAt: _ca, updatedAt: _ua, ...loanInput } = loan;
        void _id; void _occ; void _ca; void _ua;
        await this.loans.update(loan.id, {
          ...loanInput,
          isActive: false,
        });
        this.logger.log(`Auto-deactivated loan ${loan.name} (no occurrence in last 3 months)`);
      }
    }
  }
}
