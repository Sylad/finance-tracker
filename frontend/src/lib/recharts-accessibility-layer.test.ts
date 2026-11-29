import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// L193 — Recharts 3 active `accessibilityLayer` par défaut : le <svg> de chaque
// graphique devient un arrêt de tabulation `role="application"` SANS nom, y compris
// dans les camemberts masqués aux lecteurs d'écran (aria-hidden, L169) — un
// élément focalisable sous aria-hidden (WCAG 4.1.2). Recharts 2 n'en posait aucun.
// Chaque graphique garde donc le comportement de la v2 : `accessibilityLayer={false}`.
// Une navigation clavier dans les graphiques serait un lot à part (nom, consigne).
const SRC = resolve(__dirname, '..');
const CHART = /<(LineChart|AreaChart|BarChart|PieChart|ComposedChart|ScatterChart|RadarChart|RadialBarChart|FunnelChart|Treemap|Sankey)\b([^>]*)/g;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.tsx$/.test(e.name) && !/\.test\.tsx$/.test(e.name) ? [p] : [];
  });
}

describe('L193 — graphiques Recharts sans accessibilityLayer', () => {
  const charts = sources(SRC).flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(CHART)].map((m) => ({ where: `${relative(SRC, file)} <${m[1]}>`, attrs: m[2] })),
  );

  it('le dépôt a bien des graphiques à vérifier', () => {
    expect(charts.length).toBeGreaterThanOrEqual(12);
  });

  it('chaque graphique déclare accessibilityLayer={false}', () => {
    const sans = charts.filter((c) => !/accessibilityLayer=\{false\}/.test(c.attrs)).map((c) => c.where);
    expect(sans).toEqual([]);
  });
});
