import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Fragment, createElement, version } from 'react';
import { describe, expect, it } from 'vitest';

// Recharts parcourt les enfants d'un graphique avec `react-is` (`isFragment`).
// Un `react-is` d'une autre majeure que React ne reconnaît pas ses éléments
// (nouveau `$$typeof`) : un <></> autour de <Line>/<Bar> serait ignoré sans
// erreur.
// - L192 (Recharts 2) : `react-is ^18` était une dépendance de Recharts, alignée
//   par un `overrides`.
// - L193 (Recharts 3) : `react-is` est une dépendance PAIR de Recharts ; elle est
//   déclarée dans nos `dependencies`, sur la même majeure que React, et
//   l'`overrides` a été retiré.
// Ce test casse si la copie que Recharts charge n'est plus alignée sur React.
const fromRecharts = createRequire(require.resolve('recharts'));
const pkg = JSON.parse(readFileSync(resolve(__dirname, '../../package.json'), 'utf8')) as {
  dependencies: Record<string, string>;
  peerDependencies?: Record<string, string>;
  overrides?: unknown;
};

describe('L193 — react-is de Recharts aligné sur React', () => {
  it('Recharts 3, react-is déclaré en dépendance directe, sans overrides', () => {
    expect(pkg.dependencies.recharts).toMatch(/^\^3\./);
    expect(pkg.dependencies['react-is']).toBeDefined();
    expect(pkg.overrides).toBeUndefined();
  });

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
