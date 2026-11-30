import type { MonthlyStatement } from '../../models/monthly-statement.model';

/**
 * Validation du titulaire lu par Claude (L198).
 *
 * Vécu 2026-11-29 (API 2026-10-21, SDK 1.14) : l'analyse a pris le premier nom
 * de la page 1 — l'adresse d'un tiers — pour le titulaire du compte. La consigne
 * de l'outil d'extraction est précisée, et le nom lu est contrôlé ici, sans
 * appel au modèle :
 *  1. un nom vide, une adresse ou un organisme (banque, centre financier) est refusé ;
 *  2. un nom qui ne partage aucun mot avec le titulaire établi par les relevés
 *     précédents est refusé (application mono-titulaire).
 * Refusé → titulaire établi, sinon UNKNOWN_HOLDER.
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

// Mots d'adresse ou d'organisme : jamais dans le nom d'un titulaire.
const NOT_A_PERSON = new RegExp(
  '\\b(' +
    [
      'RUE',
      'AVENUE',
      'AV',
      'BOULEVARD',
      'BD',
      'CHEMIN',
      'ALLEE',
      'IMPASSE',
      'PLACE',
      'ROUTE',
      'QUAI',
      'COURS',
      'RESIDENCE',
      'LIEU-DIT',
      'LIEUDIT',
      'BP',
      'CS',
      'CEDEX',
      'APPARTEMENT',
      'APPT',
      'BATIMENT',
      'BAT',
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
      'SA',
      'SAS',
      'SARL',
      'EURL',
      'SCI',
      'ASSOCIATION',
    ].join('|') +
    ')\\b',
);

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
  if (NOT_A_PERSON.test(n)) return false;
  return holderTokens(name).length > 0;
}

function sameHolder(a: string, b: string): boolean {
  const tb = new Set(holderTokens(b));
  return holderTokens(a).some((t) => tb.has(t));
}

/**
 * Titulaire établi par l'historique : le nom plausible le plus fréquent, s'il
 * revient au moins MIN_HOLDER_HISTORY fois et devance strictement les autres.
 * Les variantes d'un même nom (« M. JEAN DUPONT », « DUPONT JEAN ») comptent ensemble.
 */
export function establishedHolder(previous: MonthlyStatement[]): string | null {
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
