import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { DebitsComparison } from './previous-comparison';
import type { PreviousStatement } from '@/lib/previous-statement';
import type { MonthlyStatement } from '@/types/api';

// L203 : chaque cas de la ligne sous « Débits » dit sa cause et quoi faire, sans affirmer plus que
// ce qu'on sait ; les échecs se distinguent du cas normal (couleur d'avertissement, rôle status).
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, className }: { children: React.ReactNode; to: string; className?: string }) => (
    <a href={to} className={className}>{children}</a>
  ),
}));

function line(previous: PreviousStatement) {
  const { container } = render(<DebitsComparison debits={1600} previous={previous} />);
  return container.firstElementChild as HTMLElement | null;
}

describe('DebitsComparison (L203)', () => {
  it('mois précédent sans relevé : cas normal, dit comment obtenir la comparaison', () => {
    const el = line({ status: 'none', month: 4, year: 2026 })!;
    expect(el.textContent).toBe('Pas de relevé en avril 2026 : importe-le pour comparer les débits.');
    expect(screen.getByRole('link', { name: 'importe-le' }).getAttribute('href')).toBe('/upload');
    expect(el.className).toContain('text-fg-dim');
    expect(el.className).not.toContain('text-warning');
    expect(el.getAttribute('role')).toBeNull();
  });

  it('liste des relevés en échec : comparaison non chargée, recharger — jamais « illisible »', () => {
    const el = line({ status: 'list-error', month: 4, year: 2026 })!;
    expect(el.textContent).toBe('Comparaison avec avril 2026 non chargée : la liste des relevés n’a pas pu être lue. Recharge la page.');
    expect(el.textContent).not.toMatch(/illisible/);
    expect(el.className).toContain('text-warning');
    expect(el.getAttribute('role')).toBe('status');
  });

  it('relevé du mois précédent présent mais illisible : le réimporter', () => {
    const el = line({ status: 'unreadable', month: 8, year: 2025 })!;
    expect(el.textContent).toBe('Relevé d’août 2025 illisible : réimporte-le pour comparer les débits.');
    expect(screen.getByRole('link', { name: 'réimporte-le' }).getAttribute('href')).toBe('/upload');
    expect(el.className).toContain('text-warning');
    expect(el.getAttribute('role')).toBe('status');
  });

  it('en attente : rien', () => {
    expect(line({ status: 'pending' })).toBeNull();
  });

  it('relevé chargé : écart des débits (titre du mois inchangé)', () => {
    const prev = { month: 4, year: 2026, totalDebits: 1000 } as MonthlyStatement;
    const el = line({ status: 'ready', statement: prev })!;
    expect(el.textContent).toMatch(/^↑\+60% 600,00\s€ vs Avril 2026$/);
  });
});
