import type { Loan, LoanOccurrence } from '../../models/loan.model';
import type { DuplicateGroup } from './loans.service';
import { monthKey } from '../../common/month-key';
import { formatDecimalFr } from '../../common/money';
import { refsMatch, unionRefs } from './loans-identity.helper';

/**
 * Détection et fusion des doublons de crédits (L207, sorties de
 * `LoansService.detectDuplicates` / `mergeDuplicates` sans changement de
 * comportement). Fonctions pures : la lecture et la persistance restent au
 * service.
 */

/** Priorité de source pour la dédup mensuelle — injectée par le service (pas d'import circulaire de valeur). */
export type SourcePriority = (s: LoanOccurrence['source']) => number;

const occKey = (o: LoanOccurrence): string => `${o.statementId}::${o.transactionId ?? '_'}`;
const debitMonths = (l: Loan): Set<string> =>
  new Set(l.occurrencesDetected.filter((o) => o.amount < 0).map((o) => monthKey(o.date)));

/**
 * Heuristique : 2 loans sont probablement le même crédit si :
 * - même créancier+type (déjà filtré côté caller)
 * - leurs identifiants ne se contredisent PAS franchement
 * - ET au moins UN des signaux suivants :
 *   (a) mensualité dans une fenêtre de ±5%
 *   (b) **invariant 1 débit/mois max** : ils partagent ≥1 mois
 *       d'occurrence calendaire de DÉBIT (les tirages peuvent légitimement
 *       tomber le même mois sur 2 réserves distinctes du même créancier).
 */
function areLikelyDuplicates(a: Loan, b: Loan): boolean {
  if (a.id === b.id) return false;
  const refA = a.contractRef?.trim();
  const refB = b.contractRef?.trim();
  if (refA && refB && refA.length >= 4 && refB.length >= 4 && !refsMatch(refA, refB)) return false;
  const pa = a.monthlyPayment;
  const pb = b.monthlyPayment;
  const monthlyClose = pa > 0 && pb > 0 && Math.abs(pa - pb) <= Math.max(pa, pb) * 0.05;
  const monthsB = debitMonths(b);
  const sharesMonth = [...debitMonths(a)].some((m) => monthsB.has(m));
  return monthlyClose || sharesMonth;
}

/** Mois d'occurrence (débits et tirages) présents chez au moins deux loans du groupe, triés. */
function sharedOccurrenceMonths(cluster: Loan[]): string[] {
  const monthsByLoan = cluster.map((l) => new Set(l.occurrencesDetected.map((o) => monthKey(o.date))));
  const shared = new Set<string>();
  monthsByLoan.forEach((months, i) => {
    for (const m of months) {
      if (monthsByLoan.slice(i + 1).some((other) => other.has(m))) shared.add(m);
    }
  });
  return [...shared].sort();
}

function duplicateReasons(cluster: Loan[]): string[] {
  const reasons: string[] = [];
  const creditor = cluster[0].creditor;
  if (creditor) reasons.push(`Même créancier : ${creditor}`);
  const payments = cluster.map((l) => l.monthlyPayment);
  const minP = Math.min(...payments);
  const maxP = Math.max(...payments);
  if (Math.abs(maxP - minP) < 0.01) {
    reasons.push(`Mensualité identique : ${formatDecimalFr(minP)} €`);
  } else {
    reasons.push(`Mensualités proches : ${payments.map((p) => formatDecimalFr(p) + ' €').join(' / ')}`);
  }
  const withContract = cluster.filter((l) => l.contractRef);
  const withRum = cluster.filter((l) => l.rumRefs && l.rumRefs.length > 0);
  if (withContract.length > 0 && withRum.length > 0 && withContract[0].id !== withRum[0].id) {
    reasons.push("Identifiants partagés : l'un porte un n° de contrat, l'autre un RUM SEPA — pattern typique de doublon RUM.");
  }
  const sharedMonths = sharedOccurrenceMonths(cluster);
  if (sharedMonths.length > 0) {
    reasons.push(
      `Invariant violé "1 débit/mois max" : occurrences dans le(s) même(s) mois (${sharedMonths.join(', ')}) — forcément le même crédit.`,
    );
  }
  return reasons;
}

/** Sous-groupes de doublons d'une liste de même créancier+type : chaque loan rejoint au plus un groupe. */
function duplicateClusters(list: Loan[]): Loan[][] {
  const clusters: Loan[][] = [];
  const visited = new Set<string>();
  list.forEach((head, i) => {
    if (visited.has(head.id)) return;
    const cluster: Loan[] = [head];
    for (const other of list.slice(i + 1)) {
      if (visited.has(other.id) || !areLikelyDuplicates(head, other)) continue;
      cluster.push(other);
      visited.add(other.id);
    }
    if (cluster.length >= 2) {
      visited.add(head.id);
      clusters.push(cluster);
    }
  });
  return clusters;
}

function toDuplicateGroup(cluster: Loan[]): DuplicateGroup {
  return {
    creditor: cluster[0].creditor!,
    type: cluster[0].type,
    loans: cluster.map((l) => ({
      id: l.id,
      name: l.name,
      monthlyPayment: l.monthlyPayment,
      contractRef: l.contractRef,
      rumRefs: l.rumRefs,
      maxAmount: l.maxAmount,
      usedAmount: l.usedAmount,
      startDate: l.startDate,
      endDate: l.endDate,
      occurrencesCount: l.occurrencesDetected.length,
      isActive: l.isActive,
      createdAt: l.createdAt,
    })),
    reasons: duplicateReasons(cluster),
  };
}

/** Groupes de doublons probables : groupage par créancier (normalisé, non vide) + type. */
export function findDuplicateGroups(all: Loan[]): DuplicateGroup[] {
  const groups = new Map<string, Loan[]>();
  for (const loan of all) {
    const creditor = (loan.creditor || '').trim().toLowerCase();
    if (!creditor) continue; // sans créancier on ne dédupe pas
    const key = `${creditor}::${loan.type}`;
    groups.set(key, [...(groups.get(key) ?? []), loan]);
  }
  return [...groups.values()].filter((list) => list.length >= 2).flatMap(duplicateClusters).map(toDuplicateGroup);
}

/** contractRef du premier dup qui en a un si le canonical n'en a pas ; union normalisée des rumRefs. */
function adoptIdentifiers(canonical: Loan, dups: Loan[]): void {
  if (!canonical.contractRef) {
    const dupWithRef = dups.find((d) => d.contractRef);
    if (dupWithRef?.contractRef) canonical.contractRef = dupWithRef.contractRef;
  }
  // Set : une même référence courte (< 4 caractères, que refsMatch ne compare pas) n'est gardée qu'une fois.
  const rums = [...new Set(unionRefs(canonical.rumRefs ?? [], dups.flatMap((d) => d.rumRefs ?? [])))];
  canonical.rumRefs = rums.length > 0 ? rums : undefined;
}

/** Ajoute au canonical les occurrences des dups, dédupliquées par (statementId, transactionId). */
function migrateOccurrences(canonical: Loan, dups: Loan[]): void {
  const seen = new Set<string>(canonical.occurrencesDetected.map(occKey));
  for (const occ of dups.flatMap((d) => d.occurrencesDetected)) {
    if (seen.has(occKey(occ))) continue;
    canonical.occurrencesDetected.push(occ);
    seen.add(occKey(occ));
  }
}

/**
 * Invariant "1 débit/mois" : un seul débit par mois calendaire, la source la
 * plus prioritaire gagne (égalité → le premier rencontré, donc celui du
 * canonical). Tirages et remboursements anticipés restent exemptés. Re-tri chrono.
 */
function keepOneDebitPerMonth(occs: LoanOccurrence[], priority: SourcePriority): LoanOccurrence[] {
  const exempt = (o: LoanOccurrence) => o.amount >= 0 || o.source === 'early_repayment';
  const keptByMonth = new Map<string, LoanOccurrence>();
  for (const occ of occs.filter((o) => !exempt(o))) {
    const kept = keptByMonth.get(monthKey(occ.date));
    if (!kept || priority(occ.source) > priority(kept.source)) keptByMonth.set(monthKey(occ.date), occ);
  }
  return occs
    .filter((o) => exempt(o) || keptByMonth.get(monthKey(o.date)) === o)
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Porteur d'encours : relevé de crédit le plus récent, à défaut plus gros usedAmount ; le canonical gagne à égalité. */
function pickCarrier(canonical: Loan, dups: Loan[]): Loan {
  const score = (l: Loan): [string, number] => [
    l.lastStatementSnapshot?.extractedValues?.statementDate ?? '',
    l.usedAmount ?? 0,
  ];
  let carrier = canonical;
  for (const d of dups) {
    const [cd, cu] = score(carrier);
    const [dd, du] = score(d);
    if (dd > cd || (dd === cd && du > cu)) carrier = d;
  }
  return carrier;
}

/**
 * Rejeu de l'encours d'un revolving fusionné : les débits/tirages absents de
 * l'historique du porteur et datés après sa baseline ne sont pas dans son
 * solde — même règle que addOccurrence (relevé de crédit exclu, débit/tirage
 * ≤ baseline ignoré). Ne dépend pas du sens de la fusion.
 */
function replayUsedAmount(canonical: Loan, carrier: Loan, carrierOccs: LoanOccurrence[], startUsed: number): number {
  const baseline = carrier.lastStatementSnapshot?.extractedValues?.statementDate;
  const carrierKeys = new Set(carrierOccs.map(occKey));
  const keptKeys = new Set(canonical.occurrencesDetected.map(occKey));
  const counts = (o: LoanOccurrence) => o.source !== 'credit_statement' && (!baseline || o.date > baseline);
  let used = startUsed;
  const mergedAt = new Date().toISOString();
  // Débit du porteur écarté par la dédup mensuelle : son décrément est déjà
  // dans l'encours du porteur, on le rend avant de rejouer celui qui reste.
  // Sauf si un snapshot appliqué après son enregistrement l'a écrasé
  // (même garde `recordedAt` que addOccurrence).
  const snapshotAt = carrier.lastStatementSnapshot?.date;
  const overwritten = (o: LoanOccurrence) => !!snapshotAt && !!o.recordedAt && o.recordedAt < snapshotAt;
  for (const o of carrierOccs) {
    if (keptKeys.has(occKey(o)) || o.amount >= 0 || !counts(o) || overwritten(o)) continue;
    used = Math.round((used + Math.abs(o.amount)) * 100) / 100;
  }
  for (const o of canonical.occurrencesDetected) {
    if (carrierKeys.has(occKey(o)) || !counts(o)) continue;
    // Son mouvement entre dans l'encours à l'instant de la fusion : sans ce
    // nouvel horodatage, un remplacement ultérieur le croirait écrasé par le
    // snapshot du porteur (addOccurrence) et le compterait deux fois.
    o.recordedAt = mergedAt;
    used = o.amount > 0 ? used + o.amount : Math.max(0, used - Math.abs(o.amount));
    used = Math.round(used * 100) / 100;
  }
  return used;
}

/**
 * Fusionne `dups` dans `canonical` (mutation en place) : identifiants,
 * occurrences (1 débit/mois), encours du porteur rejoué, maxAmount et
 * snapshot du porteur quand ce n'est pas le canonical.
 */
export function mergeLoansInto(canonical: Loan, dups: Loan[], priority: SourcePriority): void {
  adoptIdentifiers(canonical, dups);
  // Occurrences de chaque loan AVANT migration (le canonical est muté ensuite) :
  // elles disent ce que l'encours du porteur contient déjà.
  const originalOccs = new Map<Loan, LoanOccurrence[]>(
    [canonical, ...dups].map((l) => [l, [...l.occurrencesDetected]]),
  );
  migrateOccurrences(canonical, dups);
  canonical.occurrencesDetected = keepOneDebitPerMonth(canonical.occurrencesDetected, priority);
  const carrier = pickCarrier(canonical, dups);
  canonical.usedAmount = carrier.usedAmount;
  if (canonical.type === 'revolving' && canonical.usedAmount != null) {
    canonical.usedAmount = replayUsedAmount(canonical, carrier, originalOccs.get(carrier) ?? [], canonical.usedAmount);
  }
  if (carrier !== canonical) {
    if (carrier.maxAmount != null) canonical.maxAmount = carrier.maxAmount;
    if (carrier.lastStatementSnapshot) canonical.lastStatementSnapshot = carrier.lastStatementSnapshot;
  }
  canonical.updatedAt = new Date().toISOString();
}
