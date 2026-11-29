# Mise à jour mensuelle des technos — novembre 2026 (L168)

Lot L168, avec les failles connues (D-32 du registre parent). Règle suivie : production d'abord,
`npm audit fix` sans `--force`, chaque montée majeure seule avec ses tests, ou proposée en lot à
part si elle casse.

## Avant / après (`npm audit`, 2026-11-29)

Colonnes : critique / haute / modérée / basse.

| Paquet npm | Périmètre | Avant (3c9eec3) | Après |
|---|---|---|---|
| backend | production (`--omit=dev`) | 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 |
| backend | complet | 0 / 0 / 19 / 0 | 0 / 0 / 19 / 0 |
| frontend | production (`--omit=dev`) | 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 |
| frontend | complet | 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 |
| racine | production et complet | 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 |

L'audit local était déjà à zéro critique et zéro haute au départ : L184 (26-11, poussé sur `main`)
les avait corrigées. Le relevé du 29-11 annonçait pourtant **npm audit 8 critiques / 17 hautes** et
**Dependabot 8 critiques / 37 hautes**. Ces chiffres ne se retrouvent dans aucun des trois lockfiles
du dépôt. Les 8 / 37 Dependabot reprennent mot pour mot le relevé du 25-11, d'avant L184. Hypothèse
à vérifier côté relevé : des alertes Dependabot encore ouvertes sans être fermées automatiquement,
ou un audit lancé sur une autre copie. L'API Dependabot n'était pas accessible depuis cette session.

## Ce qui a changé

1. **Production, dans les plages déclarées** : `@nestjs/common` et `@nestjs/core` 11.1.19 → 11.2.12,
   `uuid` 14.0.3, `@tanstack/react-query` 5.108.4, `@tanstack/react-router` 1.170.46,
   `date-fns` 4.4.0, `tailwind-merge` 2.6.2.
2. **Développement, dans les plages déclarées** : eslint 9.39.5, prettier 3.10.1, ts-jest 29.4.15,
   ts-loader 9.6.2, supertest 7.3.2, `@nestjs/testing` 11.2.12, Testing Library, autoprefixer
   10.7.1, postcss 8.5.34, types. `npm outdated` ne montre plus aucun écart « Wanted ».
3. **Node 20 → 24** (images Docker et CI). Node 20 est en fin de vie depuis avril 2026. Note de
   montée de version : `docs/montees/2026-11-29-node-20-vers-24.md`.

**Correctif après coup — `@tanstack/react-router` 1.169.1 → 1.170.46.** Depuis 1.170, le
`Transitioner` rend une promesse à `router.startTransition` et ne la résout qu'à l'accusé de rendu
(effet de mise en page après le rendu des nouvelles routes) : `router.navigate()` attend donc que la
page soit rendue. Changement voulu du routeur, pas une régression, et sans effet dans le navigateur.
Mais un test qui faisait `await act(async () => { await router.navigate(…) })` s'interbloquait :
`act` retient le rendu jusqu'à la sortie du bloc, et la navigation attend ce rendu. Symptôme :
R2 de `frontend/src/components/layout/app-shell.test.tsx` dépassait le délai de 5 s, et le rendu
resté pendant faisait échouer en cascade les tests suivants du fichier (R3, R4, L173 : « Unable to
find … contenu de la page » ; chacun passe seul). CI « Contrôles frontend » rouge au sha c989744.
Correction dans le test (aide `navigateTo`) : navigation lancée dans `act`, promesse attendue hors
de `act` ; mêmes assertions, délai inchangé, aucune version épinglée.

## Proposé en lots à part

| Montée | Pourquoi pas ici | Gain |
|---|---|---|
| TypeScript 5.9 → 6.0, puis `@nestjs/cli` / `@nestjs/schematics` 12 (backend) | TS 6 refuse `baseUrl` (déprécié) et exige `rootDir` explicite au build (TS5101, TS5011), donc il faut toucher `backend/tsconfig.json`, déclaré dans `configs:` de l'analyse : lot `config: true`. C'est aussi le compilateur du `dist` de production. | corrige les 19 modérées restantes (glob, minimatch, dev seulement) |
| Vitest 4 → 5 (frontend, dev) | possible depuis Node 24 (exige Node ≥ 22.12) ; aucune faille à la clé | rester sur une version suivie |
| NestJS 11 → 12, `@anthropic-ai/sdk` 0.91 → 1.x, React 19, Recharts 3, Tailwind 4, Vite 8, lucide-react 1.x | montées majeures de production, chacune avec ses ruptures d'API | aucune faille connue en jeu aujourd'hui |

## Veille de novembre (semaines S47 et S48)

- **nginx2root, faille HTTP/2 de nginx** (Korben, 19-11,
  https://korben.info/nginx2root-faille-http2.html) : **pas exposé chez nous**. `frontend/nginx.conf`
  n'écoute qu'en HTTP/1.1 (`listen 80`, sans `http2`) derrière le tunnel Cloudflare. L'image
  `nginx:alpine` n'est pas épinglée : chaque build prend le dernier correctif.
- Rien d'autre qui touche finance-tracker : pas de version, faille ni dépréciation de React, Vite,
  TanStack, NestJS ou Node dans les articles retenus.
