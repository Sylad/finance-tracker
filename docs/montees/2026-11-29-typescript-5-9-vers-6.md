# TypeScript 5.9 → 6.0 (et `@nestjs/cli` 12) : `baseUrl`, `rootDir`, `types` vides et `outDir` confiné

Fiche de montée de version. Bibliothèques : TypeScript 5.9.3 → 6.0.3 et, avec lui,
`@nestjs/cli` / `@nestjs/schematics` 11 → 12 (la CLI 12 dépend de `typescript ~6.0.2`), sur un
back NestJS 11 compilé par `nest build` (compilateur `tsc`), testé par Jest 30 + ts-jest 29.4,
analysé par typescript-eslint 8. Natures de source entre crochets : [mesure du 2026-11-29] = joué
pendant la montée ; [source de la CLI] = lu dans le code publié de `@nestjs/cli` 12.0.15 ;
[déduction] = non démontré à part.

Dans ce dépôt, la montée se fait en deux lots, comme l'exige la porte de l'analyse : L188
(`config: true`) pose la configuration du compilateur (gestes 1, 2, 5) et les `typeRoots` du
tsconfig jetable du test qui construit hors du projet (geste 3, nécessaire dès 5.9 puisque
`types: ["node"]` est posé), valables dès 5.9 ; L196, lot ordinaire, monte les paquets
(TypeScript, CLI Nest, `overrides`) et passe à ce test `--config` avec `allowOutsidePaths: true`
(gestes 3 et 4). Les mesures ci-dessous ont été faites sur la montée entière, puis rejouées par
L196.

## Symptômes
1. `error TS5101: Option 'baseUrl' is deprecated and will stop functioning in TypeScript 7.0.`
   sur `tsc --noEmit`, `nest build` et dans ts-jest (toute la suite Jest tombe : « Test suite
   failed to run »). [mesure du 2026-11-29]
2. `error TS5011: The common source directory of 'tsconfig.json' is './src'. The 'rootDir'
   setting must be explicitly set …`, vu dans ts-jest. [mesure du 2026-11-29]
3. Une fois `baseUrl` retiré : des centaines de `TS2593: Cannot find name 'describe'` /
   `TS2304: Cannot find name 'expect'` dans les specs au type-check. [mesure du 2026-11-29]
4. `TS6059: File '…/frontend/src/lib/x.ts' is not under 'rootDir'` pour une spec qui importe un
   module d'un paquet voisin (test de parité entre front et back). [mesure du 2026-11-29]
5. `nest build` vers un `outDir` hors du projet (test qui construit dans un dossier jetable de
   `/tmp`) : `Error  Refusing to use "outDir" path outside of or equal to the project directory:
   … Set "compilerOptions.allowOutsidePaths" to true if this is intentional.`
   [mesure du 2026-11-29]
6. Le même test, avec un tsconfig jetable hors du paquet qui `extends` le tsconfig de build :
   `TS2688: Cannot find type definition file for 'node'.` [mesure du 2026-11-29]
7. `npm audit` complet : 19 modérées (glob 9.0.0–14.0.1, minimatch 7.0.0–11.0.0) ; la montée
   de TypeScript et de la CLI n'en retire qu'une (18 restent), toutes sous Jest 30
   (`jest-config`, `jest-runtime`, `@jest/reporters` en `glob ^13.0.6`, `test-exclude` 7 de
   `babel-plugin-istanbul`). [mesure du 2026-11-29]

## Causes
1. TypeScript 6 déprécie `baseUrl` en erreur (7 le retire). Sans `paths`, il ne servait à rien.
   [mesure du 2026-11-29]
2. TypeScript 6 ne déduit plus `rootDir` de la racine commune des sources : par défaut c'est le
   dossier du tsconfig, et il demande de l'écrire quand la racine commune diffère (TS5011) ou
   refuse un fichier hors de cette racine (TS6059). [mesure du 2026-11-29]
3. TypeScript 6 n'inclut plus automatiquement tous les `@types/*` : `types` vaut `[]` par
   défaut, donc les globales de Jest et de Node disparaissent. [mesure du 2026-11-29]
4. `types` se résout depuis le dossier du tsconfig qui fait la compilation : un tsconfig placé
   hors du paquet ne trouve pas ses `node_modules/@types`. [mesure du 2026-11-29]
5. `@nestjs/cli` 12 confine `outDir` (et le dossier qu'il efface) au projet, sauf
   `compilerOptions.allowOutsidePaths: true` dans `nest-cli.json` (nest-cli#3463).
   [source de la CLI]
6. Jest 30.5.2 (dernière version) exige encore `glob ^13.0.6`, dans la plage vulnérable : aucune
   montée dans les plages déclarées ne corrige. [mesure du 2026-11-29]

## Détection
1. `grep -n baseUrl tsconfig*.json`, puis `npx tsc --noEmit` sous TypeScript 6. [mesure du
   2026-11-29]
2. Jouer la suite de tests, pas seulement le build : ts-jest compile avec le même tsconfig et
   montre TS5011 / TS5101 avant tout test. [mesure du 2026-11-29]
3. Jouer tout test qui lance `nest build` lui-même (vers un dossier jetable) : c'est lui qui
   montre le confinement de la CLI 12. [mesure du 2026-11-29]
4. `npm ls glob minimatch` après `npm audit`, pour voir quel paquet tire la version vulnérable.
   [mesure du 2026-11-29]

## Geste
1. `tsconfig.json` (type-check, specs comprises) : retirer `baseUrl` ; écrire `rootDir`
   explicitement — la racine commune réelle, ici `..` parce qu'une spec importe un module du
   paquet voisin ; poser `"types": ["node", "jest"]`. Aucune règle stricte relâchée,
   pas d'`ignoreDeprecations` (il ne ferait que reporter à la 7). [mesure du 2026-11-29]
2. `tsconfig.build.json` : `"rootDir": "./src"`, `"include": ["src"]`, `"types": ["node"]` ;
   le `dist` garde sa forme `dist/main.js` (vérifié : `node dist/main` démarre et la route de
   santé répond 200, en local et dans l'image Docker). [mesure du 2026-11-29]
3. Test qui construit hors du projet : `typeRoots` vers les `@types` du paquet dans son tsconfig
   jetable (dès que `types` est explicite, donc posé par L188) ; et, avec la CLI 12, lui passer
   `--config` vers une copie de `nest-cli.json` qui n'ajoute que `allowOutsidePaths: true`
   (L196) ; le `nest-cli.json` du dépôt reste confiné. [mesure du 2026-11-29]
4. Failles de dev restantes : `overrides` npm — `"glob": "^14.0.6"` et
   `"test-exclude": { "minimatch": "^11.0.9" }` (eslint garde son minimatch 3, d'API
   différente, non signalé). Tous les utilisateurs de glob l'appellent en CommonJS
   (`require('glob')`), que glob 14 exporte toujours. Preuve : Jest et Jest avec couverture
   (`--coverage`, qui passe par `test-exclude`) verts, `npm audit` complet à 0.
   [mesure du 2026-11-29] À retirer quand Jest passera de lui-même à glob ≥ 14.0.2. [déduction]
5. Garde : une spec lit les tsconfig et vérifie l'absence de `baseUrl` et
   d'`ignoreDeprecations`, la présence de `rootDir` et `types`, et les règles strictes.
   [mesure du 2026-11-29]
6. Sous npm 10.9, un `overrides` avec des clés à plage (`"glob@>=9 <14.0.2"`) ne s'est appliqué
   qu'à une partie de l'arbre ; la clé simple, avec `node_modules` supprimé avant
   `npm install`, s'applique partout. [mesure du 2026-11-29]
7. Retour arrière : remettre `typescript ^5.7`, la CLI et les schematics 11, `baseUrl` ; retirer
   les `overrides` (les 19 modérées reviennent). [déduction]

## Versions concernées
TypeScript 6.0.3, `@nestjs/cli` 12.0.15, `@nestjs/schematics` 12.0.17, Jest 30.5.2, ts-jest
29.4.15 (accepte TypeScript < 7), typescript-eslint 8.74.0 (accepte TypeScript < 6.1), Node 22 et
24. Les plages d'autres versions : non vérifié.

## Source
- Vécu 2026-11-29 : montée d'un back NestJS 11 (Jest 30, ts-jest, typescript-eslint 8), image
  Docker `node:24-alpine`.
- https://www.typescriptlang.org/docs/handbook/release-notes/typescript-6-0.html ;
  https://aka.ms/ts6 (lien donné par TS5101 et TS5011).
- `@nestjs/cli` 12.0.15, `lib/compiler/helpers/path-confinement.js`.

## Statut
prouvé
