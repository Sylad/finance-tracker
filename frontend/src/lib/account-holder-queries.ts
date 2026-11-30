import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { qk } from './queries';
import type { MonthlyStatement } from '@/types/api';
import type { AccountHolderDecision } from '@/types/account-holder';

/** L202 — l'utilisateur tranche sur un titulaire lu écarté (valider le nom lu, ou garder l'affiché). */
export function useDecideAccountHolder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: AccountHolderDecision }) =>
      api.post<{ statement: MonthlyStatement; updated: number }>(`/statements/${id}/account-holder`, { decision }),
    // Préfixe ['statements'] : le relevé, la liste (marque « à vérifier ») et les autres relevés validés avec lui.
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.statements() }),
  });
}
