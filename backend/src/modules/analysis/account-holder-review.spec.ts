import type { MonthlyStatement } from '../../models/monthly-statement.model';
import { checkStatementHolder, decideAccountHolder, isPendingReview } from './account-holder.helper';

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
  it('« keep » retire le signal et garde le titulaire affiché, sans le valider ; le nom lu reste, laissé de côté', () => {
    const all = [...history(), pending('2026-03', 'CLAIRE MARTIN')];
    const changed = decideAccountHolder('2026-03', 'keep', all, NOW);
    expect(changed).toHaveLength(1);
    expect(changed[0].accountHolder).toBe('JEAN DUPONT');
    expect(changed[0].accountHolderReview).toEqual({ read: 'CLAIRE MARTIN', reason: 'differs_from_history', dismissedAt: NOW });
    expect(isPendingReview(changed[0])).toBe(false);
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

describe('decideAccountHolder (revue de code L202) — propagation limitée au même nom lu, plausible', () => {
  const pending = (id: string, read: string, reason: 'implausible' | 'differs_from_history' = 'differs_from_history') =>
    st(id, 'Unknown', { accountHolderReview: { read, reason } });

  it('un nom lu refusé comme adresse qui contient le nom validé n’est pas validé avec lui', () => {
    const all = [pending('2026-01', 'MARIE MARTIN'), pending('2026-02', 'MARIE MARTIN 3 RUE X', 'implausible')];
    const changed = decideAccountHolder('2026-01', 'use-read', all, NOW);
    expect(changed.map((s) => s.id)).toEqual(['2026-01']);
    const other = all.find((s) => s.id === '2026-02') as MonthlyStatement;
    expect(other.accountHolder).toBe('Unknown');
    expect(other.accountHolderConfirmedAt).toBeUndefined();
    expect(other.accountHolderReview?.read).toBe('MARIE MARTIN 3 RUE X');
  });
  it('un nom lu qui n’est pas le même (initiale, prénom composé, nom en plus) n’est pas validé avec lui', () => {
    const all = [
      pending('2026-01', 'MARIE MARTIN'),
      pending('2026-02', 'M. MARTIN'),
      pending('2026-03', 'MARIE-CLAIRE MARTIN'),
      pending('2026-04', 'MARTIN'),
      pending('2026-05', 'MARTIN MARIE'),
    ];
    const changed = decideAccountHolder('2026-01', 'use-read', all, NOW);
    expect(changed.map((s) => s.id).sort()).toEqual(['2026-01', '2026-05']);
  });
  it('un nom laissé de côté (« keep ») n’est pas validé par la décision d’un autre relevé', () => {
    const kept = pending('2026-02', 'MARIE MARTIN');
    kept.accountHolderReview!.dismissedAt = NOW;
    const all = [pending('2026-01', 'MARIE MARTIN'), kept];
    expect(decideAccountHolder('2026-01', 'use-read', all, NOW).map((s) => s.id)).toEqual(['2026-01']);
    expect(kept.accountHolderConfirmedAt).toBeUndefined();
  });
});

describe('« keep » réversible et durable (revues L202)', () => {
  const LATER = '2026-12-01T09:00:00.000Z';
  const keptStmt = () =>
    st('2026-03', 'Unknown', { accountHolderReview: { read: '12 RUE DES LILAS', reason: 'implausible', dismissedAt: NOW } });

  it('« reopen » remet le nom lu en attente de décision', () => {
    const s = keptStmt();
    expect(decideAccountHolder('2026-03', 'reopen', [s], LATER)).toEqual([s]);
    expect(s.accountHolderReview).toEqual({ read: '12 RUE DES LILAS', reason: 'implausible' });
    expect(isPendingReview(s)).toBe(true);
  });
  it('« reopen » sur un relevé en attente, « keep » ou « use-read » sur un relevé laissé de côté : rien ne change', () => {
    const p = st('2026-03', 'Unknown', { accountHolderReview: { read: 'X Y', reason: 'implausible' } });
    expect(decideAccountHolder('2026-03', 'reopen', [p], LATER)).toEqual([]);
    expect(decideAccountHolder('2026-03', 'keep', [keptStmt()], LATER)).toEqual([]);
    expect(decideAccountHolder('2026-03', 'use-read', [keptStmt()], LATER)).toEqual([]);
  });
  it('la ré-analyse qui relit le même nom garde le choix « keep »', () => {
    const s = st('2026-03', '12 rue des Lilas');
    checkStatementHolder(s, [keptStmt()]);
    expect(s.accountHolderReview).toEqual({ read: '12 rue des Lilas', reason: 'implausible', dismissedAt: NOW });
  });
  it('la ré-analyse qui lit un autre nom écarté le signale de nouveau', () => {
    const s = st('2026-03', '5 AVENUE FOCH');
    checkStatementHolder(s, [keptStmt()]);
    expect(s.accountHolderReview).toEqual({ read: '5 AVENUE FOCH', reason: 'implausible' });
  });
});
