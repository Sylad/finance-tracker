import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AccountHolderNotice, HolderToReviewMark, holderLabel } from './account-holder-notice';
import { api, ApiError } from '@/lib/api';
import type { AccountHolderReview, StatementWithHolderReview, SummaryWithHolderReview } from '@/types/account-holder';

const stmt = (accountHolder: string, review?: AccountHolderReview) =>
  ({ id: '2026-03', accountHolder, accountHolderReview: review }) as StatementWithHolderReview;

function renderNotice(s: StatementWithHolderReview) {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const tree = (x: StatementWithHolderReview) => (
    <QueryClientProvider client={qc}>
      <AccountHolderNotice statement={x} />
    </QueryClientProvider>
  );
  const r = render(tree(s));
  return { ...r, refetched: (x: StatementWithHolderReview) => r.rerender(tree(x)) };
}

afterEach(() => vi.restoreAllMocks());

describe('<AccountHolderNotice /> (L202, cas 1) — un nom lu écarté se voit', () => {
  it('rien à vérifier : rien n’est rendu', () => {
    const { container } = renderNotice(stmt('JEAN DUPONT'));
    expect(container).toBeEmptyDOMElement();
  });

  it('tiers écarté : nom lu, titulaire affiché et deux choix', () => {
    renderNotice(stmt('JEAN DUPONT', { read: 'CLAIRE MARTIN', reason: 'differs_from_history' }));
    const region = screen.getByRole('region', { name: 'Titulaire à vérifier' });
    expect(region).toHaveTextContent('« CLAIRE MARTIN »');
    expect(region).toHaveTextContent('« JEAN DUPONT » est affiché à la place');
    expect(screen.getByRole('button', { name: 'Valider le nouveau titulaire' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Garder le titulaire affiché' })).toBeInTheDocument();
  });

  it('adresse écartée sans historique : « inconnu », et ce que fait chaque bouton est dit avant le clic (revue UX M2)', () => {
    renderNotice(stmt('Unknown', { read: '12 RUE DES LILAS', reason: 'implausible' }));
    const region = screen.getByRole('region');
    expect(region).toHaveTextContent('ressemble à une adresse ou à un organisme');
    expect(region).toHaveTextContent('titulaire est affiché comme inconnu');
    expect(region).toHaveTextContent('Si c’est bien le nom du titulaire, valide-le');
    expect(region).toHaveTextContent('tu pourras revenir sur ce choix');
    expect(screen.getByRole('button', { name: 'C’est bien le titulaire' })).toBeInTheDocument();
    const leave = screen.getByRole('button', { name: 'Laisser le titulaire inconnu' });
    expect(leave).toHaveAccessibleDescription(expect.stringContaining('tu pourras revenir sur ce choix'));
    expect(screen.queryByRole('button', { name: 'Ignorer' })).toBeNull();
  });

  it('guillemets français avec espaces insécables (revue UX m3)', () => {
    renderNotice(stmt('JEAN DUPONT', { read: 'CLAIRE MARTIN', reason: 'differs_from_history' }));
    const text = screen.getByRole('region').textContent ?? '';
    expect(text).toContain('«\u00a0CLAIRE MARTIN\u00a0»');
    expect(text).toContain('«\u00a0JEAN DUPONT\u00a0»');
    expect(text).not.toMatch(/« | »/);
  });
});

describe('<AccountHolderNotice /> (L202, cas 4) — l’utilisateur valide un changement', () => {
  it('« Valider » envoie use-read et annonce le titulaire enregistré', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({
      statement: stmt('CLAIRE MARTIN'),
      updated: 2,
    });
    const { refetched } = renderNotice(stmt('JEAN DUPONT', { read: 'CLAIRE MARTIN', reason: 'differs_from_history' }));
    await userEvent.click(screen.getByRole('button', { name: 'Valider le nouveau titulaire' }));
    expect(post).toHaveBeenCalledWith('/statements/2026-03/account-holder', { decision: 'use-read' });
    refetched(stmt('CLAIRE MARTIN'));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('« CLAIRE MARTIN » est enregistré comme titulaire (2 relevés)'));
  });

  it('un échec se dit, sans retirer le signal', async () => {
    vi.spyOn(api, 'post').mockRejectedValue(new Error('Serveur injoignable'));
    renderNotice(stmt('JEAN DUPONT', { read: 'CLAIRE MARTIN', reason: 'differs_from_history' }));
    await userEvent.click(screen.getByRole('button', { name: 'Garder le titulaire affiché' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Ton choix n’a pas été enregistré.');
    expect(screen.getByRole('region', { name: 'Titulaire à vérifier' })).toBeInTheDocument();
  });

  it('le focus clavier va au message de confirmation après la décision (revue UX m2)', async () => {
    vi.spyOn(api, 'post').mockResolvedValue({ statement: stmt('CLAIRE MARTIN'), updated: 1 });
    const { refetched } = renderNotice(stmt('JEAN DUPONT', { read: 'CLAIRE MARTIN', reason: 'differs_from_history' }));
    await userEvent.click(screen.getByRole('button', { name: 'Valider le nouveau titulaire' }));
    refetched(stmt('CLAIRE MARTIN'));
    await waitFor(() => expect(screen.getByRole('status')).toHaveFocus());
  });

  it('le spinner d’envoi ne tourne que si le mouvement est permis (revue UX m5)', async () => {
    vi.spyOn(api, 'post').mockReturnValue(new Promise(() => {}));
    const { container } = renderNotice(stmt('JEAN DUPONT', { read: 'CLAIRE MARTIN', reason: 'differs_from_history' }));
    await userEvent.click(screen.getByRole('button', { name: 'Valider le nouveau titulaire' }));
    const spinner = await waitFor(() => {
      const el = container.querySelector('svg.lucide-loader-circle, svg.lucide-loader2');
      expect(el).not.toBeNull();
      return el as SVGElement;
    });
    expect(spinner.getAttribute('class')).toContain('motion-safe:animate-spin');
    expect(spinner.getAttribute('class')?.split(/\s+/)).not.toContain('animate-spin');
  });
});

describe('<AccountHolderNotice /> — échecs d’enregistrement en français, avec remède (revue UX M1, m4)', () => {
  const pendingStmt = () => stmt('JEAN DUPONT', { read: 'CLAIRE MARTIN', reason: 'differs_from_history' });
  const clickKeep = () => userEvent.click(screen.getByRole('button', { name: 'Garder le titulaire affiché' }));

  it('réseau coupé (« Failed to fetch ») : serveur injoignable, vérifier la connexion', async () => {
    vi.spyOn(api, 'post').mockRejectedValue(new TypeError('Failed to fetch'));
    renderNotice(pendingStmt());
    await clickKeep();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Ton choix n’a pas été enregistré. Le serveur est injoignable. Vérifie ta connexion et réessaie.');
    expect(alert).not.toHaveTextContent('Failed to fetch');
    expect(screen.getByRole('button', { name: 'Garder le titulaire affiché' })).toBeEnabled();
  });

  it('erreur 500 (« Internal server error ») : réessayer dans un instant', async () => {
    vi.spyOn(api, 'post').mockRejectedValue(new ApiError(500, 'Internal server error'));
    renderNotice(pendingStmt());
    await clickKeep();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Le serveur n’a pas pu l’enregistrer. Réessaie dans un instant.');
    expect(alert).not.toHaveTextContent('Internal server error');
  });

  it('409 (déjà tranché ailleurs) : boutons désactivés et rechargement proposé', async () => {
    vi.spyOn(api, 'post').mockRejectedValue(new ApiError(409, 'Titulaire du relevé 2026-03 déjà tranché'));
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    renderNotice(pendingStmt());
    await clickKeep();
    expect(await screen.findByRole('alert')).toHaveTextContent('déjà été tranché ailleurs');
    expect(screen.getByRole('alert')).not.toHaveTextContent('2026-03 déjà tranché');
    expect(screen.getByRole('button', { name: 'Valider le nouveau titulaire' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Garder le titulaire affiché' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Recharger le relevé' }));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['statements'] });
  });
});

describe('<AccountHolderNotice /> — « laisser de côté » est réversible (revue UX M2, m1)', () => {
  const kept = (accountHolder: string, read: string, reason: AccountHolderReview['reason']) =>
    stmt(accountHolder, { read, reason, dismissedAt: '2026-11-30T12:00:00.000Z' });

  it('titulaire inconnu : la confirmation dit « le titulaire reste inconnu », pas « affiché conservé »', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({ statement: kept('Unknown', '12 RUE DES LILAS', 'implausible'), updated: 1 });
    const { refetched } = renderNotice(stmt('Unknown', { read: '12 RUE DES LILAS', reason: 'implausible' }));
    await userEvent.click(screen.getByRole('button', { name: 'Laisser le titulaire inconnu' }));
    expect(post).toHaveBeenCalledWith('/statements/2026-03/account-holder', { decision: 'keep' });
    refetched(kept('Unknown', '12 RUE DES LILAS', 'implausible'));
    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('Le titulaire reste inconnu.');
    expect(status).not.toHaveTextContent('affiché conservé');
    await waitFor(() => expect(status).toHaveFocus());
  });

  it('un nom laissé de côté reste visible, sans alerte, et « Revenir sur ce choix » envoie reopen', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({ statement: stmt('Unknown'), updated: 1 });
    const { refetched } = renderNotice(kept('Unknown', '12 RUE DES LILAS', 'implausible'));
    expect(screen.queryByRole('region', { name: 'Titulaire à vérifier' })).toBeNull();
    const region = screen.getByRole('region', { name: 'Nom lu laissé de côté' });
    expect(region).toHaveTextContent('12 RUE DES LILAS');
    expect(region).toHaveTextContent('laisser le titulaire inconnu');
    await userEvent.click(screen.getByRole('button', { name: 'Revenir sur ce choix' }));
    expect(post).toHaveBeenCalledWith('/statements/2026-03/account-holder', { decision: 'reopen' });
    refetched(stmt('Unknown', { read: '12 RUE DES LILAS', reason: 'implausible' }));
    expect(await screen.findByRole('region', { name: 'Titulaire à vérifier' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('status')).toHaveFocus());
  });

  it('titulaire affiché gardé : le rappel le dit', () => {
    renderNotice(kept('JEAN DUPONT', 'CLAIRE MARTIN', 'differs_from_history'));
    expect(screen.getByRole('region', { name: 'Nom lu laissé de côté' })).toHaveTextContent('garder le titulaire affiché');
  });
});

describe('<HolderToReviewMark /> — marque de l’historique', () => {
  it('dit « titulaire à vérifier » quand un relevé attend une décision, rien sinon', () => {
    const { rerender, container } = render(<HolderToReviewMark summary={{ accountHolderToReview: true } as SummaryWithHolderReview} />);
    expect(screen.getByText('titulaire à vérifier')).toBeInTheDocument();
    rerender(<HolderToReviewMark summary={{ accountHolderToReview: false } as SummaryWithHolderReview} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('holderLabel', () => {
  it('« Unknown » ou vide se dit « Titulaire inconnu », un nom reste tel quel', () => {
    expect(holderLabel('Unknown')).toBe('Titulaire inconnu');
    expect(holderLabel('')).toBe('Titulaire inconnu');
    expect(holderLabel('JEAN DUPONT')).toBe('JEAN DUPONT');
  });
});
