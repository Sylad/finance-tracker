// L194 — la mesure de boîte lit le thème Tailwind 4 (theme.css + @theme de index.css) : mêmes
// valeurs qu'en v3 pour les classes que mesurent les tests de cibles (L174).
import { describe, expect, it } from 'vitest';
import { tailwindBox } from './tailwind-box';

function el(cls: string, text = 'x'): HTMLElement {
  const e = document.createElement('button');
  e.className = cls;
  e.textContent = text;
  return e;
}

describe('tailwindBox (thème v4)', () => {
  it('espacement : h-6 = 24 px, p-1 = 4 px, px = 1 px, -my-1 = −4 px', () => {
    expect(tailwindBox(el('text-xs h-6 w-6')).height).toBe(24);
    const b = tailwindBox(el('text-xs p-1 -my-1 py-px'));
    expect(b.height).toBe(16 + 2);
    expect(b.layoutHeight).toBe(18 - 8);
  });

  it('hauteur de ligne : text-xs 16, text-sm 20, text-base 24, text-lg 28, text-xl 28', () => {
    expect(['xs', 'sm', 'base', 'lg', 'xl'].map((s) => tailwindBox(el(`text-${s}`)).height)).toEqual([16, 20, 24, 28, 28]);
  });

  it('refuse une valeur qui n’est pas un multiple de 0,25 ou arbitraire', () => {
    expect(() => tailwindBox(el('text-xs h-[13px]'))).toThrow();
    expect(() => tailwindBox(el('text-xs h-1.3'))).toThrow();
  });
});
