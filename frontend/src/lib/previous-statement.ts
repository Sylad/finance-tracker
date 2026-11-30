import { useStatement, useStatements } from './queries';
import { prevMonthId } from './utils';
import type { MonthlyStatement } from '@/types/api';

/**
 * Relevé du mois précédent, pour les comparaisons de la page d'un relevé (L203).
 * Il n'est demandé au serveur que s'il figure dans la liste des relevés : un mois sans relevé
 * est un cas normal (premier mois, import manquant), il ne produit ni requête en échec ni
 * erreur dans la console, et l'écran le dit (`none`). Deux échecs distincts : `list-error`, la
 * liste n'a pas pu être lue (on ne sait pas si le mois existe) ; `unreadable`, le relevé figure
 * dans la liste mais sa lecture a échoué.
 */
export type PreviousStatement =
  | { status: 'pending' }
  | { status: 'none' | 'list-error' | 'unreadable'; month: number; year: number }
  | { status: 'ready'; statement: MonthlyStatement };

export function usePreviousStatement(id: string): PreviousStatement {
  const prevId = prevMonthId(id);
  const list = useStatements();
  const listed = prevId != null && list.data?.some((s) => s.id === prevId) === true;
  const prev = useStatement(listed ? prevId : undefined);
  const [year, month] = (prevId ?? '').split('-').map(Number);
  if (prevId == null) return { status: 'pending' };
  if (prev.data) return { status: 'ready', statement: prev.data };
  if (prev.isError) return { status: 'unreadable', month, year };
  if (!list.data) return list.isError ? { status: 'list-error', month, year } : { status: 'pending' };
  if (listed) return { status: 'pending' };
  return { status: 'none', month, year };
}
