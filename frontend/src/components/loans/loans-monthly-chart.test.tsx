import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import type { Loan } from '@/types/api';
import { LoansMonthlyChart } from './loans-monthly-chart';
import { chartSeriesNames } from './utils';
import { formatEURCompact } from '@/lib/utils';
import { monthAxisLabel, monthLabel } from '@/lib/month-label';

function monthKey(offset: number): string {
  const d = new Date(new Date().getFullYear(), new Date().getMonth() - offset, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function loan(id: string, name: string, creditor: string, amounts: number[]): Loan {
  return {
    id,
    name,
    creditor,
    occurrencesDetected: amounts.map((a, i) => ({ date: `${monthKey(i)}-05`, amount: -a, source: 'bank_statement' })),
  } as unknown as Loan;
}

const cofidisA = loan('a', 'Cofidis 4XCB Fnac', 'COFIDIS', [100, 100]);
const cofidisB = loan('b', 'Cofidis Prêt auto', 'COFIDIS', [250]);
const bnp = loan('c', 'BNP IMMOBILIER', 'BNP PARIBAS PERSONAL FINANCE', [1100]);

describe('Crédits — graphe des mensualités (L136, WCAG 1.4.1 / 1.1.1)', () => {
  it('R1 — chaque série porte le nom du crédit comme sur la carte, pas le créancier', () => {
    const noms = chartSeriesNames([cofidisA, cofidisB, bnp]);
    expect(noms.get('a')).toBe('Cofidis 4XCB Fnac');
    expect(noms.get('b')).toBe('Cofidis Prêt auto');
    expect(noms.get('c')).toBe('BNP IMMOBILIER');
  });

  it('R2 — deux crédits de même nom restent distincts sans la couleur', () => {
    const noms = chartSeriesNames([loan('x', 'COFIDIS', 'COFIDIS', [10]), loan('y', 'COFIDIS', 'COFIDIS', [20])]);
    expect(new Set(noms.values()).size).toBe(2);
    expect(noms.get('x')).toBe('COFIDIS (1)');
    expect(noms.get('y')).toBe('COFIDIS (2)');
  });

  it('R3 — le graphique est une image avec une alternative texte de synthèse', () => {
    render(<LoansMonthlyChart loans={[cofidisA, cofidisB, bnp]} />);
    const img = screen.getByRole('img');
    const label = img.getAttribute('aria-label') ?? '';
    expect(label).toContain('3 crédits');
    expect(label).toContain('12 derniers mois');
    expect(label).toContain('BNP IMMOBILIER');
  });

  it('R4 — un tableau masqué donne les montants par mois et par crédit', () => {
    render(<LoansMonthlyChart loans={[cofidisA, cofidisB, bnp]} />);
    const table = screen.getByRole('table', { name: /charge crédits/i });
    expect(within(table).getByRole('columnheader', { name: 'Cofidis Prêt auto' })).toBeTruthy();
    expect(within(table).getAllByRole('row')).toHaveLength(13);
    expect((table.textContent ?? '').replace(/\s/g, ' ')).toContain('1 100,00');
    expect(table.closest('[role="img"]')).toBeNull();
    expect(table.parentElement?.className).toContain('sr-only');
  });

  it('R6 — un mois sans relevé et sans mensualité s\'écrit « — » et se signale, jamais « 0,00 € »', () => {
    // relevés seulement pour le mois courant et le précédent : les autres mois sont hors relevés
    const couverts = new Set([monthKey(0), monthKey(1)]);
    render(<LoansMonthlyChart loans={[cofidisA]} statementMonths={couverts} />);
    const table = screen.getByRole('table', { name: /charge crédits/i });
    const rows = within(table).getAllByRole('row').slice(1);
    const cellules = rows.map((r) => within(r).getAllByRole('cell')[0].textContent);
    expect(cellules.filter((c) => c === '—')).toHaveLength(10);
    expect(cellules.some((c) => /^0,00/.test(c ?? ''))).toBe(false);
    expect(within(rows[0]).getByRole('rowheader').textContent).toContain('sans relevé');
    expect(within(rows[11]).getByRole('rowheader').textContent).not.toContain('sans relevé');
    expect(screen.getByRole('img').getAttribute('aria-label')).toContain('10 mois sans relevé');
  });

  it('R9 — la mention des mois sans relevé est visible (hors tableau masqué et hors image)', () => {
    const couverts = new Set([monthKey(0), monthKey(1)]);
    render(<LoansMonthlyChart loans={[cofidisA]} statementMonths={couverts} />);
    const note = screen.getByTestId('loans-chart-uncovered-note');
    expect(note.textContent).toContain('10 mois sans relevé');
    expect(note.textContent).toContain('inconnu');
    expect(note.closest('.sr-only')).toBeNull();
    expect(note.closest('[role="img"]')).toBeNull();
  });

  it('R9 — aucune mention visible quand tous les mois ont un relevé ou que les relevés ne sont pas chargés', () => {
    const couverts = new Set(Array.from({ length: 12 }, (_, i) => monthKey(i)));
    const { unmount } = render(<LoansMonthlyChart loans={[cofidisA]} statementMonths={couverts} />);
    expect(screen.queryByTestId('loans-chart-uncovered-note')).toBeNull();
    unmount();
    render(<LoansMonthlyChart loans={[cofidisA]} />);
    expect(screen.queryByTestId('loans-chart-uncovered-note')).toBeNull();
  });

  it('R7 — un mois couvert par un relevé sans mensualité garde « 0,00 € »', () => {
    const couverts = new Set(Array.from({ length: 12 }, (_, i) => monthKey(i)));
    render(<LoansMonthlyChart loans={[cofidisB]} statementMonths={couverts} />);
    const table = screen.getByRole('table', { name: /charge crédits/i });
    expect((table.textContent ?? '').replace(/\s/g, ' ')).toContain('0,00');
    expect(table.textContent).not.toContain('—');
  });

  it('R8 — tant que les relevés ne sont pas chargés, aucun mois n\'est signalé', () => {
    render(<LoansMonthlyChart loans={[cofidisA]} />);
    const table = screen.getByRole('table', { name: /charge crédits/i });
    expect(table.textContent).not.toContain('sans relevé');
  });

  it('R5 — l\'axe Y s\'écrit en fr-FR : « 1 100 € »', () => {
    expect(formatEURCompact(1100).replace(/\s/g, ' ')).toBe('1 100 €');
  });
});

// jsdom ne mesure rien : le graphique reçoit une taille fixe pour que recharts
// rende ses enfants. L'infobulle est remplacée par un relais qui garde les
// propriétés que le graphique lui passe (recharts la reconnaît à son
// displayName) : son labelFormatter est ainsi appelé tel que l'écran l'appelle.
const tooltipProps = vi.hoisted(() => ({ last: null as null | Record<string, unknown> }));
vi.mock('recharts', async (orig) => {
  const m = await orig<typeof import('recharts')>();
  const { cloneElement } = await import('react');
  const Tooltip = (props: Record<string, unknown>) => {
    tooltipProps.last = props;
    return null;
  };
  Tooltip.displayName = 'Tooltip';
  return {
    ...m,
    ResponsiveContainer: ({ children }: { children: React.ReactElement }) =>
      cloneElement(children, { width: 800, height: 288 } as Record<string, unknown>),
    Tooltip,
  };
});

describe('L182 — une seule forme de mois hors de l’axe', () => {
  it('note visible et tableau écrivent « juillet 2026 », jamais la forme d’axe', () => {
    const couverts = new Set([monthKey(0), monthKey(1)]);
    render(<LoansMonthlyChart loans={[cofidisA]} statementMonths={couverts} />);
    const note = screen.getByTestId('loans-chart-uncovered-note').textContent ?? '';
    expect(note).toContain(monthLabel(monthKey(11)));
    expect(note).not.toContain(monthAxisLabel(monthKey(11)));
    const table = screen.getByRole('table', { name: /charge crédits/i });
    const heads = within(table).getAllByRole('rowheader').map((h) => h.textContent ?? '');
    expect(heads).toHaveLength(12);
    heads.forEach((h, i) => expect(h.startsWith(monthLabel(monthKey(11 - i)))).toBe(true));
  });

  it('l’infobulle titre le mois en « juillet 2026 », pas en forme d’axe', () => {
    tooltipProps.last = null;
    render(<LoansMonthlyChart loans={[cofidisA]} />);
    expect(tooltipProps.last).not.toBeNull();
    const labelFormatter = tooltipProps.last!.labelFormatter as (label: string, payload: unknown[]) => unknown;
    expect(typeof labelFormatter).toBe('function');
    for (const m of [monthKey(0), monthKey(5), monthKey(11)]) {
      expect(labelFormatter(m, [])).toBe(monthLabel(m));
      expect(labelFormatter(m, [])).not.toBe(monthAxisLabel(m));
    }
  });
});

describe('L193 — légende dans l’ordre des séries (comme Recharts 2), pas par nom', () => {
  it('« Zeta » dessiné en premier reste premier dans la légende', async () => {
    const zeta = loan('z', 'Zeta', 'ZETA', [100]);
    const alpha = loan('al', 'Alpha', 'ALPHA', [200]);
    const { container } = render(<LoansMonthlyChart loans={[zeta, alpha]} />);
    await screen.findAllByText('Alpha');
    const items = [...container.querySelectorAll('.recharts-legend-item-text')].map((e) => e.textContent);
    expect(items).toEqual(['Zeta', 'Alpha']);
  });
});
