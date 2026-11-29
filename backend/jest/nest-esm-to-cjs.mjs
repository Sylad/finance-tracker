// L190 — NestJS 12 publie ses paquets en ESM seul ("type": "module").
// Jest ne sait les charger par require() que sur Node >= 24.9 ET avec
// --experimental-vm-modules ; la porte (et Big-Blue) tournent sous Node 22.
// Ce transformeur, réservé à node_modules/@nestjs/ (transformIgnorePatterns),
// les recompile en CommonJS avec le TypeScript du dépôt : même chemin de
// chargement sous Node 22 et 24, sans drapeau expérimental. L'appli réelle
// (node dist/main) n'est pas concernée : elle passe par require(esm) de Node.
import crypto from 'node:crypto';
import ts from 'typescript';

const COMPILER_OPTIONS = {
  module: ts.ModuleKind.CommonJS,
  target: ts.ScriptTarget.ES2023,
  allowJs: true,
  esModuleInterop: true,
  sourceMap: false,
  inlineSourceMap: true,
};

const IMPORT_META_URL = '__nestEsmImportMetaUrl';
const ESM_REQUIRE = '__nestEsmRequire';

// En ESM, `require` n'existe pas : tout identifiant `require` y est une
// variable du module (serve-static : `const require = createRequire(...)`).
// En CommonJS, ce nom est déjà pris par l'enveloppe du module et par les
// require() qu'émet TypeScript : on le renomme. `import.meta.url` (absent en
// CommonJS) devient l'URL du fichier, ce qu'il vaut en ESM.
function esmOnlyNames(context) {
  const { factory } = context;
  const visit = (node) => {
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isMetaProperty(node.expression) &&
      node.expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
      node.name.text === 'url'
    ) {
      return factory.createIdentifier(IMPORT_META_URL);
    }
    if (ts.isIdentifier(node) && node.text === 'require') {
      return factory.createIdentifier(ESM_REQUIRE);
    }
    return ts.visitEachChild(node, visit, context);
  };
  return (sourceFile) => ts.visitNode(sourceFile, visit);
}

export default {
  process(sourceText, sourcePath) {
    const { outputText } = ts.transpileModule(sourceText, {
      compilerOptions: COMPILER_OPTIONS,
      fileName: sourcePath,
      transformers: { before: [esmOnlyNames] },
    });
    // Un module ESM est toujours strict : la directive doit rester en tête,
    // devant le préambule (TypeScript la remet aussi plus bas, sans effet).
    const preamble = `'use strict';\nvar ${IMPORT_META_URL} = require('url').pathToFileURL(__filename).href;\n`;
    return { code: preamble + outputText };
  },
  getCacheKey(sourceText, sourcePath) {
    return crypto
      .createHash('sha256')
      .update('nest-esm-to-cjs-4\0')
      .update(ts.version)
      .update('\0')
      .update(sourcePath)
      .update('\0')
      .update(sourceText)
      .digest('hex');
  },
};
