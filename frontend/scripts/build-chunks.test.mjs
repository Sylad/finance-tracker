// @vitest-environment node
// L200 — garde la découpe Rolldown et le préchargement du frontend (vite.config.ts,
// `build.rolldownOptions.output.codeSplitting.groups` et `build.modulePreload`).
// Un seul build réel de l'appli (vite.config.ts tel quel, sortie dans un dossier
// jetable), partagé par toute la suite : moins d'une seconde.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, loadConfigFromFile } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const frontend = fileURLToPath(new URL('..', import.meta.url));

// Chaîne qui n'existe que dans le code de Recharts (classe CSS de son <svg>) :
// elle repère le code de Recharts quel que soit le nom du morceau qui le porte.
const RECHARTS_MARKER = 'recharts-surface';

let outDir;
let html;
let manifest;
let files;

const read = (file) => readFileSync(join(outDir, file), 'utf8');

/** Fichiers des `<link rel="modulepreload">` d'index.html, sans le `/` initial. */
const preloads = () =>
  [...html.matchAll(/<link\b[^>]*\brel="modulepreload"[^>]*>/g)].map((m) => {
    const href = /\bhref="([^"]+)"/.exec(m[0]);
    return href[1].replace(/^\//, '');
  });

/** Fermeture des imports STATIQUES de l'entrée (ce que le navigateur charge avant toute route). */
const staticClosure = () => {
  const seen = new Set();
  const visit = (key) => {
    if (seen.has(key)) return;
    seen.add(key);
    for (const dep of manifest[key].imports ?? []) visit(dep);
  };
  visit('index.html');
  return [...seen].map((key) => manifest[key].file);
};

const chunk = (name) => files.filter((f) => new RegExp(`^${name}-[\\w-]+\\.js$`).test(f));

beforeAll(async () => {
  outDir = mkdtempSync(join(tmpdir(), 'finance-build-chunks-'));
  await build({
    root: frontend,
    configFile: join(frontend, 'vite.config.ts'),
    logLevel: 'silent',
    build: { outDir, emptyOutDir: true },
  });
  html = read('index.html');
  manifest = JSON.parse(read('.vite/manifest.json'));
  files = readdirSync(join(outDir, 'assets'));
}, 60_000);

afterAll(() => {
  if (outDir) rmSync(outDir, { recursive: true, force: true });
});

describe('découpe Rolldown (L195, L200)', () => {
  it('produit un morceau react-vendor qui porte React', () => {
    const [file] = chunk('react-vendor');
    expect(file, `aucun assets/react-vendor-*.js dans ${files.join(', ')}`).toBeDefined();
    expect(read(`assets/${file}`)).toContain('react.transitional.element');
  });

  it('produit un morceau tanstack qui porte TanStack Query', () => {
    const [file] = chunk('tanstack');
    expect(file, `aucun assets/tanstack-*.js dans ${files.join(', ')}`).toBeDefined();
    expect(read(`assets/${file}`)).toContain('QueryClient');
  });

  it('range tout le code de Recharts dans un seul morceau recharts', () => {
    const holders = files.filter((f) => f.endsWith('.js') && read(`assets/${f}`).includes(RECHARTS_MARKER));
    expect(holders).toHaveLength(1);
    expect(holders[0]).toMatch(/^recharts-[\w-]+\.js$/);
  });
});

describe('préchargement de index.html (L195, L200)', () => {
  it('précharge react-vendor et tanstack, imports statiques de l’entrée', () => {
    const links = preloads();
    expect(links.some((f) => /^assets\/react-vendor-/.test(f))).toBe(true);
    expect(links.some((f) => /^assets\/tanstack-/.test(f))).toBe(true);
  });

  it('ne précharge jamais Recharts, ni par son nom ni par son code', () => {
    const links = preloads();
    expect(links.length).toBeGreaterThan(0);
    expect(links.filter((f) => /recharts/.test(f))).toEqual([]);
    expect(links.filter((f) => read(f).includes(RECHARTS_MARKER))).toEqual([]);
  });

  it('ne charge pas Recharts avant la première route (entrée et ses imports statiques)', () => {
    const closure = staticClosure();
    expect(closure.length).toBeGreaterThan(1);
    expect(closure.filter((f) => read(f).includes(RECHARTS_MARKER))).toEqual([]);
  });
});

describe('filtre de préchargement (garde-fou si un futur Vite élargit la liste)', () => {
  it('retire recharts des dépendances du HTML, pas de celles d’un morceau JS', async () => {
    const loaded = await loadConfigFromFile(
      { command: 'build', mode: 'production' },
      join(frontend, 'vite.config.ts'),
      frontend,
      'silent',
    );
    const resolve = loaded.config.build.modulePreload.resolveDependencies;
    const deps = ['assets/react-vendor-a.js', 'assets/recharts-b.js', 'assets/tanstack-c.js'];
    expect(resolve('index.html', deps, { hostId: 'index.html', hostType: 'html' })).toEqual([
      'assets/react-vendor-a.js',
      'assets/tanstack-c.js',
    ]);
    expect(resolve('assets/loans-d.js', deps, { hostId: 'assets/loans-d.js', hostType: 'js' })).toEqual(deps);
  });
});
