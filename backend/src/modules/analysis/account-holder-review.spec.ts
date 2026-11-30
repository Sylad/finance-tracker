import type { MonthlyStatement } from '../../models/monthly-statement.model';
import { checkStatementHolder, decideAccountHolder } from './account-holder.helper';

const st = (id: string, accountHolder: string, over: Partial<MonthlyStatement> = {}) =>
  ({ id, accountHolder, ...over }) as MonthlyStatement;

const NOW = '2026-11-30T12:00:00.000Z';
const history = () => [st('2026-01', 'JEAN DUPONT'), st('2026-02', 'JEAN DUPONT')];

describe('checkStatementHolder (L202, cas 1) — le nom lu écarté est gardé pour l’utilisateur', () => {
  it('un tiers écarté laisse une revue avec le nom lu et la raison', () => {
    const s = st('2026-03', ' MME CLAIRE MARTIN ');
    checkStatementHolder(s, history());
    expect(s.accountHolder).toBe('JEAN DUPONT');
    expect(s.accountHolderReview).toEqual({ read: 'MME CLAIRE MARTIN', reason: 'differs_from_history' });
  });
  it('une adresse écartée laisse une revue « implausible »', () => {
    const s = st('2026-03', '12 RUE DES LILAS');
    checkStatementHolder(s, []);
    expect(s.accountHolder).toBe('Unknown');
    expect(s.accountHolderReview).toEqual({ read: '12 RUE DES LILAS', reason: 'implausible' });
  });
  it('rien lu (chaîne vide, « Unknown ») : pas de revue, rien à montrer', () => {
    for (const read of ['', '  ', 'Unknown']) {
      const s = st('2026-03', read);
      checkStatementHolder(s, history());
      expect(s.accountHolderReview).toBeUndefined();
    }
  });
  it('un nom gardé efface une revue précédente du même relevé', () => {
    const s = st('2026-03', 'Jean Dupont', { accountHolderReview: { read: 'X', reason: 'implausible' } });
    checkStatementHolder(s, history());
    expect(s.accountHolderReview).toBeUndefined();
  });
  it('ré-analyse : un titulaire validé par l’utilisateur sur ce relevé est conservé', () => {
    const stored = st('2026-03', 'CLAIRE MARTIN', { accountHolderConfirmedAt: NOW });
    const s = st('2026-03', 'JEAN DUPONT');
    checkStatementHolder(s, [...history(), stored]);
    expect(s.accountHolder).toBe('CLAIRE MARTIN');
    expect(s.accountHolderConfirmedAt).toBe(NOW);
    expect(s.accountHolderReview).toBeUndefined();
  });
});

describe('decideAccountHolder (L202, cas 4) — l’utilisateur tranche', () => {
  const pending = (id: string, read: string) =>
    st(id, 'JEAN DUPONT', { accountHolderReview: { read, reason: 'differs_from_history' } });

  it('« use-read » enregistre le nom lu comme titulaire validé', () => {
    const all = [...history(), pending('2026-03', 'CLAIRE MARTIN')];
    const changed = decideAccountHolder('2026-03', 'use-read', all, NOW);
    expect(changed.map((s) => s.id)).toEqual(['2026-03']);
    expect(changed[0]).toMatchObject({ accountHolder: 'CLAIRE MARTIN', accountHolderConfirmedAt: NOW });
    expect(changed[0].accountHolderReview).toBeUndefined();
  });
  it('« use-read » valide aussi les autres relevés en attente qui portent le même nom', () => {
    const all = [
      ...history(),
      pending('2026-03', 'CLAIRE MARTIN'),
      pending('2026-04', 'MME CLAIRE MARTIN'),
      pending('2026-05', 'PAUL DURAND'),
    ];
    const changed = decideAccountHolder('2026-03', 'use-read', all, NOW);
    expect(changed.map((s) => s.id).sort()).toEqual(['2026-03', '2026-04']);
    expect(all.find((s) => s.id === '2026-04')?.accountHolder).toBe('MME CLAIRE MARTIN');
    expect(all.find((s) => s.id === '2026-05')?.accountHolderReview).toBeDefined();
  });
  it('« keep » retire le signal et garde le titulaire affiché, sans le valider', () => {
    const all = [...history(), pending('2026-03', 'CLAIRE MARTIN')];
    const changed = decideAccountHolder('2026-03', 'keep', all, NOW);
    expect(changed).toHaveLength(1);
    expect(changed[0].accountHolder).toBe('JEAN DUPONT');
    expect(changed[0].accountHolderReview).toBeUndefined();
    expect(changed[0].accountHolderConfirmedAt).toBeUndefined();
  });
  it('un relevé sans revue en attente : rien ne change', () => {
    expect(decideAccountHolder('2026-01', 'use-read', history(), NOW)).toEqual([]);
  });
  it('après validation, le relevé suivant au nouveau nom passe sans signal', () => {
    const all = [...history(), st('2026-00', 'JEAN DUPONT'), pending('2026-03', 'CLAIRE MARTIN')];
    decideAccountHolder('2026-03', 'use-read', all, NOW);
    const next = st('2026-04', 'CLAIRE MARTIN');
    checkStatementHolder(next, all);
    expect(next.accountHolder).toBe('CLAIRE MARTIN');
    expect(next.accountHolderReview).toBeUndefined();
  });
});
