import type { MonthlyStatement } from '../../models/monthly-statement.model';

/**
 * Validation du titulaire lu par Claude (L198).
 *
 * Vécu 2026-11-29 (API 2026-10-21, SDK 1.14) : l'analyse a pris le premier nom
 * de la page 1 — l'adresse d'un tiers — pour le titulaire du compte. La consigne
 * de l'outil d'extraction est précisée, et le nom lu est contrôlé ici, sans
 * appel au modèle :
 *  1. un nom vide, une adresse ou un organisme (banque, centre financier) est refusé ;
 *  2. un nom qui n'est pas le titulaire établi par les relevés précédents est
 *     refusé (application mono-titulaire ; « même titulaire » : `sameHolder`).
 * Refusé → titulaire établi, sinon UNKNOWN_HOLDER. Depuis L202, le nom écarté
 * est gardé sur le relevé (`accountHolderReview`) et montré à l'utilisateur,
 * qui peut le valider : le titulaire validé devient le titulaire établi.
 */

export const UNKNOWN_HOLDER = 'Unknown';

/** Nombre minimal de relevés précédents portant le même titulaire pour l'établir. */
export const MIN_HOLDER_HISTORY = 2;

const CIVILITIES = new Set([
  'M',
  'MR',
  'MM',
  'MME',
  'MMES',
  'MLLE',
  'MELLE',
  'MONSIEUR',
  'MESSIEURS',
  'MADAME',
  'MADEMOISELLE',
  'ET',
  'OU',
  'DE',
  'DU',
  'LA',
  'LE',
  'DES',
]);

// Mots d'adresse ou d'organisme qui ne sont jamais un nom de personne : refusés
// partout dans le nom lu.
const NOT_A_PERSON = new RegExp(
  '\\b(' +
    [
      'RUE',
      'AVENUE',
      'AV',
      'BOULEVARD',
      'BD',
      'ALLEE',
      'IMPASSE',
      'RESIDENCE',
      'LIEU-DIT',
      'LIEUDIT',
      'BP',
      'CS',
      'CEDEX',
      'APPARTEMENT',
      'APPT',
      'BATIMENT',
      'BANQUE',
      'BANK',
      'POSTALE',
      'CENTRE',
      'AGENCE',
      'SERVICE',
      'SERVICES',
      'FINANCIER',
      'FINANCE',
      'CREDIT',
      'CAISSE',
      'SOCIETE',
      'SAS',
      'SARL',
      'EURL',
      'SCI',
      'ASSOCIATION',
    ].join('|') +
    ')\\b',
);

// Mots d'adresse qui sont aussi des noms de famille (L202 : « Pierre de la
// Place », « Jean Quai », « Anne Bat ») : une adresse seulement quand un
// article, « SAINT » ou une lettre seule les suit (« PLACE DE LA MAIRIE »,
// « QUAI DU PORT », « BAT B »). Une adresse numérotée est déjà refusée par ses
// chiffres. « SA » (forme de société) n'est plus un refus : « José Sá » ; une
// société s'annonce presque toujours par un autre mot de la liste ci-dessus.
const ADDRESS_IN_CONTEXT =
  /\b(PLACE|CHEMIN|COURS|QUAI|ROUTE|BAT)\s+(DE|DU|DES|LA|LE|L|D|AU|AUX|SAINT|ST|STE|SAINTE|[A-Z])\b/;

function normalize(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9-]+/g, ' ')
    .trim();
}

/** Mots significatifs d'un nom : sans civilité, articles ni initiales. */
export function holderTokens(name: string): string[] {
  return normalize(name)
    .split(/[\s-]+/)
    .filter((t) => t.length >= 2 && !CIVILITIES.has(t));
}

/** Vrai si la valeur ressemble au nom d'une personne (ni vide, ni adresse, ni organisme). */
export function isPlausibleHolderName(
  name: string | null | undefined,
): boolean {
  if (!name) return false;
  const n = normalize(name);
  if (n === '' || n === normalize(UNKNOWN_HOLDER)) return false;
  if (/\d/.test(n)) return false; // numéro de rue, code postal, n° de compte
  if (NOT_A_PERSON.test(n) || ADDRESS_IN_CONTEXT.test(n)) return false;
  return holderTokens(name).length > 0;
}

/**
 * Personnes d'un nom lu : « M JEAN DUPONT ET MME MARIE MARTIN » en donne deux.
 * Chaque personne est l'ensemble de ses mots significatifs.
 */
function holderPersons(name: string): Set<string>[] {
  return normalize(name)
    .split(/\b(?:ET|OU)\b/)
    .map((part) => new Set(holderTokens(part)))
    .filter((p) => p.size > 0);
}

function isSubset(a: Set<string>, b: Set<string>): boolean {
  for (const t of a) if (!b.has(t)) return false;
  return true;
}

/**
 * Même titulaire (L202) : une personne de l'un a TOUS ses mots dans une
 * personne de l'autre (« DUPONT » ⊂ « JEAN DUPONT », « DUPONT JEAN » =
 * « M. JEAN DUPONT », co-titulaire « MARIE MARTIN » d'un compte joint). Un seul
 * mot commun ne suffit plus : « JEAN MARTIN » n'est pas « JEAN DUPONT ».
 */
export function sameHolder(a: string, b: string): boolean {
  const pb = holderPersons(b);
  return holderPersons(a).some((x) =>
    pb.some((y) => isSubset(x, y) || isSubset(y, x)),
  );
}

/**
 * Titulaire établi par l'historique : le nom plausible le plus fréquent, s'il
 * revient au moins MIN_HOLDER_HISTORY fois et devance strictement les autres.
 * Les variantes d'un même nom (« M. JEAN DUPONT », « DUPONT JEAN ») comptent ensemble.
 */
export function establishedHolder(previous: MonthlyStatement[]): string | null {
  // L202 : un titulaire validé par l'utilisateur prime sur la fréquence (sinon
  // un vrai changement de titulaire ne s'établit jamais) ; la validation la
  // plus récente l'emporte.
  const confirmed = previous
    .filter((s) => s.accountHolderConfirmedAt && isPlausibleHolderName(s.accountHolder))
    .sort((a, b) => (b.accountHolderConfirmedAt as string).localeCompare(a.accountHolderConfirmedAt as string));
  if (confirmed.length > 0) return confirmed[0].accountHolder;
  const groups: { name: string; count: number }[] = [];
  for (const st of previous) {
    if (!isPlausibleHolderName(st.accountHolder)) continue;
    const g = groups.find((x) => sameHolder(x.name, st.accountHolder));
    if (g) g.count += 1;
    else groups.push({ name: st.accountHolder, count: 1 });
  }
  groups.sort((a, b) => b.count - a.count);
  const [top, second] = groups;
  if (!top || top.count < MIN_HOLDER_HISTORY) return null;
  if (second && second.count === top.count) return null;
  return top.name;
}

export interface HolderResolution {
  holder: string;
  /** null quand le nom lu est gardé ; sinon la raison du refus. */
  rejected: null | 'implausible' | 'differs_from_history';
}

export function resolveAccountHolder(
  read: string | null | undefined,
  previous: MonthlyStatement[],
): HolderResolution {
  const established = establishedHolder(previous);
  if (!isPlausibleHolderName(read)) {
    return { holder: established ?? UNKNOWN_HOLDER, rejected: 'implausible' };
  }
  if (established && !sameHolder(read as string, established)) {
    return { holder: established, rejected: 'differs_from_history' };
  }
  return { holder: (read as string).trim(), rejected: null };
}

function readSomething(read: string): boolean {
  const n = normalize(read);
  return n !== '' && n !== normalize(UNKNOWN_HOLDER);
}

/**
 * Contrôle le titulaire lu de `statement` contre les autres relevés stockés
 * (`all` peut contenir la version stockée du même relevé : elle n'est pas de
 * l'historique). Mute `statement` : titulaire retenu, et revue (L202) quand un
 * nom lu a été écarté. Un titulaire validé par l'utilisateur sur ce relevé
 * survit à la ré-analyse et au ré-import (le choix de l'utilisateur prime).
 */
export function checkStatementHolder(
  statement: MonthlyStatement,
  all: MonthlyStatement[],
): HolderResolution {
  const stored = all.find((s) => s.id === statement.id);
  delete statement.accountHolderReview;
  delete statement.accountHolderConfirmedAt;
  if (stored?.accountHolderConfirmedAt) {
    statement.accountHolder = stored.accountHolder;
    statement.accountHolderConfirmedAt = stored.accountHolderConfirmedAt;
    return { holder: stored.accountHolder, rejected: null };
  }
  const read = (statement.accountHolder ?? '').trim();
  const res = resolveAccountHolder(
    read,
    all.filter((s) => s.id !== statement.id),
  );
  statement.accountHolder = res.holder;
  if (res.rejected && readSomething(read)) {
    statement.accountHolderReview = { read, reason: res.rejected };
  }
  return res;
}

export type HolderDecision = 'use-read' | 'keep';

/**
 * Décision de l'utilisateur sur le nom lu écarté du relevé `id` (L202) :
 *  - `use-read` : le nom lu devient le titulaire VALIDÉ (il prime ensuite sur
 *    l'historique, cf. establishedHolder) ; les autres relevés en attente qui
 *    portent le même nom (sameHolder) sont validés avec lui ;
 *  - `keep` : le titulaire affiché reste, le signal disparaît.
 * Mute les relevés de `all` et renvoie ceux qui ont changé (vide si le relevé
 * n'a pas de revue en attente).
 */
export function decideAccountHolder(
  id: string,
  decision: HolderDecision,
  all: MonthlyStatement[],
  now: string,
): MonthlyStatement[] {
  const target = all.find((s) => s.id === id);
  const review = target?.accountHolderReview;
  if (!target || !review) return [];
  if (decision === 'keep') {
    delete target.accountHolderReview;
    return [target];
  }
  const changed = all.filter(
    (s) =>
      s === target ||
      (s.accountHolderReview != null && sameHolder(s.accountHolderReview.read, review.read)),
  );
  for (const s of changed) {
    s.accountHolder = (s.accountHolderReview as { read: string }).read;
    s.accountHolderConfirmedAt = now;
    delete s.accountHolderReview;
  }
  return changed;
}
