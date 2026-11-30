import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { StorageService } from './storage.service';

describe('StorageService — marque « titulaire à vérifier » de l’Historique (L202)', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-summaries-'));
    fs.mkdirSync(path.join(dir, 'statements'), { recursive: true });
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('un nom lu en attente marque la ligne ; laissé de côté (« keep »), plus de marque', async () => {
    const review = { read: '12 RUE DES LILAS', reason: 'implausible' };
    const rows: [string, object | undefined][] = [
      ['2026-01', review],
      ['2026-02', { ...review, dismissedAt: '2026-11-30T12:00:00.000Z' }],
      ['2026-03', undefined],
    ];
    for (const [id, accountHolderReview] of rows) {
      fs.writeFileSync(
        path.join(dir, 'statements', `${id}.json`),
        JSON.stringify({ id, month: Number(id.slice(5)), year: 2026, accountHolder: 'Unknown', accountHolderReview, transactions: [], healthScore: { total: 50, trend: 'stable' } }),
      );
    }
    const svc = new StorageService({ get: () => dir } as any, { getDataDir: () => dir } as any);
    const marks = Object.fromEntries((await svc.getAllSummaries()).map((s) => [s.id, s.accountHolderToReview]));
    expect(marks).toEqual({ '2026-01': true, '2026-02': false, '2026-03': false });
  });
});
