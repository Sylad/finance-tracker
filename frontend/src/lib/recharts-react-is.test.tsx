import { createRequire } from 'node:module';
import { Fragment, createElement, version } from 'react';
import { describe, expect, it } from 'vitest';

// L192 — Recharts 2 parcourt les enfants d'un graphique avec `react-is`
// (`isFragment`, util/ReactUtils). Il le prend dans SA dépendance (`^18`) :
// un `react-is` 18 ne reconnaît pas les éléments de React 19 (nouveau
// `$$typeof`), et un <></> autour de <Line>/<Bar> serait ignoré sans erreur.
// L'`overrides` de package.json aligne cette copie sur React ; ce test casse
// si l'override disparaît ou si React monte sans elle.
const fromRecharts = createRequire(require.resolve('recharts'));

describe('L192 — react-is de Recharts aligné sur React', () => {
  it('même version majeure que react', () => {
    const reactIs = fromRecharts('react-is/package.json') as { version: string };
    expect(reactIs.version.split('.')[0]).toBe(version.split('.')[0]);
  });

  it('reconnaît un fragment et un élément de cette version de React', () => {
    const reactIs = fromRecharts('react-is') as {
      isFragment: (x: unknown) => boolean;
      isElement: (x: unknown) => boolean;
    };
    expect(reactIs.isFragment(createElement(Fragment))).toBe(true);
    expect(reactIs.isElement(createElement('g'))).toBe(true);
  });
});
