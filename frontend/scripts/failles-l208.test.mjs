// @vitest-environment node
// L208 — scénario de la revue du 30-12 : le lead ouvre docs/securite/2026-12-30-failles-connues-L208.md
// pour clore les hautes de Dependabot ; chaque alerte doit y être rapprochée de son avis GHSA, du
// paquet verrouillé et de la version corrigée, sans qu'il ait à refaire le rapprochement.
//
// Sources des données (rien d'inventé) :
// - alertes : sortie relevée par la revue de L208 (2026-12-30) pour
//   gh api "repos/<dépôt>/dependabot/alerts?per_page=5" (numéro, état, paquet, gravité, version corrigée) ;
// - avis : https://api.github.com/advisories/<GHSA>, lus le 2026-12-30 (gravité, version corrigée).
//   L'avis d'une alerte n'a pas été lu sur l'alerte (pas de `gh` ici) : c'est le seul avis du paquet
//   qui a cette gravité ET cette version corrigée.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const DOC = 'docs/securite/2026-12-30-failles-connues-L208.md';
const LOCKS = ['package-lock.json', 'backend/package-lock.json', 'frontend/package-lock.json'];

const ALERTES = [
  { numero: 110, etat: 'open', paquet: 'cross-spawn', ghsa: 'GHSA-m6qr-m48x-3xhh', corrigee: '7.1.0' },
  { numero: 111, etat: 'open', paquet: 'cross-spawn', ghsa: 'GHSA-w3gc-668g-rf8f', corrigee: '7.1.1' },
  { numero: 112, etat: 'auto_dismissed', paquet: 'parse5', ghsa: 'GHSA-wp8c-jm64-5g84', corrigee: '8.1.1' },
];

/** Versions verrouillées d'un paquet, tous lockfiles et toutes profondeurs confondus. */
const verrouillees = (paquet) =>
  LOCKS.flatMap((lock) =>
    Object.entries(JSON.parse(readFileSync(repo + lock, 'utf8')).packages)
      .filter(([chemin]) => chemin === `node_modules/${paquet}` || chemin.endsWith(`/node_modules/${paquet}`))
      .map(([, entree]) => entree.version),
  );

const auMoins = (version, seuil) => {
  const [a, b] = [version, seuil].map((v) => v.split('.').map(Number));
  const i = a.findIndex((n, k) => n !== b[k]);
  return i === -1 || a[i] > b[i];
};

/** Lignes du tableau des alertes : cellules d'une ligne « | <numéro> | … | », par colonne. */
const lignes = () =>
  readFileSync(repo + DOC, 'utf8')
    .split('\n')
    .filter((l) => /^\| \d+ \|/.test(l))
    .map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));

describe('L208 — alertes Dependabot rapprochées des lockfiles', () => {
  it('auMoins compare des versions, des deux côtés du seuil', () => {
    expect(auMoins('7.1.2', '7.1.1')).toBe(true);
    expect(auMoins('7.1.1', '7.1.1')).toBe(true);
    expect(auMoins('7.0.6', '7.1.0')).toBe(false);
    expect(auMoins('7.10.0', '7.9.0')).toBe(true);
  });

  it.each(ALERTES.filter((a) => a.etat === 'open'))(
    'alerte ouverte $numero ($paquet) : toute version verrouillée ≥ $corrigee',
    ({ paquet, corrigee }) => {
      const versions = verrouillees(paquet);
      expect(versions.length).toBeGreaterThan(0);
      expect(versions.filter((v) => !auMoins(v, corrigee))).toEqual([]);
    },
  );

  it("alerte 112 (parse5, écartée par Dependabot) : toujours sous la version corrigée, donc justifiée et non « corrigée »", () => {
    const versions = verrouillees('parse5');
    expect(versions).toEqual(['7.3.0']);
    expect(versions.some((v) => auMoins(v, '8.1.1'))).toBe(false);
  });

  it('le document a une ligne par alerte : numéro, état, paquet, avis, version corrigée, version verrouillée, suite', () => {
    const parNumero = new Map(lignes().map((c) => [Number(c[0]), c]));
    expect([...parNumero.keys()].sort()).toEqual(ALERTES.map((a) => a.numero));
    for (const a of ALERTES) {
      const [, etat, paquet, ghsa, corrigee, verrou, suite] = parNumero.get(a.numero);
      expect(etat).toBe(a.etat);
      expect(paquet).toBe(`\`${a.paquet}\``);
      expect(ghsa).toBe(a.ghsa);
      expect(corrigee).toBe(a.corrigee);
      expect(verrou).toBe([...new Set(verrouillees(a.paquet))].join(', '));
      expect(suite.startsWith(auMoins(verrou, a.corrigee) ? 'corrigée' : 'justifiée')).toBe(true);
    }
  });

  it('le document ne dit plus que les alertes ne sont pas lues', () => {
    expect(readFileSync(repo + DOC, 'utf8')).not.toMatch(/non lues/i);
  });
});
