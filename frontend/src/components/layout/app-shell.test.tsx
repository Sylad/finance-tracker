// L40 — revue UX du gabarit commun : lien d'évitement, titre d'onglet par page, bandeau démo
// annoncé et utilisable au doigt, aucun texte de navigation sous 12 px.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRootRoute, createRouter, useRouterState } from '@tanstack/react-router';
import { AppShell } from './app-shell';
import { pageTitle, pageTitleDetailStore, usePageTitleDetail } from './page-title';

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => null })));
});
afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
  document.title = 'Finance Tracker';
});

async function renderShell(path = '/') {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <AppShell><p>contenu de la page</p></AppShell> }),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByText('contenu de la page');
  return router;
}

// Depuis @tanstack/react-router 1.170 (L168), navigate() ne se résout qu'une fois la nouvelle page
// RENDUE (accusé du Transitioner). Dans act(async), React retient ce rendu jusqu'à la sortie du
// bloc : y attendre navigate() s'interbloque (délai de 5 s dépassé). On lance donc la navigation
// dans act, puis on attend hors de act qu'elle soit rendue — même garantie qu'avant.
async function navigateTo(router: { navigate: (o: { to: never }) => Promise<void> }, to: string) {
  let rendered!: Promise<void>;
  await act(async () => { rendered = router.navigate({ to: to as never }); });
  await rendered;
}

describe('<AppShell /> (L40)', () => {
  it('R1 — un lien « Aller au contenu » est le premier élément focalisable et mène à <main id="contenu">', async () => {
    await renderShell('/health');
    const skip = screen.getByRole('link', { name: 'Aller au contenu' });
    expect(skip).toHaveAttribute('href', '#contenu');
    const focusables = [...document.querySelectorAll<HTMLElement>('a[href], button')];
    expect(focusables[0]).toBe(skip);
    const main = screen.getByRole('main');
    expect(main).toHaveAttribute('id', 'contenu');
    expect(main).toHaveAttribute('tabindex', '-1');
    fireEvent.click(skip);
    expect(document.activeElement).toBe(main);
  });

  it('R2 — le titre de l’onglet nomme la page courante, y compris après un changement de page', async () => {
    const router = await renderShell('/loans');
    expect(document.title).toBe('Crédits — Finance Tracker');
    await navigateTo(router, '/about');
    expect(document.title).toBe('À propos — Finance Tracker');
  });

  it('R2 — pageTitle : page principale, secondaire, sous-page, page inconnue', () => {
    expect(pageTitle('/')).toBe('Tableau de bord — Finance Tracker');
    expect(pageTitle('/plan')).toBe('Plan de travail — Finance Tracker');
    expect(pageTitle('/history/2026-03')).toBe('Historique — Finance Tracker');
    expect(pageTitle('/inconnue')).toBe('Page introuvable — Finance Tracker');
  });

  it('R2 (L169) — toute route du routeur a son titre : « Page introuvable » reste réservé au 404', async () => {
    const { router } = await import('@/router');
    const paths = Object.keys(router.routesByPath).filter((p) => !['/login', '/recurring'].includes(p));
    expect(paths.length).toBeGreaterThan(15);
    for (const p of paths) expect(pageTitle(p.replace('$id', '2026-03')), p).not.toMatch(/introuvable/);
  });

  it('R2 (L169) — un sous-chemin inconnu d’une page connue (/plan/x, /loans/x) est « Page introuvable », pas la page parente', async () => {
    expect(pageTitle('/plan/L12')).toBe('Page introuvable — Finance Tracker');
    expect(pageTitle('/loans/x')).toBe('Page introuvable — Finance Tracker');
    expect(pageTitle('/history/2026-03/x')).toBe('Page introuvable — Finance Tracker');
    expect(pageTitle('/history/')).toBe('Historique — Finance Tracker');
    // Toute page du routeur suivie d'un segment que le routeur ne connaît pas.
    const { router } = await import('@/router');
    const known = new Set(Object.keys(router.routesByPath));
    for (const p of known) {
      const sub = `${p === '/' ? '' : p.replace('$id', '2026-03')}/inconnu`;
      if (known.has(sub) || known.has(`${p}/$id`)) continue; // /history/<id> est une vraie page
      expect(pageTitle(sub), sub).toBe('Page introuvable — Finance Tracker');
    }
  });

  it('R3 — le bandeau démo (forcé) est annoncé en role=status', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => ({ forced: true, seeded: true, available: true }) })));
    await renderShell();
    const banner = await screen.findByRole('status');
    expect(banner).toHaveAttribute('data-demo-banner');
    expect(banner.textContent).toMatch(/Mode démo/);
  });

  it('R3 — hors démo forcée, « Quitter » est un bouton d’au moins 44 px (min-h-11)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => ({ forced: false, seeded: true, available: true }) })));
    sessionStorage.setItem('demoMode', 'true');
    await renderShell();
    const quit = await within(await screen.findByRole('status')).findByRole('button', { name: 'Quitter' });
    expect(quit.className).toMatch(/min-h-11/);
  });

  it('R4 — aucun texte de navigation sous 12 px dans la barre latérale et la barre du bas', async () => {
    await renderShell();
    const roots = [document.querySelector('aside'), document.querySelector('nav[aria-label="Navigation principale"]')] as HTMLElement[];
    for (const root of roots) {
      const small = [...root.querySelectorAll<HTMLElement>('[class*="text-[9px]"], [class*="text-[10px]"], [class*="text-[11px]"]')]
        .filter((el) => !el.hasAttribute('data-news-badge'));
      expect(small.map((e) => e.textContent)).toEqual([]);
    }
  });
});

describe('Titre d’onglet d’une page de détail (L173, WCAG 2.4.2)', () => {
  afterEach(() => { pageTitleDetailStore.set(null); });

  it('pageTitle : une sous-page nomme son objet devant sa page parente', () => {
    expect(pageTitle('/history/2026-10', 'Octobre 2026')).toBe('Octobre 2026 — Historique — Finance Tracker');
    expect(pageTitle('/history/x', 'Relevé introuvable')).toBe('Relevé introuvable — Historique — Finance Tracker');
    // Sans nom (chargement), le titre reste celui de la page parente.
    expect(pageTitle('/history/2026-10', null)).toBe('Historique — Finance Tracker');
  });

  it('pageTitle : un nom resté d’une page de détail ne s’applique jamais hors d’une sous-page', () => {
    expect(pageTitle('/loans', 'Octobre 2026')).toBe('Crédits — Finance Tracker');
    expect(pageTitle('/history', 'Octobre 2026')).toBe('Historique — Finance Tracker');
    expect(pageTitle('/inconnue', 'Octobre 2026')).toBe('Page introuvable — Finance Tracker');
  });

  it('le gabarit affiche le nom posé par la page, puis le retire en quittant la page', async () => {
    function Detail() { usePageTitleDetail('Octobre 2026'); return <p>contenu de la page</p>; }
    const router = createRouter({
      routeTree: createRootRoute({
        component: function Root() {
          const onDetail = useRouterState({ select: (st) => st.location.pathname.startsWith('/history/') });
          return <AppShell>{onDetail ? <Detail /> : <p>contenu de la page</p>}</AppShell>;
        },
      }),
      history: createMemoryHistory({ initialEntries: ['/history/2026-10'] }),
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await screen.findByText('contenu de la page');
    expect(document.title).toBe('Octobre 2026 — Historique — Finance Tracker');
    await navigateTo(router, '/loans');
    expect(document.title).toBe('Crédits — Finance Tracker');
    expect(pageTitleDetailStore.get()).toBeNull();
  });
});
