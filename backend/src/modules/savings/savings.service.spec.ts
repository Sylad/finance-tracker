import { Test } from '@nestjs/testing';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { SavingsService } from './savings.service';
import { EventBusService } from '../events/event-bus.service';
import { RequestDataDirService } from '../demo/request-data-dir.service';

describe('SavingsService', () => {
  let svc: SavingsService;
  let tmpDir: string;

  // L'historique part du mois courant : sans date fixe, les mois de 2026 en sortent avec le temps (rouge le 02-01-2027).
  beforeAll(() => { jest.useFakeTimers({ now: new Date('2026-07-15T12:00:00Z'), doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'setInterval', 'queueMicrotask'] }); });
  afterAll(() => { jest.useRealTimers(); });

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-savings-'));
    const mod = await Test.createTestingModule({
      providers: [
        SavingsService,
        { provide: RequestDataDirService, useValue: { getDataDir: () => tmpDir, isDemoMode: () => false, runWith: (_ctx: any, fn: any) => fn() } },
        { provide: EventBusService, useValue: { emit: jest.fn() } },
      ],
    }).compile();
    svc = mod.get(SavingsService);
  });

  afterEach(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  it('upsertFromBankExtract : fin de mois exacte quel que soit le fuseau (sans asOfDate)', async () => {
    // À Paris (UTC+1/+2), new Date(2026, 3, 0) = 31/03 00:00 locale = 30/03 en UTC.
    const prevTz = process.env.TZ;
    process.env.TZ = 'Europe/Paris';
    try {
      const { account } = await svc.upsertFromBankExtract(
        { accountNumber: '12345678901', accountType: 'livret-a', label: 'Livret A', balance: 1500 } as any,
        3,
        2026,
      );
      expect(account.movements[0].date).toBe('2026-03-31');
    } finally {
      if (prevTz === undefined) delete process.env.TZ;
      else process.env.TZ = prevTz;
    }
  });

  it('starts with empty list', async () => {
    expect(await svc.getAll()).toEqual([]);
  });

  it('creates a savings account with initial balance movement', async () => {
    const acc = await svc.create({
      name: 'Livret A',
      type: 'livret-a',
      initialBalance: 201.55,
      initialBalanceDate: '2026-05-01',
      matchPattern: 'VIR.*LIVRET',
      interestRate: 0.015,
      interestAnniversaryMonth: 12,
    });
    expect(acc.id).toBeDefined();
    expect(acc.currentBalance).toBe(201.55);
    expect(acc.movements).toHaveLength(1);
    expect(acc.movements[0].source).toBe('initial');
    expect(acc.movements[0].amount).toBe(201.55);
  });

  it('addMovement updates currentBalance and history', async () => {
    const acc = await svc.create({
      name: 'PEL',
      type: 'pel',
      initialBalance: 1000,
      initialBalanceDate: '2026-01-01',
      matchPattern: 'VIR.*PEL',
      interestRate: 0.02,
      interestAnniversaryMonth: 6,
    });
    const updated = await svc.addMovement(acc.id, {
      date: '2026-02-15',
      amount: 100,
      source: 'detected',
      statementId: '2026-02',
      transactionId: 'tx-1',
    });
    expect(updated.currentBalance).toBe(1100);
    expect(updated.movements).toHaveLength(2);
  });

  const baseInput = {
    name: 'Livret A',
    type: 'livret-a' as const,
    initialBalance: 1000,
    initialBalanceDate: '2026-05-01',
    matchPattern: '',
    interestRate: 0.015,
    interestAnniversaryMonth: 12,
  };

  it('update : corriger la date du solde initial déplace le mouvement « initial » et l\'historique', async () => {
    const acc = await svc.create(baseInput);
    await svc.addMovement(acc.id, { date: '2026-07-10', amount: 50, source: 'detected' });
    const updated = await svc.update(acc.id, { ...baseInput, initialBalanceDate: '2026-03-01' });
    const initial = updated.movements.filter((m) => m.source === 'initial');
    expect(initial).toHaveLength(1);
    expect(initial[0].date).toBe('2026-03-01');
    expect(updated.movements).toHaveLength(2);
    expect(updated.currentBalance).toBe(1050);
    const hist = await svc.getBalanceHistory(acc.id, 24);
    expect(hist.find((h) => h.month === '2026-03')?.balance).toBe(1000);
  });

  it('update : corriger le solde initial recale le mouvement « initial » et le solde courant du même écart', async () => {
    const acc = await svc.create(baseInput);
    await svc.addMovement(acc.id, { date: '2026-07-10', amount: 50, source: 'detected' });
    const updated = await svc.update(acc.id, { ...baseInput, initialBalance: 1200 });
    expect(updated.movements.find((m) => m.source === 'initial')?.amount).toBe(1200);
    expect(updated.currentBalance).toBe(1250);
  });

  it('update : compte ancien sans mouvement « initial » — rien n\'est inventé', async () => {
    const acc = await svc.create(baseInput);
    const all = JSON.parse(fs.readFileSync(path.join(tmpDir, 'savings-accounts.json'), 'utf8'));
    all[0].movements = [];
    fs.writeFileSync(path.join(tmpDir, 'savings-accounts.json'), JSON.stringify(all));
    const updated = await svc.update(acc.id, { ...baseInput, initialBalanceDate: '2026-03-01' });
    expect(updated.movements).toEqual([]);
    expect(updated.currentBalance).toBe(1000);
  });

  it('balanceHistory reflects movements over months', async () => {
    const acc = await svc.create({
      name: 'PEL',
      type: 'pel',
      initialBalance: 0,
      initialBalanceDate: '2026-01-01',
      matchPattern: '',
      interestRate: 0.02,
      interestAnniversaryMonth: 6,
    });
    await svc.addMovement(acc.id, { date: '2026-01-15', amount: 100, source: 'detected' });
    await svc.addMovement(acc.id, { date: '2026-03-15', amount: 200, source: 'detected' });
    const hist = await svc.getBalanceHistory(acc.id, 12);
    expect(hist).toHaveLength(12);
    const jan = hist.find((h) => h.month === '2026-01');
    const feb = hist.find((h) => h.month === '2026-02');
    const mar = hist.find((h) => h.month === '2026-03');
    expect(jan!.balance).toBe(100);
    expect(feb!.balance).toBe(100);
    expect(mar!.balance).toBe(300);
  });
});
