// L199 (suite de la revue de L194) — cn() passe par tailwind-merge, qui doit connaître les classes
// de Tailwind 4. tailwind-merge 2.x (fait pour Tailwind 3) lisait `bg-linear-to-*` comme une couleur
// de fond : un cn() qui ajoutait un fond (`bg-surface`) effaçait le dégradé sans erreur.
import { describe, expect, it } from 'vitest';
import { cn } from './utils';

const classes = (s: string) => s.split(/\s+/).filter(Boolean);

describe('cn() et les classes de Tailwind 4', () => {
  it('un fond ajouté après un dégradé garde le dégradé (bg-linear-to-* n’est pas une couleur)', () => {
    const out = classes(cn('bg-linear-to-r from-surface to-surface-2/40', 'bg-surface'));
    expect(out).toEqual(['bg-linear-to-r', 'from-surface', 'to-surface-2/40', 'bg-surface']);
  });

  it('deux sens de dégradé : le dernier l’emporte, les arrêts de couleur restent', () => {
    expect(classes(cn('bg-linear-to-t from-surface', 'bg-linear-to-r'))).toEqual(['from-surface', 'bg-linear-to-r']);
  });

  it('deux couleurs de fond : la dernière l’emporte (comportement inchangé)', () => {
    expect(cn('bg-surface-2', 'bg-surface')).toBe('bg-surface');
  });

  it('outline-hidden (v4) et outline-none règlent le même style de contour : le dernier l’emporte', () => {
    expect(cn('outline-hidden', 'outline-none')).toBe('outline-none');
    expect(cn('outline-none', 'outline-hidden')).toBe('outline-hidden');
  });

  it('outline-hidden et une épaisseur de contour coexistent', () => {
    expect(classes(cn('outline-hidden', 'outline-2'))).toEqual(['outline-hidden', 'outline-2']);
  });

  it('backdrop-blur-xs (v4) cède à un autre flou ; wrap-break-word coexiste avec break-all', () => {
    expect(cn('backdrop-blur-xs', 'backdrop-blur-sm')).toBe('backdrop-blur-sm');
    expect(classes(cn('wrap-break-word', 'break-all'))).toEqual(['wrap-break-word', 'break-all']);
  });
});
