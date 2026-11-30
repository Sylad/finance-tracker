// L199 (suite de la revue de L194) — « Relevés récents » espace ses lignes par `gap`, jamais par
// `space-y-*` / `divide-y-*` : en Tailwind 4 ceux-ci posent la marge (ou la bordure) SOUS chaque
// enfant sauf le dernier du DOM. Au téléphone, les relevés 4 et 5 sont masqués en CSS ; le 3e,
// dernier visible, gardait alors 4 px de marge sous lui. jsdom n'a pas de mise en page : on
// vérifie que l'espacement vient du seul conteneur flex et que les lignes n'en portent aucun.
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { RecentStatements } from './recent-statements';
import type { StatementSummary } from '@/types/api';

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, className }: { children: React.ReactNode; className?: string }) => (
    <a href="#" className={className}>{children}</a>
  ),
}));

const summary = (month: number): StatementSummary => ({
  id: `2026-${String(month).padStart(2, '0')}`, month, year: 2026, uploadedAt: '2026-10-09T00:00:00Z',
  bankName: 'Banque fictive', accountHolder: 'Démo', currency: 'EUR', openingBalance: 0,
  closingBalance: 1000, totalCredits: 0, totalDebits: 0, healthScore: 70, trend: 'stable',
  transactionCount: 12,
} as StatementSummary);

const cls = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);

function rows(): HTMLElement[] {
  render(<RecentStatements summaries={[1, 2, 3, 4, 5, 6].map(summary)} />);
  return screen.getAllByText(/transactions/).map((t) => t.closest('a') as HTMLElement);
}

describe('<RecentStatements /> — espacement des lignes (L194, L199)', () => {
  it('5 lignes au plus ; au téléphone les 4e et 5e sont masquées, visibles dès md', () => {
    const r = rows();
    expect(r).toHaveLength(5);
    r.slice(0, 3).forEach((a) => expect(cls(a)).toContain('flex'));
    r.slice(0, 3).forEach((a) => expect(cls(a)).not.toContain('hidden'));
    r.slice(3).forEach((a) => expect(cls(a)).toEqual(expect.arrayContaining(['hidden', 'md:flex'])));
  });

  it('l’espacement vient du conteneur (flex colonne + gap), sans space-y ni divide-y', () => {
    const list = rows()[0].parentElement as HTMLElement;
    expect(cls(list)).toEqual(expect.arrayContaining(['flex', 'flex-col', 'gap-1']));
    expect(cls(list).filter((c) => /^(space-y|divide-y)(-|$)/.test(c))).toEqual([]);
  });

  it('aucune ligne ne porte de marge verticale (sinon le dernier relevé visible en garderait une)', () => {
    for (const a of rows()) {
      expect(cls(a).filter((c) => /^-?(m|my|mt|mb)-/.test(c.replace(/^\w+:/, '')))).toEqual([]);
    }
  });
});
