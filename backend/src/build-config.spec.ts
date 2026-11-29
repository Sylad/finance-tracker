import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// L188 : configuration du compilateur prête pour TypeScript 6, valable dès 5.9.
// TS 6 refuse `baseUrl` (TS5101, retiré en 7 : TS5102) et exige `rootDir`
// explicite (TS5011) ; `types` vaut [] par défaut. Le `dist` de production
// doit garder sa forme `dist/main.js` (Dockerfile : `node dist/main`).
const backendDir = join(__dirname, '..');

function readJson(file: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(backendDir, file), 'utf8')) as Record<
    string,
    unknown
  >;
}

describe('configuration de build (L188, prête pour TypeScript 6)', () => {
  const tsconfig = readJson('tsconfig.json');
  const options = tsconfig.compilerOptions as Record<string, unknown>;

  it('ne déclare pas baseUrl (refusé par TS 6, retiré en TS 7)', () => {
    expect(options).not.toHaveProperty('baseUrl');
  });

  it('ne masque pas la dépréciation par ignoreDeprecations', () => {
    expect(options).not.toHaveProperty('ignoreDeprecations');
  });

  it('pose rootDir explicitement (TS5011) dans le tsconfig de type-check', () => {
    // Le type-check couvre src/, test/ et un module du frontend importé par
    // merchant-key-parity.spec.ts : la racine commune est le dépôt.
    expect(options.rootDir).toBe('..');
  });

  it('déclare les types globaux (TS 6 : types vaut [] par défaut)', () => {
    expect(options.types).toEqual(['node', 'jest']);
  });

  it('le build ne compile que src, rootDir sur src : dist/main.js', () => {
    const build = readJson('tsconfig.build.json');
    const buildOptions = build.compilerOptions as Record<string, unknown>;
    expect(build.include).toEqual(['src']);
    expect(buildOptions.rootDir).toBe('./src');
    expect(buildOptions.types).toEqual(['node']);
    expect(options.outDir).toBe('./dist');
  });

  it('garde les règles strictes', () => {
    expect(options.strict).toBe(true);
    expect(options.noFallthroughCasesInSwitch).toBe(true);
    expect(options.forceConsistentCasingInFileNames).toBe(true);
  });

  it('dépend de TypeScript 6 et de la CLI Nest 12 (L196)', () => {
    const pkg = readJson('package.json');
    const dev = pkg.devDependencies as Record<string, string>;
    expect(dev.typescript).toMatch(/^\^6\./);
    expect(dev['@nestjs/cli']).toMatch(/^\^12\./);
    expect(dev['@nestjs/schematics']).toMatch(/^\^12\./);
  });
});
