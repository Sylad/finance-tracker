import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// WCAG 2.2 SC 1.4.3 : texte courant ≥ 4,5:1. Le jeton --fg-dim sert aux
// étiquettes et aux graduations des graphiques, posés sur les cartes
// (--surface) et sur les lignes survolées (--surface-2). Vérifié par calcul
// sur les valeurs HSL réelles de index.css (L21/t1), pas à l'œil.

const css = fs.readFileSync(path.resolve(__dirname, '../index.css'), 'utf8');

function token(name: string): [number, number, number] {
  const m = css.match(new RegExp(`--${name}:\\s*([\\d.]+)\\s+([\\d.]+)%\\s+([\\d.]+)%`));
  if (!m) throw new Error(`jeton --${name} introuvable`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function hslToRgb([h, s, l]: [number, number, number]): [number, number, number] {
  const S = s / 100;
  const L = l / 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = S * Math.min(L, 1 - L);
  const f = (n: number) => L - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)].map((v) => Math.round(v * 255)) as [number, number, number];
}

function luminance(rgb: [number, number, number]): number {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRgb(fg: [number, number, number], bg: [number, number, number]): number {
  const a = luminance(fg);
  const b = luminance(bg);
  const [hi, lo] = a > b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}

function contrast(fg: string, bg: string): number {
  return contrastRgb(hslToRgb(token(fg)), hslToRgb(token(bg)));
}

describe('contraste des jetons de texte (WCAG 1.4.3)', () => {
  it('reproduit le calcul de la revue : ancien fg-dim 220 10% 47% sur surface = 3,78:1', () => {
    expect(hslToRgb([220, 10, 47])).toEqual([108, 116, 132]);
    expect(hslToRgb(token('surface'))).toEqual([21, 24, 30]);
    expect(contrastRgb([108, 116, 132], [21, 24, 30])).toBeCloseTo(3.78, 2);
  });

  for (const bg of ['bg', 'surface', 'surface-2']) {
    it(`fg-dim sur ${bg} ≥ 4,5:1`, () => {
      expect(contrast('fg-dim', bg)).toBeGreaterThanOrEqual(4.5);
    });
    it(`fg-muted sur ${bg} ≥ 4,5:1`, () => {
      expect(contrast('fg-muted', bg)).toBeGreaterThanOrEqual(4.5);
    });
  }

  it('fg-dim reste plus discret que fg-muted (hiérarchie conservée)', () => {
    expect(contrast('fg-dim', 'surface')).toBeLessThan(contrast('fg-muted', 'surface'));
  });

  // Badges (.badge-*) : texte 12 px sur fond translucide bg-<ton>/15 posé sur
  // la carte (ou la ligne survolée). Le fond réel est le mélange alpha
  // composé — c'est lui qu'il faut mesurer (contre-revue prod L21/t10 : badge
  // bleu à 4,06:1).
  const composite = (fg: string, bg: string, alpha: number): [number, number, number] => {
    const f = hslToRgb(token(fg));
    const b = hslToRgb(token(bg));
    return f.map((v, i) => Math.round(alpha * v + (1 - alpha) * b[i])) as [number, number, number];
  };

  it('reproduit la mesure de la contre-revue : texte info sur info/15 composé sur surface = 4,06:1', () => {
    expect(contrastRgb(hslToRgb(token('info')), composite('info', 'surface', 0.15))).toBeCloseTo(4.06, 2);
  });

  const BADGES: Array<[string, string, string]> = [
    ['badge-info', 'info-fg', 'info'],
    ['badge-negative', 'negative-fg', 'negative'],
    ['badge-positive', 'positive', 'positive'],
    ['badge-warning', 'warning', 'warning'],
  ];
  for (const [badge, text, tone] of BADGES) {
    it(`${badge} utilise le jeton de texte ${text}`, () => {
      expect(css).toMatch(new RegExp(`@utility ${badge}\\s*\\{[^}]*bg-${tone}/15[^}]*text-${text}[\\s;]`));
    });
    for (const bg of ['surface', 'surface-2']) {
      it(`${badge} : texte ${text} sur ${tone}/15 composé sur ${bg} ≥ 4,5:1`, () => {
        expect(contrastRgb(hslToRgb(token(text)), composite(tone, bg, 0.15))).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  // L47 : pastille « nouveau » des Nouveautés — texte --bg sur fond --accent plein.
  it('pastille Nouveautés : texte bg sur accent plein ≥ 4,5:1', () => {
    expect(contrast('bg', 'accent')).toBeGreaterThanOrEqual(4.5);
  });
  // L47 (revue UX) : « Copie impossible » en negative-fg, posé sur la carte.
  for (const bg of ['surface', 'surface-2']) {
    it(`échec de copie : negative-fg sur ${bg} ≥ 4,5:1`, () => {
      expect(contrast('negative-fg', bg)).toBeGreaterThanOrEqual(4.5);
    });
  }
  it('pastille Nouveautés : la classe utilise bien bg-accent et text-bg', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../components/news-badge.tsx'), 'utf8');
    expect(src).toMatch(/bg-accent /);
    expect(src).toMatch(/text-bg['\s]/);
  });

  // L82 (revue UX L24, WCAG 1.4.11) : la bordure des champs .input doit se
  // distinguer à 3:1 du fond sur lequel le champ est posé. Le champ lui-même est
  // en --surface-2, posé sur --surface (carte) ou sur --surface-2 (ligne survolée).
  it('R1 — reproduit la mesure de la revue : ancienne bordure 222 14% 19% sur surface = 1,31:1', () => {
    expect(contrastRgb(hslToRgb([222, 14, 19]), hslToRgb(token('surface')))).toBeCloseTo(1.31, 2);
  });
  for (const bg of ['surface', 'surface-2']) {
    it(`R2 — bordure de champ (input-border) sur ${bg} ≥ 3:1`, () => {
      expect(contrast('input-border', bg)).toBeGreaterThanOrEqual(3);
    });
  }
  it('R3 — input-border : teinte 222, saturation 12 %, clarté ≥ 43 %', () => {
    const [h, s, l] = token('input-border');
    expect([h, s]).toEqual([222, 12]);
    expect(l).toBeGreaterThanOrEqual(43);
  });
  it('R4 — la classe .input utilise le jeton input-border, relié dans Tailwind', () => {
    expect(css).toMatch(/@utility input\s*\{[^}]*\bborder-input-border\b/);
    // Tailwind 4 (L194) : le jeton est relié dans le @theme de index.css, plus dans tailwind.config.ts.
    expect(css).toMatch(/--color-input-border:\s*hsl\(var\(--input-border\)\);/);
  });
  it('R5 — /budget et /loans (pages à formulaire) emploient la classe .input', () => {
    for (const f of ['routes/budget.tsx', 'routes/loans.tsx']) {
      expect(fs.readFileSync(path.resolve(__dirname, '..', f), 'utf8')).toMatch(/['"` ]input[ '"`]/);
    }
  });
  // L83 (UX de L82) : le menu déroulant du mois de /expenses portait border-border (1,31:1).
  it('R6 — aucun select / input / textarea de src ne garde border-border (ni border-border/…)', () => {
    const root = path.resolve(__dirname, '..');
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (/\.tsx$/.test(e.name) && !/\.test\.tsx$/.test(e.name)) {
          const src = fs.readFileSync(full, 'utf8');
          for (const m of src.matchAll(/<(select|textarea|input)\b[\s\S]*?(?:\/>|\n\s*>|[^=]>[ \t]*\n)/g)) {
            if (/\bborder-border\b/.test(m[0])) offenders.push(`${path.relative(root, full)} <${m[1]}>`);
          }
        }
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
  it('R7 — le menu déroulant du mois de /expenses emploie le jeton input-border', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../routes/expenses.tsx'), 'utf8');
    const select = /<select\b[\s\S]*?(?:\n\s*>|[^=]>[ \t]*\n)/.exec(src)?.[0] ?? '';
    expect(select).toMatch(/\bborder-input-border\b/);
  });
  // L135 (revue UX L32, WCAG 1.4.3) : bouton Reset de /loans et carte de crédit terminé.
  const loansSrc = fs.readFileSync(path.resolve(__dirname, '../routes/loans.tsx'), 'utf8');
  const resetButton = /<button\s+onClick=\{handleReset\}[\s\S]*?>/.exec(loansSrc)?.[0] ?? '';
  const closedSrc = fs.readFileSync(path.resolve(__dirname, '../components/loans/closed-card.tsx'), 'utf8');

  it('L135 R1 — reproduit la mesure de la revue : texte negative sur surface-2 (bouton Reset) = 4,36:1', () => {
    expect(contrast('negative', 'surface-2')).toBeCloseTo(4.36, 2);
  });
  it('L135 R2 — le texte du bouton Reset emploie negative-fg, sans retomber sur text-negative', () => {
    expect(resetButton).toMatch(/\btext-negative-fg\b/);
    expect(resetButton).not.toMatch(/(^|[\s:"])(hover:)?text-negative(?![-\w])/);
  });
  for (const state of ['repos', 'survol']) {
    it(`L135 R3 — Reset (${state}) : negative-fg ≥ 4,5:1 sur le fond réel du bouton`, () => {
      const base = hslToRgb(token('surface-2'));
      const alpha = state === 'survol' ? 0.1 : 0;
      const [h, s, l] = token('negative');
      const tint = hslToRgb([h, s, l]);
      const bg = tint.map((v, i) => Math.round(alpha * v + (1 - alpha) * base[i])) as [number, number, number];
      expect(contrastRgb(hslToRgb(token('negative-fg')), bg)).toBeGreaterThanOrEqual(4.5);
    });
  }
  it('L135 R4 — opacity-80 sur la carte entière (texte et fond fondus dans la page) fait tomber fg-dim sous 4,5:1', () => {
    const mix = (f: [number, number, number], b: [number, number, number]) =>
      f.map((v, i) => Math.round(0.8 * v + 0.2 * b[i])) as [number, number, number];
    const page = hslToRgb(token('bg'));
    const card = mix(hslToRgb(token('surface')), page);
    const text = mix(hslToRgb(token('fg-dim')), page);
    expect(contrastRgb(text, card)).toBeLessThan(4.5);
  });
  it('L135 R5 — la carte terminée n\'est plus atténuée par opacity et garde sa bordure rouge', () => {
    const root = /<div className="([^"]*)"/.exec(closedSrc)?.[1] ?? '';
    expect(root).not.toMatch(/\bopacity-/);
    expect(root).toMatch(/\bborder-l-negative\b/);
  });
  for (const t of ['fg-dim', 'fg-muted']) {
    it(`L135 R6 — carte terminée : ${t} plein sur surface ≥ 4,5:1`, () => {
      expect(closedSrc).toMatch(new RegExp(`text-${t}`));
      expect(contrast(t, 'surface')).toBeGreaterThanOrEqual(4.5);
    });
  }
});
