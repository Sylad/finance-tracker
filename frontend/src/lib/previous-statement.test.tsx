import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { usePreviousStatement } from './previous-statement';

// L203 : le relevé du mois précédent n'est demandé que s'il figure dans la liste des relevés.
const calls: string[] = [];
let statements: { id: string; month: number; year: number }[] = [];
let listFails = false;
let previousFails = false;
vi.mock('./api', () => ({
  api: {
    get: async (path: string) => {
      calls.push(path);
      if (path === '/statements') { if (listFails) throw new Error('500'); return statements; }
      if (path === '/statements/2026-04') {
        if (previousFails) throw new Error('500');
        return { id: '2026-04', month: 4, year: 2026, transactions: [] };
      }
      throw new Error('404');
    },
  },
}));

function renderPrevious(id: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderHook(() => usePreviousStatement(id), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
}

describe('usePreviousStatement (L203)', () => {
  afterEach(() => { calls.length = 0; statements = []; listFails = false; previousFails = false; });

  it('mois précédent absent de la liste : aucune requête vers lui, statut « none » avec son mois', async () => {
    statements = [{ id: '2026-05', month: 5, year: 2026 }];
    const { result } = renderPrevious('2026-05');
    expect(result.current.status).toBe('pending');
    await waitFor(() => expect(result.current.status).toBe('none'));
    expect(result.current).toMatchObject({ status: 'none', month: 4, year: 2026 });
    expect(calls).toEqual(['/statements']);
  });

  it('mois précédent présent : il est chargé et rendu', async () => {
    statements = [{ id: '2026-04', month: 4, year: 2026 }, { id: '2026-05', month: 5, year: 2026 }];
    const { result } = renderPrevious('2026-05');
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.status === 'ready' && result.current.statement.id).toBe('2026-04');
    expect(calls).toContain('/statements/2026-04');
  });

  it('janvier : le mois précédent est décembre de l’année d’avant', async () => {
    statements = [{ id: '2026-01', month: 1, year: 2026 }];
    const { result } = renderPrevious('2026-01');
    await waitFor(() => expect(result.current.status).toBe('none'));
    expect(result.current).toMatchObject({ month: 12, year: 2025 });
  });

  it('liste des relevés en échec : statut « list-error » (on ne sait pas si le mois existe), aucune requête vers lui', async () => {
    listFails = true;
    const { result } = renderPrevious('2026-05');
    await waitFor(() => expect(result.current.status).toBe('list-error'));
    expect(result.current).toMatchObject({ month: 4, year: 2026 });
    expect(calls).toEqual(['/statements']);
  });

  it('mois précédent listé mais illisible : statut « unreadable »', async () => {
    statements = [{ id: '2026-04', month: 4, year: 2026 }, { id: '2026-05', month: 5, year: 2026 }];
    previousFails = true;
    const { result } = renderPrevious('2026-05');
    await waitFor(() => expect(result.current.status).toBe('unreadable'));
    expect(result.current).toMatchObject({ month: 4, year: 2026 });
    expect(calls).toContain('/statements/2026-04');
  });
});
