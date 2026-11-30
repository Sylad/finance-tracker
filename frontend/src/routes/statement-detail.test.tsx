import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StatementDetailPage } from './statement.$id';
import { pageTitleDetailStore } from '@/components/layout/page-title';

const COMMENT = 'Ce mois-ci le solde progresse malgré un loyer élevé, les dépenses courantes restent stables et la trajectoire de l’épargne est positive sur la période.';
const tx = (id: string, amount: number, category: string, description: string) => ({
  id, date: '2025-09-0' + id, description, normalizedDescription: description, amount, category,
  subcategory: category, isRecurring: false,
});
const statement = {
  id: '2025-09', month: 9, year: 2025, bankName: 'LBP', accountHolder: 'Démo', currency: 'EUR',
  openingBalance: 500, closingBalance: 900, totalCredits: 2000, totalDebits: 1600,
  transactions: [
    tx('1', 2000, 'income', 'SALAIRE'),
    tx('2', -800, 'housing', 'LOYER'),
    tx('3', -50, 'other', 'DIVERS'),
  ],
  healthScore: { total: 72, breakdown: {}, trend: 'stable', claudeComment: COMMENT },
  recurringCredits: [],
  analysisNarrative: 'Analyse du mois.',
};

let current: typeof statement = statement;
// L203 : le mois précédent (2025-08) n'existe que s'il figure dans la liste des relevés.
const previous = {
  ...statement, id: '2025-08', month: 8, year: 2025, totalDebits: 1000,
  transactions: [tx('4', -1000, 'housing', 'LOYER')],
};
let listed: string[] = ['2025-09'];
let listFails = false;
let previousFails = false;
const statementCalls: string[] = [];

vi.mock('@tanstack/react-router', () => ({
  useParams: () => ({ id: '2025-09' }),
  useNavigate: () => () => {},
  Link: ({ children, className }: { children: React.ReactNode; className?: string }) => <a href="#" className={className}>{children}</a>,
}));
vi.mock('@/lib/queries', () => ({
  useStatement: (id?: string) => {
    if (id) statementCalls.push(id);
    if (id === '2025-08' && previousFails) return { isLoading: false, isError: true, data: undefined };
    const data = id === '2025-09' ? current : id === '2025-08' && listed.includes(id) ? previous : undefined;
    return { isLoading: false, isError: false, data };
  },
  useStatements: () => (listFails ? { isError: true, data: undefined } : { isError: false, data: listed.map((id) => ({ id })) }),
  useDeleteStatement: () => ({ mutateAsync: async () => {}, isPending: false }),
  useReanalyzeStatement: () => ({ mutateAsync: async () => {}, isPending: false, isError: false }),
}));
vi.mock('@/lib/account-holder-queries', () => ({
  useDecideAccountHolder: () => ({ mutate: () => {}, isPending: false, isError: false }),
  useReloadStatements: () => () => {},
}));
vi.mock('@/lib/api', () => ({ api: { get: async () => ({ anomalies: [{ type: 'duplicate', severity: 'info', title: 'Doublon', detail: 'x', transactionIds: [] }] }) } }));
vi.mock('recharts', () => ({
  PieChart: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  // Le camembert rendu porte l'ordre de tabulation que recharts donnerait à son <g> racine (rootTabIndex, 0 par défaut).
  Pie: ({ rootTabIndex = 0 }: { rootTabIndex?: number }) => <svg data-testid="camembert" tabIndex={rootTabIndex} />,
  Cell: () => null, Tooltip: () => null,
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

// jsdom n'a pas matchMedia : `wide` simule un viewport au-dessus (true) ou en dessous (false) de lg.
function mockViewport(wide: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: wide, media: query, addEventListener: () => {}, removeEventListener: () => {},
  }));
}

async function renderPage() {
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <StatementDetailPage />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { level: 2, name: /Anomalies/ });
  return view;
}

describe('StatementDetailPage — accessibilité et lisibilité (L23)', () => {
  afterEach(() => { current = statement; vi.unstubAllGlobals(); });

  it('un relevé sans transaction ne laisse pas de titre « Qualité de la catégorisation » vide', async () => {
    current = { ...statement, transactions: [] };
    await renderPage();
    expect(screen.queryByRole('heading', { level: 2, name: 'Qualité de la catégorisation' })).toBeNull();
  });

  it('un relevé avec transactions garde ce titre', async () => {
    await renderPage();
    expect(screen.getByRole('heading', { level: 2, name: 'Qualité de la catégorisation' })).toBeTruthy();
  });

  it('t2 — au-dessus de lg la liste est focalisable, nommée, dans un cadre fixe', async () => {
    mockViewport(true);
    await renderPage();
    const list = screen.getByRole('list', { name: 'Transactions du relevé' });
    expect(list.getAttribute('tabindex')).toBe('0');
    expect(list.className).toMatch(/(^| )lg:overflow-auto( |$)/);
    expect(list.className).toMatch(/(^| )lg:max-h-\[min\(640px,\d+vh\)\]( |$)/);
    expect(list.className).not.toMatch(/(^| )(max-h-|overflow-auto)/);
  });

  it('t2 — sous lg la liste ne défile pas : pas d’arrêt de tabulation, mais toujours nommée', async () => {
    mockViewport(false);
    await renderPage();
    const list = screen.getByRole('list', { name: 'Transactions du relevé' });
    expect(list.hasAttribute('tabindex')).toBe(false);
    expect(list.className).not.toMatch(/(^| )(max-h-|overflow-auto)/);
  });

  it('t2 — sans matchMedia (jsdom) la liste est traitée comme étroite', async () => {
    await renderPage();
    const list = screen.getByRole('list', { name: 'Transactions du relevé' });
    expect(list.hasAttribute('tabindex')).toBe(false);
  });

  it('les quatre cartes du haut gardent chacune leur hauteur (pas d’étirement à la plus haute)', async () => {
    await renderPage();
    const grid = screen.getByRole('heading', { level: 2, name: 'Chiffres du mois' }).parentElement!;
    expect(grid.className).toMatch(/(^| )items-start( |$)/);
  });

  it('t3 — filtres et lignes de répartition portent aria-pressed, le compteur est un status', async () => {
    await renderPage();
    const group = screen.getByRole('group', { name: 'Sens des transactions' });
    const all = within(group).getByRole('button', { name: 'Tout' });
    const debit = within(group).getByRole('button', { name: 'Débit' });
    expect(all.getAttribute('aria-pressed')).toBe('true');
    expect(debit.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(debit);
    expect(all.getAttribute('aria-pressed')).toBe('false');
    expect(debit.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('status').textContent).toMatch(/2 \/ 3 transactions/);

    const cat = screen.getByRole('button', { name: /Logement.*800/ });
    expect(cat.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(cat);
    expect(cat.getAttribute('aria-pressed')).toBe('true');
  });

  it('t4 — chaque section porte un titre de niveau 2 et les transactions forment une liste', async () => {
    await renderPage();
    const names = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(names).toEqual([
      'Chiffres du mois', 'Qualité de la catégorisation', expect.stringMatching(/^Anomalies détectées/),
      'Répartition des dépenses', 'Transactions', 'Analyse Claude',
    ]);
    const list = screen.getByRole('list', { name: 'Transactions du relevé' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);
  });

  it('t6 — l’explication du score s’affiche en entier, sans coupe à trois lignes', async () => {
    await renderPage();
    const text = screen.getByText(COMMENT);
    expect(text.className).not.toMatch(/line-clamp/);
  });

  it('t7 — le champ Filtrer a un nom accessible indépendant de son texte d’aide', async () => {
    await renderPage();
    expect(screen.getByRole('textbox', { name: 'Filtrer les transactions' })).toBeTruthy();
  });
});

describe('StatementDetailPage — clavier et lecteur d’écran (L169)', () => {
  it('le camembert, doublé par la liste des catégories, est masqué aux lecteurs d’écran et hors tabulation', async () => {
    await renderPage();
    const pie = screen.getByTestId('camembert');
    expect(pie.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(pie.tabIndex).toBe(-1);
  });

  it('le retour « Historique » est une cible d’au moins 24 px (min-h-6)', async () => {
    await renderPage();
    expect(screen.getByRole('link', { name: /Historique/ }).className).toMatch(/(^| )min-h-6( |$)/);
  });
});

describe('StatementDetailPage — titre d’onglet (L173, WCAG 2.4.2)', () => {
  afterEach(() => { current = statement; pageTitleDetailStore.set(null); });

  it('nomme le relevé affiché (« Septembre 2025 »), pas seulement « Historique »', async () => {
    await renderPage();
    expect(pageTitleDetailStore.get()).toBe('Septembre 2025');
  });

  it('un relevé introuvable garde un titre explicite', async () => {
    current = undefined as unknown as typeof statement;
    render(
      <QueryClientProvider client={new QueryClient()}>
        <StatementDetailPage />
      </QueryClientProvider>,
    );
    await screen.findByText('Relevé introuvable');
    expect(pageTitleDetailStore.get()).toBe('Relevé introuvable');
  });

  it('quitter la page retire le nom du relevé', async () => {
    const view = await renderPage();
    view.unmount();
    expect(pageTitleDetailStore.get()).toBeNull();
  });
});

describe('StatementDetailPage — mois précédent (L203)', () => {
  afterEach(() => { listed = ['2025-09']; listFails = false; previousFails = false; statementCalls.length = 0; });
  const lineText = (text: string) => screen.getByText((_, el) => el?.tagName === 'DIV' && el.textContent === text);

  it('sans relevé le mois précédent : pas de requête vers lui, et l’écran dit qu’il n’y a pas de comparaison', async () => {
    await renderPage();
    expect(statementCalls).not.toContain('2025-08');
    expect(lineText('Pas de relevé en août 2025 : importe-le pour comparer les débits.')).toBeTruthy();
    // Aucune catégorie ne se dit « nouveau » faute de point de comparaison.
    expect(screen.queryByText('nouveau')).toBeNull();
    expect(screen.queryByText(/vs Août 2025/)).toBeNull();
  });

  it('avec le relevé du mois précédent : écart des débits et des catégories, sans la phrase', async () => {
    listed = ['2025-08', '2025-09'];
    await renderPage();
    expect(statementCalls).toContain('2025-08');
    expect(screen.getByText(/↑\+60% .*vs Août 2025/)).toBeTruthy();
    expect(screen.getByText('nouveau')).toBeTruthy();
    expect(screen.queryByText(/importe-le|illisible|non chargée/)).toBeNull();
  });

  it('liste des relevés en échec : la comparaison n’a pas pu être chargée, recharger (pas « illisible »)', async () => {
    listFails = true;
    await renderPage();
    expect(statementCalls).not.toContain('2025-08');
    const el = lineText('Comparaison avec août 2025 non chargée : la liste des relevés n’a pas pu être lue. Recharge la page.');
    expect(el.getAttribute('role')).toBe('status');
    expect(screen.queryByText(/illisible/)).toBeNull();
    expect(screen.queryByText('nouveau')).toBeNull();
  });

  it('relevé du mois précédent listé mais illisible : le réimporter', async () => {
    listed = ['2025-08', '2025-09'];
    previousFails = true;
    await renderPage();
    const el = lineText('Relevé d’août 2025 illisible : réimporte-le pour comparer les débits.');
    expect(el.getAttribute('role')).toBe('status');
    expect(screen.queryByText('nouveau')).toBeNull();
  });
});
