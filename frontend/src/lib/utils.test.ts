import { describe, expect, it } from 'vitest';
import {
  formatEUR,
  formatEURCompact,
  formatMonth,
  formatMonthShort,
  monthInSentence,
  ofMonthInSentence,
  formatRatePercent,
  ratePercentInput,
  maskAccountNumber,
  slugify,
  prevMonthId,
} from './utils';

describe('formatEUR', () => {
  it('formats positive amounts in fr-FR with euro symbol', () => {
    // fr-FR currency uses NBSP-style separators; assert structurally instead
    // of by exact string to stay resilient across Node ICU builds.
    const out = formatEUR(1234.5);
    expect(out).toContain('1');
    expect(out).toContain('234');
    expect(out).toContain('50');
    expect(out).toContain('€');
  });

  it('does not prepend a + sign when signed=false (default)', () => {
    expect(formatEUR(42)).not.toMatch(/^\+/);
  });

  it('prepends + when signed=true and amount > 0', () => {
    expect(formatEUR(42, true)).toMatch(/^\+/);
  });

  it('does NOT prepend + for zero or negative amounts even when signed=true', () => {
    expect(formatEUR(0, true)).not.toMatch(/^\+/);
    expect(formatEUR(-12, true)).not.toMatch(/^\+/);
  });
});

describe('prevMonthId', () => {
  it('rewinds within the same year', () => {
    expect(prevMonthId('2026-05')).toBe('2026-04');
    expect(prevMonthId('2026-12')).toBe('2026-11');
  });

  it('crosses the year boundary (january -> previous december)', () => {
    expect(prevMonthId('2026-01')).toBe('2025-12');
  });

  it('returns null for malformed ids', () => {
    expect(prevMonthId('2026/05')).toBeNull();
    expect(prevMonthId('hello')).toBeNull();
    expect(prevMonthId('')).toBeNull();
  });
});

describe('formatMonth / formatMonthShort', () => {
  it('uses the canonical French names', () => {
    expect(formatMonth(1, 2026)).toBe('Janvier 2026');
    expect(formatMonth(8, 2026)).toBe('Août 2026');
    expect(formatMonth(12, 2026)).toBe('Décembre 2026');
  });

  // L203 : en milieu de phrase, le mois s'écrit en minuscule et « de » s'élide devant une voyelle.
  it('milieu de phrase : minuscule, et « d’ » devant avril, août, octobre', () => {
    expect(monthInSentence(4, 2026)).toBe('avril 2026');
    expect(monthInSentence(12, 2025)).toBe('décembre 2025');
    expect(ofMonthInSentence(4, 2026)).toBe('d’avril 2026');
    expect(ofMonthInSentence(8, 2025)).toBe('d’août 2025');
    expect(ofMonthInSentence(10, 2026)).toBe('d’octobre 2026');
    expect(ofMonthInSentence(5, 2026)).toBe('de mai 2026');
    expect(ofMonthInSentence(1, 2026)).toBe('de janvier 2026');
    // formatMonth reste la forme des titres.
    expect(formatMonth(4, 2026)).toBe('Avril 2026');
  });

  it('shortens names and uses 2-digit year', () => {
    expect(formatMonthShort(1, 2026)).toBe('Jan 26');
    expect(formatMonthShort(8, 2026)).toBe('Aoû 26');
  });
});

describe('maskAccountNumber', () => {
  it('returns empty string for null/undefined/empty', () => {
    expect(maskAccountNumber(null)).toBe('');
    expect(maskAccountNumber(undefined)).toBe('');
    expect(maskAccountNumber('')).toBe('');
  });

  it('returns the cleaned number when it is short (<= 4 chars)', () => {
    expect(maskAccountNumber('1 2 3')).toBe('123');
    expect(maskAccountNumber('1234')).toBe('1234');
  });

  it('masks all but the last 4 digits and strips whitespace', () => {
    expect(maskAccountNumber('1234 5678 9012 3456')).toBe('••••3456');
  });
});

describe('formatEURCompact (graduations des axes, L21/t5)', () => {
  const norm = (s: string) => s.replace(/[  ]/g, ' ');

  it('reste en euros entiers sous 10 000 € (pas de « 1 k » ambigu)', () => {
    expect(norm(formatEURCompact(0))).toBe('0 €');
    expect(norm(formatEURCompact(500))).toBe('500 €');
    expect(norm(formatEURCompact(1500))).toBe('1 500 €');
    expect(norm(formatEURCompact(9999))).toBe('9 999 €');
  });

  it('abrège en fr-FR (k €, M €) à partir de 10 000 €', () => {
    expect(norm(formatEURCompact(10_000))).toBe('10 k €');
    expect(norm(formatEURCompact(12_500))).toBe('12,5 k €');
    expect(norm(formatEURCompact(2_000_000))).toBe('2 M €');
  });

  it('garde le signe des montants négatifs', () => {
    expect(norm(formatEURCompact(-246165))).toMatch(/^-246,17 k €$/);
  });

  it.each([
    [[0, 500, 1000, 1500, 2000]],
    [[0, 450, 900, 1350, 1800]],
    [[1100, 1200, 1300, 1400, 1500]],
    [[0, 750, 1500, 2250, 3000]],
    [[1440, 1445, 1450, 1455, 1460]],
    [[10_000, 12_500, 15_000, 17_500, 20_000]],
    [[-250_000, -200_000, -150_000, 0]],
  ])('graduations entières « rondes » de Recharts (allowDecimals=false) : pas de doublon pour %j', (ticks) => {
    const labels = ticks.map(formatEURCompact);
    expect(new Set(labels).size).toBe(ticks.length);
  });
});

describe('slugify', () => {
  it('minuscules sans accents, ponctuation → un espace (miroir du backend common/text)', () => {
    expect(slugify('Prêt-Été  (CA) ')).toBe('pret ete ca');
  });
});

describe('taux d\'intérêt (L121)', () => {
  it('R1 — formatRatePercent affiche en fr-FR, virgule et espace avant %', () => {
    expect(formatRatePercent(0.02).replace(/\s/g, ' ')).toBe('2,00 %');
    expect(formatRatePercent(0.0175).replace(/\s/g, ' ')).toBe('1,75 %');
    expect(formatRatePercent(0.015).replace(/\s/g, ' ')).toBe('1,50 %');
  });

  it('R2 — ratePercentInput efface les décimales parasites du × 100', () => {
    expect(ratePercentInput(0.017)).toBe(1.7);
    expect(ratePercentInput(0.0175)).toBe(1.75);
    expect(ratePercentInput(0.022)).toBe(2.2);
    expect(ratePercentInput(0.015)).toBe(1.5);
  });
});
