import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AccountHolderNotice, HolderToReviewMark, holderLabel } from './account-holder-notice';
import { api } from '@/lib/api';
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

  it('adresse écartée sans historique : « inconnu », et l’on peut ignorer', () => {
    renderNotice(stmt('Unknown', { read: '12 RUE DES LILAS', reason: 'implausible' }));
    expect(screen.getByRole('region')).toHaveTextContent('ressemble à une adresse ou à un organisme');
    expect(screen.getByRole('region')).toHaveTextContent('titulaire est affiché comme inconnu');
    expect(screen.getByRole('button', { name: 'C’est bien le titulaire' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ignorer' })).toBeInTheDocument();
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
    expect(await screen.findByRole('alert')).toHaveTextContent('Ton choix n’a pas été enregistré : Serveur injoignable');
    expect(screen.getByRole('region', { name: 'Titulaire à vérifier' })).toBeInTheDocument();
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
