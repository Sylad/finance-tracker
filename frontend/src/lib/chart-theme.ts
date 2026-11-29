/**
 * Thème typographique des graphiques Recharts (L170).
 *
 * Graduations, légendes et infobulles de TOUS les graphiques lisent leur taille
 * ici, jamais un nombre en dur : 12 px minimum (revue UX L169 — WCAG 1.4.4 /
 * lisibilité au téléphone ; 12 px = `text-xs`, le plus petit corps de l'app).
 * `chart-theme.test.ts` refuse tout `fontSize` de graphique sous ce plancher.
 */
export const CHART_FONT_SIZE = 12;

/** Graduations d'axe (`<XAxis tick={chartTick} />`). */
export const chartTick = { fill: 'hsl(var(--fg-dim))', fontSize: CHART_FONT_SIZE } as const;

/** Graduations d'axe héritant de la couleur du texte parent (`currentColor`). */
export const chartTickCurrentColor = { fill: 'currentColor', fontSize: CHART_FONT_SIZE } as const;

/** Conteneur de `<Legend />` (`wrapperStyle`). */
export const chartLegendStyle = { fontSize: CHART_FONT_SIZE } as const;

/**
 * `itemSorter` de `<Legend />` qui garde l'ordre des séries dessinées (L193).
 * Recharts 3 trie la légende par nom (`itemSorter: 'value'` par défaut), Recharts 2
 * suivait l'ordre des séries ; `null` ne trie pas mais l'ordre peut alors varier
 * d'un rendu à l'autre. Une entrée inconnue passe en dernier.
 */
export function legendInSeriesOrder(dataKeys: readonly string[]) {
  return (item: { dataKey?: unknown }): number => {
    const i = dataKeys.indexOf(String(item.dataKey));
    return i === -1 ? dataKeys.length : i;
  };
}
