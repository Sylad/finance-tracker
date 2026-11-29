import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ForecastPage } from './forecast';
import { forecastMonthStatus } from './forecast-chart';

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children, ...rest }: { to: string; children: React.ReactNode }) => <a href={to} {...rest}>{children}</a>,
}));

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

// jsdom n'a pas de mise en page : Recharts n'y dessine rien, on isole la page.
vi.mock('recharts', () => {
  const Nop = () => null;
  return {
    ComposedChart: Nop, Bar: Nop, Line: Nop, XAxis: Nop, YAxis: Nop, Tooltip: Nop, ReferenceLine: Nop,
    DefaultZIndexes: { bar: 300 },
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  };
});

const occ = { declarationId: 'd1', label: 'Salaire', type: 'income', amountSigned: 100, matched: false };
const month = (m: string, occurrences: unknown[] = [occ]) => ({ month: m, income: 100, expense: 50, net: 50, occurrences });
const pending = vi.hoisted(() => ({ release: null as null | (() => void) }));
const get = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', () => ({
  ApiError: class extends Error { status = 0; },
  api: { get, post: vi.fn() },
}));
get.mockImplementation((url: string) => {
  if (url.includes('months=6')) {
    return new Promise((resolve) => {
      pending.release = () => resolve(Array.from({ length: 6 }, (_, i) => month(`2026-1${i}`)));
    });
  }
  return Promise.resolve(Array.from({ length: 12 }, (_, i) => month(`2026-${i}`)));
});

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ForecastPage />
    </QueryClientProvider>,
  );
}

describe('Prévisions — sélecteur 3/6/12 mois (L88)', () => {
  it('R1 — chaque bouton expose aria-pressed ; 12 mois est pressé au départ', async () => {
    renderPage();
    const b12 = await screen.findByRole('button', { name: '12 mois' });
    expect(b12.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: '3 mois' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('button', { name: '6 mois' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('R2 — le changement d\'horizon demande ?months= au backend', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '6 mois' }));
    await waitFor(() => expect(get).toHaveBeenCalledWith('/forecast?months=6'));
  });

  it('R3 — pendant le rechargement, titre, sélecteur et focus restent en place', async () => {
    renderPage();
    const b6 = await screen.findByRole('button', { name: '6 mois' });
    b6.focus();
    fireEvent.click(b6);
    await waitFor(() => expect(pending.release).not.toBeNull());
    // la requête 6 mois est en cours : le sélecteur n'a pas été démonté
    expect(screen.getByRole('heading', { name: 'Prévisions' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '6 mois' })).toBe(b6);
    expect(document.activeElement).toBe(b6);
    expect(b6.getAttribute('aria-pressed')).toBe('true');
    pending.release!();
    await waitFor(() => expect(screen.getAllByText(/^2026-1\d$/).length).toBe(6));
    expect(document.activeElement).toBe(b6);
  });
});

describe('Prévisions — liseré de l\'horizon choisi (L103)', () => {
  it('R1 — seul l\'horizon pressé porte le liseré d\'accent (WCAG 1.4.11), et il suit le choix', async () => {
    renderPage();
    const b12 = await screen.findByRole('button', { name: '12 mois' });
    const b6 = screen.getByRole('button', { name: '6 mois' });
    expect(b12.className).toContain('ring-accent');
    expect(b6.className).not.toContain('ring-accent');
    fireEvent.click(b6);
    await waitFor(() => expect(screen.getByRole('button', { name: '6 mois' }).className).toContain('ring-accent'));
    expect(screen.getByRole('button', { name: '12 mois' }).className).not.toContain('ring-accent');
  });
});

describe('Prévisions — erreur et absence de déclaration (L89)', () => {
  const defaultImpl = get.getMockImplementation()!;

  it('R1 — une erreur API affiche ErrorState avec Réessayer, jamais « Pas de déclaration »', async () => {
    get.mockImplementation(() => Promise.reject(new Error('boom')));
    renderPage();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText(/Pas de déclaration/)).toBeNull();
    expect(screen.getByRole('heading', { name: 'Prévisions' })).toBeTruthy();
    get.mockImplementation(defaultImpl);
    fireEvent.click(screen.getByRole('button', { name: /Réessayer/ }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.getAllByText(/^2026-\d+$/).length).toBe(12);
  });

  it('R2 — des mois tous sans occurrence donnent l\'état vide avec lien vers Déclarations, sans carte à 0 €', async () => {
    get.mockImplementation(() => Promise.resolve(
      Array.from({ length: 12 }, (_, i) => ({ month: `2026-${i}`, income: 0, expense: 0, net: 0, occurrences: [] })),
    ));
    renderPage();
    expect(await screen.findByText(/Pas de déclaration/)).toBeTruthy();
    expect(screen.getByRole('link', { name: /Déclarations/ }).getAttribute('href')).toBe('/declarations');
    expect(screen.queryByText(/^2026-\d+$/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    get.mockImplementation(defaultImpl);
  });

  it('R3 — une liste vide donne le même état vide', async () => {
    get.mockImplementation(() => Promise.resolve([]));
    renderPage();
    expect(await screen.findByRole('link', { name: /Déclarations/ })).toBeTruthy();
    get.mockImplementation(defaultImpl);
  });

  it('R5 — horizon réduit vide : le sélecteur reste, le message est exact et 12 mois ramène la projection', async () => {
    get.mockImplementation((url: string) => Promise.resolve(
      url.includes('months=3')
        ? Array.from({ length: 3 }, (_, i) => ({ month: `2026-0${i}`, income: 0, expense: 0, net: 0, occurrences: [] }))
        : [month('2026-05')],
    ));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '3 mois' }));
    expect(await screen.findByText(/Aucune échéance sur les 3 prochains mois/)).toBeTruthy();
    expect(screen.queryByText(/Pas de déclaration/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '12 mois' }));
    expect(await screen.findByText('2026-05')).toBeTruthy();
    get.mockImplementation(defaultImpl);
  });

  it('R6 — un échec au changement d\'horizon garde le sélecteur et le focus, et 12 mois ramène la projection', async () => {
    get.mockImplementation((url: string) => (url.includes('months=3')
      ? Promise.reject(new Error('boom'))
      : Promise.resolve([month('2026-05')])));
    renderPage();
    const b3 = await screen.findByRole('button', { name: '3 mois' });
    b3.focus();
    fireEvent.click(b3);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: '3 mois' })).toBe(b3);
    expect(document.activeElement).toBe(b3);
    fireEvent.click(screen.getByRole('button', { name: '12 mois' }));
    expect(await screen.findByText('2026-05')).toBeTruthy();
    get.mockImplementation(defaultImpl);
  });

  it('R4 — un seul mois avec occurrence suffit à afficher la projection', async () => {
    get.mockImplementation(() => Promise.resolve([month('2026-01', []), month('2026-02')]));
    renderPage();
    expect(await screen.findByText('2026-02')).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Déclarations/ })).toBeNull();
    get.mockImplementation(defaultImpl);
  });
});

describe('Prévisions — passé, en cours, prévu en texte (L91)', () => {
  const defaultImpl = get.getMockImplementation()!;
  const ym = (offset: number) => {
    const d = new Date();
    d.setDate(1);
    d.setMonth(d.getMonth() + offset);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  };
  const withOccurrences = () => get.mockImplementation(() => Promise.resolve([
    month(ym(-1), [{ ...occ, label: 'Salaire', matched: true }]),
    month(ym(0), [
      { declarationId: 'd2', label: 'Prêt auto', type: 'loan', amountSigned: -300, matched: false },
      { declarationId: 'd3', label: 'Netflix', type: 'subscription', amountSigned: -13, matched: true },
    ]),
    month(ym(1), [{ declarationId: 'd4', label: 'Loyer', type: 'expense', amountSigned: -700, matched: false }]),
  ]));

  it('R1 — forecastMonthStatus : mois antérieur « Passé », courant « En cours », suivant « Prévu »', () => {
    const now = new Date(2026, 9, 21);
    expect(forecastMonthStatus('2026-09', now)).toBe('Passé');
    expect(forecastMonthStatus('2025-12', now)).toBe('Passé');
    expect(forecastMonthStatus('2026-10', now)).toBe('En cours');
    expect(forecastMonthStatus('2026-11', now)).toBe('Prévu');
    expect(forecastMonthStatus('2027-01', now)).toBe('Prévu');
  });

  it('R2 — chaque carte porte son état en texte, dans l\'ordre, à gauche du solde', async () => {
    withOccurrences();
    renderPage();
    await screen.findByText(ym(0));
    const card = (m: string) => screen.getByText(m).closest('.card') as HTMLElement;
    expect(within(card(ym(-1))).getByText('Passé')).toBeTruthy();
    expect(within(card(ym(0))).getByText('En cours')).toBeTruthy();
    expect(within(card(ym(1))).getByText('Prévu')).toBeTruthy();
    const header = screen.getByText(ym(0)).parentElement as HTMLElement;
    const status = within(header).getByText('En cours');
    const balance = header.querySelector('.badge') as HTMLElement;
    expect(status.compareDocumentPosition(balance) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(header.contains(status)).toBe(true);
    get.mockImplementation(defaultImpl);
  });

  it('R3 — le nom accessible de chaque ligne dit libellé, type et rapprochement', async () => {
    withOccurrences();
    renderPage();
    await screen.findByText(ym(0));
    expect(screen.getByRole('listitem', { name: 'Salaire, Revenu, rapproché' })).toBeTruthy();
    expect(screen.getByRole('listitem', { name: 'Prêt auto, Crédit, non rapproché' })).toBeTruthy();
    expect(screen.getByRole('listitem', { name: 'Netflix, Abonnement, rapproché' })).toBeTruthy();
    expect(screen.getByRole('listitem', { name: 'Loyer, Dépense, non rapproché' })).toBeTruthy();
    get.mockImplementation(defaultImpl);
  });

  it('R4 — la légende des pastilles et de l\'estompé est sous le titre, avant le graphe', async () => {
    withOccurrences();
    renderPage();
    const legend = await screen.findByRole('list', { name: 'Légende des lignes' });
    const items = within(legend).getAllByRole('listitem').map((li) => li.textContent);
    expect(items).toEqual(['Revenus', 'Crédits', 'Abonnements', 'Dépenses']);
    expect(legend.parentElement?.textContent).toContain('estompé = non rapproché');
    const title = screen.getByRole('heading', { name: 'Prévisions' });
    const chart = screen.getByText('Cash flow projeté');
    expect(title.compareDocumentPosition(legend) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(legend.compareDocumentPosition(chart) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    get.mockImplementation(defaultImpl);
  });
});
