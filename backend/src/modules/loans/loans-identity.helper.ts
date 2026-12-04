import type { Loan, LoanKind } from '../../models/loan.model';

/**
 * Identité d'un crédit (L207, sorti de loans.service.ts) : comparaison des
 * références contrat / RUM et kind canonique. Fonctions pures partagées par
 * le matcher, la fusion de patch et la détection de doublons.
 */

/**
 * Normalise une référence (contract / RUM) pour comparaison robuste :
 * lowercase + strip espaces et tirets. Les références sont parfois
 * formatées "1234 5678 9012" ou "ABC-DEF-123" sur les PDFs.
 */
function normalizeRef(s: string): string {
  return s.toLowerCase().replace(/[\s-]/g, '');
}

/**
 * Match tolérant entre deux références (substring dans les deux sens),
 * pour gérer les abréviations côté organisme.
 */
export function refsMatch(a: string, b: string): boolean {
  const na = normalizeRef(a);
  const nb = normalizeRef(b);
  if (na.length < 4 || nb.length < 4) return false;
  return na === nb || na.includes(nb) || nb.includes(na);
}

/**
 * Union additive de références : chaque référence ajoutée qui ne matche
 * (refsMatch) aucune référence déjà retenue est ajoutée en fin de liste.
 */
export function unionRefs(existing: readonly string[], added: readonly string[]): string[] {
  const merged = [...existing];
  for (const r of added) {
    if (!merged.some((e) => refsMatch(e, r))) merged.push(r);
  }
  return merged;
}

/**
 * Kind canonique d'un Loan : explicite (`loan.kind`) sinon déduit depuis
 * `type` (rétro-compat pré-APEX 05). Pas de mutation.
 */
export function loanKind(loan: Pick<Loan, 'kind' | 'type'>): LoanKind {
  return loan.kind ?? loan.type; // type='classic'|'revolving' → mêmes valeurs valides
}
