import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { StatementsController } from './statements.controller';
import type { MonthlyStatement } from '../../models/monthly-statement.model';

/** L202 — décision de l'utilisateur sur un titulaire lu écarté. */
describe('StatementsController.decideAccountHolder (L202)', () => {
  let statements: MonthlyStatement[];
  let saveStatement: jest.Mock;
  let ctrl: StatementsController;

  const st = (id: string, accountHolder: string, over: Partial<MonthlyStatement> = {}) =>
    ({ id, accountHolder, ...over }) as MonthlyStatement;

  beforeEach(() => {
    statements = [
      st('2026-01', 'JEAN DUPONT'),
      st('2026-02', 'JEAN DUPONT'),
      st('2026-03', 'JEAN DUPONT', { accountHolderReview: { read: 'CLAIRE MARTIN', reason: 'differs_from_history' } }),
    ];
    saveStatement = jest.fn();
    const storage = {
      getStatement: jest.fn(async (id: string) => statements.find((s) => s.id === id) ?? null),
      getAllStatements: jest.fn(async () => statements),
      saveStatement,
    };
    ctrl = new StatementsController(storage as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
  });

  it('valide le nom lu, sauvegarde et renvoie le relevé', async () => {
    const res = await ctrl.decideAccountHolder('2026-03', { decision: 'use-read' });
    expect(res.statement.accountHolder).toBe('CLAIRE MARTIN');
    expect(res.statement.accountHolderConfirmedAt).toEqual(expect.any(String));
    expect(res.updated).toBe(1);
    expect(saveStatement).toHaveBeenCalledTimes(1);
    expect(saveStatement.mock.calls[0][0].accountHolderReview).toBeUndefined();
  });

  it('« keep » retire le signal et garde le nom lu, laissé de côté', async () => {
    const res = await ctrl.decideAccountHolder('2026-03', { decision: 'keep' });
    expect(res.statement.accountHolder).toBe('JEAN DUPONT');
    expect(res.statement.accountHolderReview).toMatchObject({ read: 'CLAIRE MARTIN', dismissedAt: expect.any(String) });
  });

  it('« reopen » revient sur « keep »', async () => {
    await ctrl.decideAccountHolder('2026-03', { decision: 'keep' });
    const res = await ctrl.decideAccountHolder('2026-03', { decision: 'reopen' });
    expect(res.statement.accountHolderReview).toEqual({ read: 'CLAIRE MARTIN', reason: 'differs_from_history' });
  });

  it('décision déjà prise ailleurs → 409', async () => {
    await ctrl.decideAccountHolder('2026-03', { decision: 'keep' });
    await expect(ctrl.decideAccountHolder('2026-03', { decision: 'use-read' })).rejects.toBeInstanceOf(ConflictException);
  });

  it('décision inconnue → 400', async () => {
    await expect(ctrl.decideAccountHolder('2026-03', { decision: 'autre' } as any)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('relevé absent → 404', async () => {
    await expect(ctrl.decideAccountHolder('2025-01', { decision: 'keep' })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rien à vérifier sur ce relevé → 409, rien de sauvegardé', async () => {
    await expect(ctrl.decideAccountHolder('2026-01', { decision: 'use-read' })).rejects.toBeInstanceOf(ConflictException);
    expect(saveStatement).not.toHaveBeenCalled();
  });
});
