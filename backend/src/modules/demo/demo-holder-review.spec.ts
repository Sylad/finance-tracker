import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ConfigService } from '@nestjs/config';
import { DemoSeedService } from './demo-seed.service';
import { RequestDataDirService } from './request-data-dir.service';
import { MonthlyStatement } from '../../models/monthly-statement.model';
import { isPendingReview, resolveAccountHolder } from '../analysis/account-holder.helper';

/**
 * L204 — la démo montre l'encadré « Titulaire à vérifier » (L202) : son dernier
 * relevé porte un nom lu écarté, comme l'aurait posé le contrôle du titulaire.
 */
describe('démo — relevé au titulaire à vérifier (L204)', () => {
  const statements = (
    JSON.parse(fs.readFileSync(path.join(__dirname, 'demo-fixtures.json'), 'utf-8')) as {
      statements: MonthlyStatement[];
    }
  ).statements;
  const key = (s: MonthlyStatement) => s.year * 12 + s.month;
  const last = statements.reduce((a, s) => (key(s) > key(a) ? s : a));

  it('seul le dernier relevé a un titulaire à vérifier, en attente de décision', () => {
    expect(statements.filter((s) => s.accountHolderReview).map((s) => s.id)).toEqual([last.id]);
    expect(isPendingReview(last)).toBe(true);
    expect(last.accountHolderConfirmedAt).toBeUndefined();
  });

  it('la revue est celle que poserait le contrôle du titulaire face aux autres relevés', () => {
    const review = last.accountHolderReview!;
    const others = statements.filter((s) => s.id !== last.id);
    expect(resolveAccountHolder(review.read, others)).toEqual({
      holder: last.accountHolder,
      rejected: review.reason,
    });
    expect(review.reason).toBe('differs_from_history');
  });

  describe('démo amorcée', () => {
    beforeAll(() =>
      jest.useFakeTimers({ now: new Date('2026-04-15T10:00:00Z'), doNotFake: ['nextTick', 'setImmediate', 'setTimeout'] }),
    );
    afterAll(() => jest.useRealTimers());

    let base: string;
    let service: DemoSeedService;
    const file = () => path.join(base, 'demo', 'statements', `${last.id}.json`);
    const read = () => JSON.parse(fs.readFileSync(file(), 'utf8')) as MonthlyStatement;

    beforeEach(async () => {
      base = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-holder-spec-'));
      const config = { get: (k: string) => (k === 'dataDir' ? base : undefined) } as unknown as ConfigService;
      service = new DemoSeedService(config, {} as RequestDataDirService);
      await service.seed();
    });
    afterEach(() => {
      service.onModuleDestroy();
      fs.rmSync(base, { recursive: true, force: true });
    });

    it('le seed écrit le relevé avec sa revue', () => {
      expect(read().accountHolderReview).toEqual(last.accountHolderReview);
      expect(read().accountHolder).toBe(last.accountHolder);
    });

    it('une décision d’un visiteur (nom lu validé) est défaite au rafraîchissement suivant', () => {
      const s = read();
      s.accountHolder = s.accountHolderReview!.read;
      s.accountHolderConfirmedAt = '2026-04-15T09:00:00.000Z';
      delete s.accountHolderReview;
      fs.writeFileSync(file(), JSON.stringify(s));

      service.onApplicationBootstrap();

      expect(read().accountHolderReview).toEqual(last.accountHolderReview);
      expect(read().accountHolder).toBe(last.accountHolder);
      expect(read().accountHolderConfirmedAt).toBeUndefined();
    });

    it('un nom laissé de côté (« keep ») redevient en attente au rafraîchissement suivant', () => {
      const s = read();
      s.accountHolderReview!.dismissedAt = '2026-04-15T09:00:00.000Z';
      fs.writeFileSync(file(), JSON.stringify(s));

      service.onApplicationBootstrap();

      expect(isPendingReview(read())).toBe(true);
    });

    it('le reste du relevé n’est pas touché par la remise en place', () => {
      const before = read();
      service.onApplicationBootstrap();
      expect(read()).toEqual(before);
    });
  });
});
