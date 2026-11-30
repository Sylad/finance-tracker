import { Injectable, Logger, HttpException, HttpStatus } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';
import { parseExternal } from '../../common/zod-validation.pipe';
import { isAuthError, isQuotaError, isRateLimitError } from '../../common/claude-errors';
import { runWithMaxTokensRetry } from './max-tokens-retry.helper';
import { Phase1OutputSchema, Phase2OutputSchema, Phase1Output, Phase2Output } from './anthropic.schemas';
import { CLAUDE_MODEL } from './claude-model';
import { AUTO_TOOL_CHOICE, EXTRACTION_OUTPUT_CONFIG, onlyToolInstruction, requireToolUse, runWithToolRetry } from './forced-tool.helper';

export class AnthropicParseError extends Error {
  constructor(message: string, public readonly cause?: unknown) {
    super(message);
    this.name = 'AnthropicParseError';
  }
}

export interface ClaudeAnalysisResult {
  bankName: string;
  accountHolder: string;
  statementMonth: number;
  statementYear: number;
  currency: string;
  openingBalance: number;
  closingBalance: number;
  transactions: ClaudeTransaction[];
  recurringCredits: ClaudeRecurringCredit[];
  analysisNarrative: string;
  claudeHealthComment: string;
  suggestedRecurringExpenses?: {
    label: string;
    monthlyAmount: number;
    occurrencesSeen: number;
    firstSeenDate: string;
    suggestedType: 'loan' | 'subscription' | 'utility';
    matchPattern: string;
    creditor?: string;
  }[];
  externalAccountBalances?: {
    accountNumber: string;
    accountType: string;
    balance: number;
    label?: string;
    asOfDate?: string;
  }[];
}

export interface ClaudeTransaction {
  date: string;
  description: string;
  normalizedDescription: string;
  amount: number;
  category: string;
  subcategory: string;
  isRecurring: boolean;
  recurringCreditEndDate: string | null;
  confidence: number;
  targetAccountNumber?: string | null;
}

export interface ClaudeRecurringCredit {
  description: string;
  normalizedDescription: string;
  monthlyAmount: number;
  frequency: string;
  firstSeenDate: string;
  lastSeenDate: string;
  contractEndDate: string | null;
  endDateConfidence: string;
  category: string;
}

/**
 * Consigne du titulaire (L198) : sous l'API 2026-10-21, le modèle prenait le
 * premier nom de la page 1 (adresse d'un tiers) pour le titulaire. Le nom lu
 * est ensuite contrôlé par `resolveAccountHolder` (account-holder.helper.ts).
 */
export const ACCOUNT_HOLDER_DESCRIPTION =
  "Titulaire du compte relevé : la personne au nom de laquelle CE compte est ouvert, " +
  "lue dans la rubrique 'Titulaire', l'intitulé du compte ou le bloc destinataire du courrier, " +
  "à côté du numéro de compte du relevé. Nom et prénom seulement, sans civilité ni adresse. " +
  "Ce n'est PAS le premier nom de la page : jamais l'adresse ou le nom d'un tiers, de la banque, " +
  "de l'agence ou du centre financier, ni le bénéficiaire ou l'émetteur d'une opération. " +
  "Si le titulaire n'est pas lisible avec certitude, renvoie une chaîne vide.";

// Phase 1 tool: compact transaction extraction
const EXTRACT_TRANSACTIONS_TOOL: Anthropic.Tool = {
  name: 'extract_transactions',
  strict: true,
  description: 'Extract all transactions and account info from the bank statement',
  input_schema: {
    type: 'object' as const,
    properties: {
      documentType: {
        type: 'string',
        enum: ['bank_statement', 'credit_statement', 'amortization_plan', 'invoice', 'other'],
        description:
          "Type du document. 'bank_statement' = relevé de COMPTE BANCAIRE (compte courant avec débits et crédits variés). " +
          "'credit_statement' = relevé d'un CRÉDIT ou d'une réserve d'argent (Sofinco, Cofidis, FLOA, Carrefour Banque, CA Consumer Finance, Cetelem…). " +
          "'amortization_plan' = tableau/plan d'amortissement d'un prêt. 'invoice' = facture. 'other' = tout le reste.",
      },
      bankName: { type: 'string' },
      accountHolder: {
        type: 'string',
        description: ACCOUNT_HOLDER_DESCRIPTION,
      },
      currency: { type: 'string', description: 'ISO 4217 e.g. EUR' },
      openingBalance: { type: 'number' },
      closingBalance: { type: 'number' },
      transactions: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            date: { type: 'string', description: 'YYYY-MM-DD' },
            label: { type: 'string', description: 'Cleaned readable label, max 60 chars' },
            amount: { type: 'number', description: 'Positive=credit, negative=debit' },
            category: {
              type: 'string',
              enum: ['income', 'housing', 'transport', 'food', 'health', 'entertainment', 'subscriptions', 'savings', 'transfers', 'taxes', 'other'],
            },
            isRecurring: { type: 'boolean' },
            targetAccountNumber: { type: 'string', description: "Pour les virements (libellé contenant 'VIREMENT POUR' ou similaire) : le numéro de compte destinataire complet si présent dans la description de l'opération. Sinon vide ou absent." },
          },
          required: ['date', 'label', 'amount', 'category', 'isRecurring'],
          additionalProperties: false,
        },
      },
      externalAccountBalances: {
        type: 'array',
        description: "Soldes des autres comptes du même client affichés dans le PDF (section type 'Vos autres comptes' chez La Banque Postale). Chaque entrée contient le numéro de compte complet, le type (livret-a, pel, cel, ldds, pea, other), le solde et éventuellement le libellé et la date du solde. Renvoie un array vide si la section n'est pas présente.",
        items: {
          type: 'object',
          properties: {
            accountNumber: { type: 'string', description: 'Numéro de compte complet tel qu\'affiché dans le PDF' },
            accountType: { type: 'string', enum: ['livret-a', 'pel', 'cel', 'ldds', 'pea', 'other'] },
            balance: { type: 'number', description: 'Solde en euros (positif)' },
            label: { type: 'string', description: 'Libellé du compte si différent du type (ex: "Livret A NOM-DU-TITULAIRE")' },
            asOfDate: { type: 'string', description: 'Date du solde au format YYYY-MM-DD si précisée' },
          },
          required: ['accountNumber', 'accountType', 'balance'],
          additionalProperties: false,
        },
      },
    },
    required: ['documentType', 'bankName', 'accountHolder', 'currency', 'openingBalance', 'closingBalance', 'transactions', 'externalAccountBalances'],
    additionalProperties: false,
  },
};

// Phase 2 tool: financial analysis
const ANALYZE_TOOL: Anthropic.Tool = {
  name: 'analyze_finances',
  strict: true,
  description: 'Analyse la santé financière à partir des données de transactions et propose des suggestions de charges récurrentes en français.',
  input_schema: {
    type: 'object' as const,
    properties: {
      recurringCredits: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            description: { type: 'string' },
            normalizedDescription: { type: 'string' },
            monthlyAmount: { type: 'number' },
            frequency: { type: 'string', enum: ['monthly', 'bimonthly', 'quarterly', 'irregular'] },
            firstSeenDate: { type: 'string' },
            lastSeenDate: { type: 'string' },
            contractEndDate: { type: ['string', 'null'] },
            endDateConfidence: { type: 'string', enum: ['high', 'medium', 'low', 'none'] },
            category: { type: 'string', enum: ['salary', 'rental', 'pension', 'subsidy', 'investment', 'other'] },
          },
          required: ['description', 'normalizedDescription', 'monthlyAmount', 'frequency', 'firstSeenDate', 'lastSeenDate', 'contractEndDate', 'endDateConfidence', 'category'],
          additionalProperties: false,
        },
      },
      analysisNarrative: { type: 'string', description: 'Résumé en français de 2-3 phrases (jamais en anglais). Un crédit « salaire » d\'un montant anormal pour un salarié (plusieurs dizaines de k€, libellé solde de tout compte, indemnité) est un versement exceptionnel : le dire explicitement, ne jamais le présenter comme un revenu mensuel confortable' },
      claudeHealthComment: { type: 'string', description: 'Forces et points d\'attention en français (jamais en anglais)' },
      suggestedRecurringExpenses: {
        type: 'array',
        description: "Charges récurrentes détectées (≥ 2 occurrences même libellé) qui pourraient être des crédits, abonnements ou factures (libellés en français).",
        items: {
          type: 'object',
          properties: {
            label: { type: 'string' },
            monthlyAmount: { type: 'number' },
            occurrencesSeen: { type: 'number' },
            firstSeenDate: { type: 'string', description: 'YYYY-MM-DD' },
            suggestedType: { type: 'string', enum: ['loan', 'subscription', 'utility'] },
            matchPattern: { type: 'string', description: 'Regex insensible à la casse pour matcher la transaction' },
            creditor: { type: 'string', description: "Nom court et normalisé de l'organisme prêteur quand suggestedType=loan, en majuscules : 'COFIDIS', 'SOFINCO', 'CETELEM', 'FLOA', 'CARREFOUR BANQUE', 'CA CONSUMER FINANCE', 'BPCE', 'KLARNA', 'ALMA', 'BANQUE POSTALE CONSUMER FINANCE', 'YOUNITED', 'FRANFINANCE', 'ONEY', 'MONABANQ'… Vide si le type n'est pas 'loan' ou si l'organisme n'est pas identifiable." },
          },
          required: ['label', 'monthlyAmount', 'occurrencesSeen', 'firstSeenDate', 'suggestedType', 'matchPattern', 'creditor'],
          additionalProperties: false,
        },
      },
    },
    required: ['recurringCredits', 'analysisNarrative', 'claudeHealthComment', 'suggestedRecurringExpenses'],
    additionalProperties: false,
  },
};

@Injectable()
export class AnthropicService {
  private readonly client: Anthropic;
  private readonly logger = new Logger(AnthropicService.name);

  constructor(
    private config: ConfigService,
  ) {
    this.client = new Anthropic({
      apiKey: this.config.get<string>('anthropicApiKey'),
    });
  }

  async analyzeBankStatement(pdfBuffer: Buffer): Promise<ClaudeAnalysisResult> {
    const base64Pdf = pdfBuffer.toString('base64');
    this.logger.log(`Sending PDF to Anthropic (${Math.round(pdfBuffer.length / 1024)} KB)`);

    try {
    // Phase 1: extract transactions from PDF
    // Phase 1 — extraction avec budget output adapté.
    // On part à 32k (4 × ancien défaut) ; si le relevé est volumineux et qu'on hit
    // max_tokens, on retente une fois avec 64k (budget de relance retenu ; Sonnet 5.5 accepte jusqu'à 128k).
    const phase1 = await runWithMaxTokensRetry(
      (maxTokens) =>
        runWithToolRetry(() => this.runPhase1(base64Pdf, maxTokens), 'extract_transactions', () => {
          this.logger.warn('Phase 1: aucun tool_use extract_transactions, un nouvel essai');
        }),
      32768,
      () => {
        this.logger.warn('Phase 1: max_tokens hit @ 32k, retrying @ 64k');
      },
    );

    this.logger.log(`Phase 1: stop_reason=${phase1.stop_reason}`);
    if (phase1.stop_reason === 'max_tokens') {
      throw new AnthropicParseError(
        "Trop de transactions pour une seule analyse, même avec le budget maximum (64k tokens). " +
        "Si possible, scinde le PDF en deux périodes (1-15 et 16-fin du mois) et importe-les séparément.",
      );
    }

    const p1Block = requireToolUse(
      phase1,
      'extract_transactions',
      (e) => new AnthropicParseError(`Phase 1: ${e.message}`, e),
    );
    let p1: Phase1Output;
    try {
      p1 = parseExternal(Phase1OutputSchema, p1Block.input, 'Claude phase 1');
    } catch (err) {
      throw new AnthropicParseError((err as Error).message, err);
    }
    // Garde-fou type de document : cette route n'accepte QUE des relevés de
    // compte bancaire. Vécu 2026-08-13 : un relevé de crédit Sofinco importé
    // ici a REMPLACÉ le relevé bancaire de juillet (même période détectée).
    if (p1.documentType && p1.documentType !== 'bank_statement') {
      const labels: Record<string, string> = {
        credit_statement: "un relevé de crédit — importe-le depuis la page Crédits (bouton « Importer des relevés de crédit »)",
        amortization_plan: "un plan d'amortissement — importe-le depuis la page Crédits (bouton « Importer un plan d'amortissement »)",
        invoice: 'une facture, pas un relevé bancaire',
        other: 'pas un relevé de compte bancaire',
      };
      throw new HttpException(
        {
          code: 'WRONG_DOCUMENT_TYPE',
          message: `Ce PDF (${p1.bankName}) n'est pas un relevé bancaire : c'est ${labels[p1.documentType] ?? labels.other}.`,
        },
        HttpStatus.BAD_REQUEST,
      );
    }

    const transactions = p1.transactions;
    this.logger.log(`Phase 1: extracted ${transactions.length} transactions`);

    // Derive period from transaction dates (mode of YYYY-MM, earliest wins ties).
    // We deliberately don't trust the AI for statementMonth/Year — bank PDFs are often
    // named/dated by issue date (J+9 of next month for LBP), and the AI was conflating
    // issue month with period month, causing two distinct PDFs to collide on the same id.
    const period = this.derivePeriodFromTransactions(transactions);
    if (!period) {
      throw new AnthropicParseError('Cannot determine statement period: no valid transaction dates extracted');
    }

    // Phase 2: analyze finances based on the extracted transaction summary
    const txSummary = transactions
      .map((t) => `${t.date} | ${t.category} | ${t.amount > 0 ? '+' : ''}${t.amount} | ${t.label}`)
      .join('\n');

    const phase2 = await runWithToolRetry(() => this.client.messages.create({
      model: CLAUDE_MODEL,
      // 16000 : la réflexion adaptative compte dans max_tokens (effort low ci-dessous).
      max_tokens: 16000,
      output_config: EXTRACTION_OUTPUT_CONFIG,
      system: "Tu es un analyste financier. Analyse les transactions fournies et appelle l'outil analyze_finances. IMPORTANT : tous les champs textuels que tu produis (analysisNarrative, claudeHealthComment, libellés des suggestions) doivent être rédigés en français. N'utilise jamais l'anglais.\n\nDÉFINITIONS STRICTES de suggestedType — ne te trompe PAS :\n\n• `loan` = remboursement d'un crédit / d'un emprunt à un organisme PRÊTEUR (mensualité fixe d'un crédit conso, immo, auto, revolving). Exemples valides : 'PRELEVT COFIDIS', 'CETELEM ECHEANCE', 'CA CONSUMER FINANCE', 'CARREFOUR BANQUE', 'FLOA', 'SOFINCO', 'BPCE FINANCEMENT', 'BANQUE POSTALE CONSUMER FINANCE', 'KLARNA', 'ALMA', 'YOUNITED', 'FRANFINANCE', 'ONEY', 'MONABANQ'.\nNE PAS classer en `loan` : EDF, Orange, Free, Bouygues, SFR, Canal+, Netflix, Spotify, Amazon Prime, Nespresso, Navigo, Ratp, abonnements télésurveillance, assurances (BPCE Assurances IARD, Predica, MAIF, Maaf, Macif…), impôts, taxe foncière, charges de copropriété. Ce sont des `subscription` ou `utility`.\n\n• `subscription` = abonnement à un service ponctuel (streaming, télécoms, presse, transport, télésurveillance, assurance, café/livraison régulière).\n\n• `utility` = facture variable d'un service essentiel (électricité, gaz, eau, internet/fibre).\n\nPour chaque suggestion de type 'loan', tu DOIS identifier l'organisme prêteur (creditor) en MAJUSCULES, parmi : COFIDIS, SOFINCO, CETELEM, FLOA, CARREFOUR BANQUE, CA CONSUMER FINANCE, BPCE FINANCEMENT, KLARNA, ALMA, BANQUE POSTALE CONSUMER FINANCE, YOUNITED, FRANFINANCE, ONEY, MONABANQ. Si tu vois 'BPCE ASSURANCES' ou 'BPCE IARD' c'est une assurance, PAS un crédit (creditor vide, type=subscription)." + "\n\n" + onlyToolInstruction('analyze_finances'),
      tools: [ANALYZE_TOOL],
      tool_choice: AUTO_TOOL_CHOICE,
      messages: [{
        role: 'user',
        content: `Banque : ${p1.bankName}\nPériode : ${period.month}/${period.year}\nDevise : ${p1.currency}\nSolde initial : ${p1.openingBalance}\nSolde final : ${p1.closingBalance}\n\nTransactions :\n${txSummary}\n\nIdentifie les crédits récurrents et rédige un bilan de santé financière en français (le score lui-même est calculé côté backend de manière déterministe).`,
      }],
    }), 'analyze_finances', () => {
      this.logger.warn('Phase 2: aucun tool_use analyze_finances, un nouvel essai');
    });

    this.logger.log(`Phase 2: stop_reason=${phase2.stop_reason}`);
    if (phase2.stop_reason === 'max_tokens') {
      // Sans ce check, une troncature pouvait passer le parse Zod (champs
      // optionnels perdus en silence) ou produire une erreur trompeuse.
      throw new AnthropicParseError(
        'Phase 2 tronquée (max_tokens) — analyse incomplète, ré-essaie ou scinde le relevé.',
      );
    }

    const p2Block = requireToolUse(
      phase2,
      'analyze_finances',
      (e) => new AnthropicParseError(`Phase 2: ${e.message}`, e),
    );
    let p2: Phase2Output;
    try {
      p2 = parseExternal(Phase2OutputSchema, p2Block.input, 'Claude phase 2');
    } catch (err) {
      throw new AnthropicParseError((err as Error).message, err);
    }

    // Merge results
    return this.mergeResults(p1, p2, transactions, period);
    } catch (err) {
      if (isAuthError(err)) {
        throw new HttpException(
          {
            code: 'CLAUDE_AUTH_ERROR',
            message: 'Clé API Claude invalide/révoquée — vérifie ANTHROPIC_API_KEY',
          },
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }
      if (isRateLimitError(err)) {
        throw new HttpException(
          { code: 'CLAUDE_RATE_LIMITED', message: 'API Claude saturée (429) — attends ~1 minute puis relance ce fichier.' },
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }
      if (isQuotaError(err)) {
        throw new HttpException(
          { code: 'CLAUDE_QUOTA_EXCEEDED', message: 'Solde Claude épuisé — recharge le crédit API pour continuer les analyses.' },
          HttpStatus.PAYMENT_REQUIRED,
        );
      }
      throw err;
    }
  }

  private mergeResults(
    p1: Phase1Output,
    p2: Phase2Output,
    rawTransactions: Phase1Output['transactions'],
    period: { year: number; month: number },
  ): ClaudeAnalysisResult {
    const transactions: ClaudeTransaction[] = rawTransactions.map((t) => ({
      date: t.date,
      description: t.label,
      normalizedDescription: t.label,
      amount: t.amount,
      category: t.category,
      subcategory: '',
      isRecurring: t.isRecurring ?? false,
      recurringCreditEndDate: null,
      confidence: 0.85,
      targetAccountNumber: t.targetAccountNumber ?? null,
    }));

    return {
      bankName: p1.bankName,
      accountHolder: p1.accountHolder,
      statementMonth: period.month,
      statementYear: period.year,
      currency: p1.currency,
      openingBalance: p1.openingBalance,
      closingBalance: p1.closingBalance,
      transactions,
      recurringCredits: p2.recurringCredits.map((c) => ({
        ...c,
        contractEndDate: c.contractEndDate ?? null,
      })),
      analysisNarrative: p2.analysisNarrative,
      claudeHealthComment: p2.claudeHealthComment,
      suggestedRecurringExpenses: p2.suggestedRecurringExpenses ?? [],
      externalAccountBalances: p1.externalAccountBalances ?? [],
    };
  }

  private derivePeriodFromTransactions(
    txs: Array<{ date: string }>,
  ): { year: number; month: number } | null {
    // We classify by the month with the LARGEST temporal coverage
    // (number of distinct dates), not the largest tx count.
    //
    // Why: French bank statements (LBP, etc.) cover ~30 consecutive
    // days that straddle two calendar months — typically 10/MM →
    // 09/(MM+1). The previous month-of-record (~21 days) usually has
    // many more business days than the current month spillover (~9
    // days), but the spillover can have a high tx density (salary
    // arriving on day 1, recurring debits clustered) and would win
    // a raw count vote — leading to mis-classification.
    //
    // Counting unique days fixes this: 21 distinct days > 9 distinct
    // days no matter how many transactions happen on any single day.
    const daysByMonth = new Map<string, Set<string>>();
    for (const t of txs) {
      const m = t.date.match(/^(\d{4})-(0[1-9]|1[0-2])-(\d{2})/);
      if (!m) continue;
      const monthKey = `${m[1]}-${m[2]}`;
      const dayKey = m[3];
      if (!daysByMonth.has(monthKey)) daysByMonth.set(monthKey, new Set());
      daysByMonth.get(monthKey)!.add(dayKey);
    }
    if (!daysByMonth.size) return null;
    const [topKey] = [...daysByMonth.entries()].sort((a, b) => {
      if (b[1].size !== a[1].size) return b[1].size - a[1].size;
      return a[0].localeCompare(b[0]); // earlier YYYY-MM wins ties
    })[0];
    const [year, month] = topKey.split('-').map(Number);
    return { year, month };
  }

  private async runPhase1(base64Pdf: string, maxTokens: number) {
    // Use streaming API: required by the SDK when max_tokens is high enough
    // that the non-streaming timeout (10 min default) might be exceeded.
    // finalMessage() returns the same shape as messages.create() once done.
    const stream = this.client.messages.stream({
      model: CLAUDE_MODEL,
      max_tokens: maxTokens,
      output_config: EXTRACTION_OUTPUT_CONFIG,
      system: "Tu es un spécialiste de l'extraction de données bancaires françaises. AVANT TOUT, identifie documentType : si le PDF n'est PAS un relevé de compte bancaire (ex : relevé de crédit Sofinco/Cofidis/FLOA/Carrefour/CA Consumer Finance, plan d'amortissement, facture), renseigne documentType en conséquence et laisse transactions vide — n'invente pas de relevé bancaire. Sinon (documentType='bank_statement') : extrais toutes les transactions du PDF de relevé bancaire en appelant l'outil extract_transactions. Sois exhaustif — inclus chaque transaction. Utilise des libellés courts (60 caractères max).\n\nFORMAT DES DATES — règle critique :\nLes dates dans les relevés bancaires français sont au format JOUR/MOIS/ANNÉE (DD/MM/YYYY ou DD/MM/YY). Tu dois ABSOLUMENT respecter cet ordre. NE JAMAIS interpréter à l'américaine (MM/DD).\n  - 10/02/2026 = 10 février 2026 → 2026-02-10 (PAS 2026-10-02 ni 2026-03-10)\n  - 09/03/26 = 9 mars 2026 → 2026-03-09\n  - 01/12/2025 = 1er décembre 2025 → 2025-12-01\nSi tu vois deux colonnes 'Date opération' et 'Date valeur', utilise toujours la 'Date opération' (la première).\nSi tu vois une date écrite en lettres ('15 janvier 2026'), convertis-la pareil (2026-01-15).\nEn cas de doute, vérifie que la date que tu produis est cohérente avec la période globale du relevé (un relevé édité le 9 mars couvre principalement février).\n\nTITULAIRE DU COMPTE (accountHolder) : c'est la personne à qui appartient le compte relevé (rubrique 'Titulaire', intitulé du compte, destinataire du courrier), pas le premier nom qui apparaît sur la page 1. Ignore les adresses et noms de tiers, de la banque, de l'agence, du centre financier et des contreparties des opérations. En cas de doute, laisse accountHolder vide.\n\nSi le PDF contient une section 'Vos autres comptes' (ou équivalent listant les soldes d'autres comptes du client : Livret A, PEL, etc.), remplis externalAccountBalances.\n\nPour chaque virement (libellé débutant par 'VIREMENT POUR' ou similaire), si le libellé mentionne un numéro de compte destinataire, capture-le dans targetAccountNumber." + "\n\n" + onlyToolInstruction('extract_transactions'),
      tools: [EXTRACT_TRANSACTIONS_TOOL],
      tool_choice: AUTO_TOOL_CHOICE,
      messages: [{
        role: 'user',
        content: [
          { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: base64Pdf } },
          { type: 'text', text: "Extrais toutes les transactions de ce relevé bancaire. Inclus chaque débit et crédit. Utilise des libellés courts et nettoyés. Renseigne externalAccountBalances si une section 'Vos autres comptes' figure dans le PDF, et targetAccountNumber pour chaque virement contenant un n° de compte destinataire." },
        ],
      }],
    });
    return stream.finalMessage();
  }
}
