# Finance Tracker — guide Claude Code

App perso de suivi financier perso : instance aux vraies données en local sur Big-Blue (`local/run.sh`), instance de démo sur le k3s de dark-blue (namespace `preprod`, https://finance.sladoire.dev). Frontend React + TanStack, backend NestJS, stockage JSON local.

## Architecture

| | |
|---|---|
| Backend | NestJS 12 sur port `3000`, préfixe `/api` |
| Frontend | React 19 + Vite + TanStack Router/Query sur port `4200` (nginx) |
| Stockage | JSON local dans `data/` (statements/, yearly/, uploads/, snapshots/) |
| Auth | PIN guard global (Bearer token) — toutes routes sauf `/health` et `/events` |
| AI | Anthropic SDK — modèle `claude-sonnet-5-5`, two-phase tool-use (extract_transactions → analyze_finances) |
| Live | Server-Sent Events sur `/api/events` (loans-changed, savings-changed, etc.) |

## Sessions et livraison (cadence)

- Début de session : skill `/cadence:session-start` (`cadence session start`) — faits,
  trois propositions du plan, puis attendre la priorité de Sylvain.
- Fin de session : skill `/cadence:session-close` (`cadence session close`, code 1 tant
  que ce n'est pas fermé), puis `cadence session next "…"` pour la suivante.
- Livraison : skill `/cadence:deliver`. Pousser, puis `cadence deliver --dry-run` et
  `cadence deliver` (`cadence.yaml`) : attente du run `build.yml` du sha poussé →
  `scripts/deploy.sh` bumpe dans `developpeur-gitops` le tag des **seuls** services
  construits par la CI (elle ne construit que le service modifié) et pousse → ArgoCD
  → `scripts/verify-rollout.sh` (pods sur les tags du values.yaml, `kubectl` lecture
  seule, contexte `dark-blue`) + `/api/health`. Jamais deux livraisons à la fois.
- **Cache HTTP du frontend** (`frontend/nginx.conf`, L54) : `index.html` — par `/`,
  `/index.html` ou en repli d'une route — et tout fichier SANS empreinte du build
  (`sw.js`, manifest, icônes, `nouveautes-data/`, `plan-data/`) partent en
  `Cache-Control: no-cache` (gardés mais revalidés, 304 possible) : sans cela le
  navigateur montrait l'ancienne appli après une livraison. `/assets/` (sorties Vite à
  empreinte) : un an `immutable`, `max_ranges 0` (la map lit `$status` avant le filtre Range : sans cela un 416 sortait en immutable) ; un fichier absent y répond **404** `no-store`, jamais
  le repli HTML (Cloudflare le mettait en cache sous un nom en `.js`). Un fichier copié
  tel quel va donc dans `public/`, jamais dans `assets/`. `sw.js` est réseau d'abord et
  ne sert son cache qu'hors ligne : il dépend de ce `no-cache` pour ne pas recevoir un
  vieil `index.html` du cache HTTP. Preuve sur un vrai nginx :
  `scripts/test-nginx-cache.sh` (Docker, `frontend/dist` construit ; joué par la CI dans `frontend-checks.yml` après le build ; l'empreinte n'est pas devinée par regex : `build.manifest` (vite.config.ts) écrit `dist/.vite/manifest.json` et tout fichier de `assets/` absent du manifeste (copié tel quel, comme `logo-standard.svg`) fait échouer le test ; contrôles négatifs : 5 variantes dégradées de nginx.conf sur lesquelles `verify-cache.sh` doit échouer) ; effet en prod :
  `scripts/verify-cache.sh` (exige `no-store` sur le 404 d'un actif absent ; sonde Range sur `/assets/` (L163) : critère « entier à l'origine » — l'origine sert 200 entier (prouvé par `test-nginx-cache.sh`), le cache de Cloudflare peut découper et répondre 206, toléré, et répondre 416 sur la plage hors fichier quand il a l'actif (`cf-cache-status: HIT`), toléré aussi (L165) ; tout autre 416 — sans HIT, donc de l'origine — ou perte du cache long = rouge ; sonde testée hors ligne par `scripts/test-verify-cache.sh`, CI `test-scripts.yml`), joué par `cadence deliver`. Côté navigateur, `lib/chunk-reload.ts` recharge la page une fois par minute quand un morceau d'une ancienne version répond 404 (`vite:preloadError`, import dynamique refusé) ; sans stockage de session il s'abstient (pas de boucle).
- **Plan de travail public** (`/plan`, L48) : après TOUT `raf` qui modifie le plan
  (`add`, `start`, `done`, `drop`…) ou une nouvelle entrée Nouveautés, lancer
  `npm run plan` (régénère `frontend/public/plan-data/plan.json`, versionné : la CI
  n'a pas raf) puis commiter le JSON — sinon le test de synchro échoue. Seuls les
  lots `visible` sortent, sous leur titre public : champ `public:` du lot (≤ 80
  caractères, sans chemin, technique, identifiant ni prénom ; aussi possible sur
  les sous-tâches), sinon titre de sa Nouveauté, sinon le lot est masqué. Les
  revues UX n'y figurent qu'avec un `public:`. `public:` = une chaîne d'une seule
  ligne (L50). Le titre de Nouveauté vient du journal COMPILÉ
  (`frontend/public/nouveautes-data/nouveautes.json`, première entrée du lot, comme
  le lien « Voir la nouveauté ») : après `npm run news`, relancer `npm run plan`.
  Sous-tâches `dropped` jamais publiées. `npm run build` (frontend) se termine par
  `plan-data.mjs --leaks dist` : code 1 si une note, un verdict, une raison (≥ 12
  caractères) ou un titre brut (≥ 20, hors titres publiés) du plan se trouve dans
  `dist/` — brut, échappé JSON, `\uXXXX`, `\xHH` ou entité numérique ; sauté
  dans le build Docker (pas de `docs/`). Workflow CI `.github/workflows/frontend-checks.yml`
  (L50), à chaque push sans filtre de chemins : `plan-data.mjs --check` (plan publié
  périmé = run rouge), Vitest, puis `npm run build` avec la vérification de fuite. Séparé
  de `build.yml` : il ne conditionne pas les images et `deploy.sh` ne le lit pas, mais
  `cadence deliver` attend tous les runs du sha — un plan périmé bloque la livraison.
- **Tests Jest du backend en CI** (L53) : `.github/workflows/backend-checks.yml`, à
  chaque push sans filtre de chemins et sur les pull requests — `npm ci --no-audit
  --no-fund`, `npm run typecheck` (`tsc --noEmit`, specs comprises, L59), `npm test`,
  `npm run test:futur` (L212 : la même suite, horloge avancée de 400 jours ; `-- <spec>` pour une seule)
  puis `npm run test:e2e` (L201 : `test/*.e2e-spec.ts`, que `npm test` ne voit pas ;
  la spec pose elle-même PIN de test, `DATA_DIR` jetable et clé factice, ~4 s ; gardé
  par `frontend/src/lib/ci-workflows.test.ts`) dans `backend/`, Node 24 ; rejouable tel
  quel en local. Le type-check et l'e2e ne tournent que là : une spec mal typée rend ce run rouge (livraison bloquée) mais n'empêche pas
  l'image backend, dont le job de `build.yml` ne rejoue que `npm ci` + `npm test`. La
  suite ne reçoit ni secret ni variable d'environnement et doit rester verte sans
  réseau : un test qui a besoin d'`ANTHROPIC_API_KEY`, d'`APP_PIN`, d'Ollama ou de
  `data/` se corrige (simulation, dossier jetable), il ne s'alimente pas par un secret
  du dépôt. `build.yml` rejoue `npm ci --ignore-scripts` et `npm test` dans le job « Build & push
  backend », avant le build : suite rouge = job rouge = pas d'image backend poussée.
  L'image frontend du même run est, elle, construite et poussée (`fail-fast: false`),
  mais `deploy.sh` refuse alors toute la livraison, comme pour tout build rouge : aucun
  tag bumpé, la livraison des deux services reste bloquée tant que le backend n'est pas
  réparé (`gh run rerun <id> --failed` vert, ou commit qui touche `backend/`) ; l'image
  frontend déjà poussée part avec cette réparation. Le job est borné à 15 min
  (`timeout-minutes`) et son checkout ne garde pas le jeton (`persist-credentials:
  false`) : `npm ci` et Jest y tournent sous `packages: write`. **Risque résiduel accepté (L58)** : les tests ne passent pas dans l'étape builder du Dockerfile (suite lente à chaque `docker build`, tests qui lisent le dépôt hors de `backend/`) ; bornes : `npm ci --ignore-scripts` côté runner, jeton lu par la seule étape de login pour les étapes de test (checkout et setup-node le reçoivent par leur entrée `token`), checkout sans jeton, job à 15 min — verrouillées par `frontend/src/lib/ci-workflows.test.ts` (L58 R1–R5 ; `npm ci` de build.yml est en `--ignore-scripts`, pas celui de backend-checks.yml). Des étapes dans le job, pas un job à part en `needs` : un build sauté (`skipped`)
  n'est pas un build rouge pour `deploy.sh`.
- **Où vivent les liens Nouveautés / Plan de travail / À propos** (L50) : dans le pied
  FIXE de la barre latérale (`SECONDARY_ITEMS`, avec la pastille « nouveau » de L47, et
  Déconnexion, rien d'autre) — toujours visibles au bureau, seule la zone au-dessus
  défile (pages, puis « Recherche rapide ⌘K » et la version, fondu en bas tant qu'il
  reste à défiler) — et, au téléphone, dans la bande collante en bas du panneau « Plus »
  (3 cases icône + libellé, juste au-dessus de la barre du bas, visibles sans défiler à
  320×568) ; les pages principales viennent d'abord dans le panneau, focus sur la première.
- **Analyse statique à cliquet** (L183, `analyse:` de `cadence.yaml`) : quatre outils, ESLint et tsc par paquet
  (`eslint-backend`, `tsc-backend`, `eslint-frontend`, `tsc-frontend`), joués par la porte de chaque `cadence run`.
  Les seuils (max-lines 400, max-lines-per-function 80, max-depth 4, max-params 5, complexity 15,
  sonarjs/cognitive-complexity 15) vivent dans `backend/eslint.analyse.mjs` et `frontend/eslint.analyse.mjs`, séparés de
  `backend/eslint.config.mjs` (prettier, règles typées, pour `npm run lint`). L'existant est figé dans `.cadence/analyse/` :
  une violation neuve, ou une fonction déjà trop longue qui grandit encore (clé `|total`), fait échouer la porte. On
  corrige le code, jamais la base ni le seuil (ces fichiers ne changent que dans un lot `config: true`).
- L'instance déployée (finance.sladoire.dev, ns `preprod` de dark-blue) ne contient
  que des données de démo ; les vraies données restent en local sur Big-Blue.

## Plan (raf)

Le reste à faire vit dans `.cadence/raf.yaml`, tenu par le CLI `raf`
([cadence](https://github.com/Sylad/cadence)). Chaque commit cite son lot dans
le message (`fix(L4): …`, `L2/t1`) ; `raf now` dit quoi faire ensuite,
`raf check` repère les commits sans lot et les lots oubliés, `raf gantt`
génère `.cadence/gantt.html` (non versionné). Un lot se démarre
(`raf start L4`) avant le premier commit et se ferme (`raf done L4`) une fois
testé ; les décisions vont dans `raf note`.

**Revue UX obligatoire** (règle de Sylvain du 2026-09-28, tous les projets perso) : toute nouvelle
page ou modification d'écran est un lot `--visible`, revu par l'agent `cadence:ux-reviewer` (captures
1440 et 390 px, écarts fondés sur une règle nommée ou une mesure) avant `raf done`. Le verdict
s'enregistre avec `raf ux <lot> "…"`, sinon `raf done` refuse. Les lots « Revue UX — … » planifient
la revue de chaque écran existant ; les écarts trouvés deviennent des sous-tâches du lot.

## Nouveautés (cadence news)

Un lot qui change quelque chose **pour l'utilisateur** se crée avec
`raf add … --visible`. Avant ou juste après `raf done`, écrire son entrée :
`cadence news new L4` → `docs/nouveautes/<date>-<titre>.md` (texte pour
l'utilisateur, pas pour le développeur), déposer au moins une capture dans
`docs/nouveautes/captures/` et la déclarer sous `captures:` (ou
`nocapture: raison`). `raf check` échoue tant qu'un lot visible terminé n'a
pas son entrée. Puis `npm run news` régénère `frontend/public/nouveautes-data/`
(versionné : la CI n'a pas cadence), servi par la page `/nouveautes`, y compris
`tailles.json` (taille réelle de chaque capture, L47 : place réservée avant chargement,
sinon l'arrivée sur `/nouveautes#<slug>` dérive ; un test échoue si une capture n'a pas
de taille).

## Nettoyage des fichiers de travail (L52, à refaire à chaque clôture de vague)

Périmètre : les seuls fichiers de travail DANS ce dépôt. Lister avant de supprimer, ne rien effacer sans l'avoir lu. Se garde : tout ce que le README, `docs/HOW-IT-WORKS.md`, ce fichier ou une Nouveauté référence (`docs/superpowers/*/2026-05-02-finance-tracker-v3*`, `.claude/output/apex/04-*` et `05-*`, `docs/screenshots/`, `docs/qa/`, `finance-tracker.ico` lu par `local/install-shortcuts.ps1`) et les captures de `docs/nouveautes/captures/` (miroir versionné dans `frontend/public/nouveautes-data/captures/`). Se supprime : specs et plans de lots livrés, notes APEX non citées, scripts jetables à chemin en dur. Le `tmp/` partagé du parent (`~/projects/developpeur/tmp/`, tous projets confondus et sessions du lead en cours) n'est JAMAIS touché par ce nettoyage : Sylvain le vide à la main. Seule exception : le sous-dossier que ce dépôt y crée, `../tmp/finance-ux-demo` (données jetables de `local/ux-demo.sh`), qui peut être retiré.

## Variables d'env requises (`backend/.env`)

```
APP_PIN=0000                  # PIN d'auth (4-8 chiffres)
ANTHROPIC_API_KEY=sk-ant-...
DATA_DIR=/app/data
UPLOAD_DIR=/app/data/uploads
CORS_ORIGIN=http://localhost:4200
```

## Conventions code

- Frontend : React 19, TypeScript strict, TanStack Router code-based (pas de file-based routing), TanStack Query pour data fetching, Tailwind CSS + tokens HSL custom (slate + emerald).
- Backend : NestJS modules dans `src/modules/{feature}/`, services + controllers + DTOs.
- Stockage : `StorageService` lit/écrit JSON avec snapshots automatiques avant écriture. Les bilans annuels s'archivent automatiquement le 1er janvier (mois passés déplacés dans `statements/archive/`).

## Pièges connus

- **Cache JSON après schema change** : si un module backend ajoute un champ, le cache JSON existant ne contient pas ce champ → re-fetch peut renvoyer des objets incomplets. Buster en supprimant le cache avant rebuild.
- **Erreurs du parseur de corps** (L186) : `ServeStaticModule` monte un gestionnaire d'erreurs Express qui change TOUTE erreur sous `/api` en 404 « Cannot POST … ». Les parseurs JSON / urlencoded sont donc posés par `configureApp` (`src/app-setup.ts`, application créée avec `bodyParser: false`) ; leur erreur est mise de côté puis levée par `BodyParserErrorInterceptor` après les gardes : sans PIN → 401, JSON mal formé → 400, au-delà de `BODY_LIMIT` → 413 (trop de champs de formulaire, plus de 1000 : 413 aussi, message distinct). `BODY_LIMIT` est validé au démarrage par `parseBodyLimit` : octets (`102400`) ou nombre + b/kb/mb/gb (`100kb`, `2mb`) ; absent ou vide → 100kb ; toute autre valeur (`2m`, que body-parser lirait comme 2 octets) → le backend refuse de démarrer, message qui cite la valeur. `main.ts` et les tests e2e passent par `configureApp` ; un test e2e se crée avec `NestFactory.create`, jamais `Test.createTestingModule` (sans adaptateur HTTP à la compilation, serve-static n'y monte rien et ce défaut y reste invisible — `src/body-parsing.e2e.spec.ts`).
- **PIN guard** : le frontend stocke le PIN en `localStorage`, ajouté en header `Authorization: Bearer <pin>` automatiquement. La route `/budgets` est utilisée comme test de validité au login.
- **Two-phase tool-use** : si la phase 1 retourne 0 transactions extraites, la phase 2 plante. Toujours vérifier le retour de phase 1 avant phase 2.

## Stack précise

- React 19.3 · Vite 8.3 · TanStack Router 1.170 · TanStack Query 5.108 · Recharts 3.11 · Tailwind 4.3 · Lucide
- NestJS 12 · Anthropic SDK 1.14 · multer 2 · uuid 14
- SDK Anthropic 1.x (L191) : il envoie `anthropic-version: 2026-10-21` et la clé en `Authorization: Bearer`. Sur cette version d'API, `temperature` / `top_p` / `top_k` sont refusés (400), un bloc `document` ne va que dans un message `user`, un client ne prend qu'un identifiant (`apiKey` seul ici). Note de montée : `docs/montees/2026-11-29-anthropic-sdk-0-91-vers-1.md`.
- Docker multi-stage (`node:24-alpine` builder → `nginx:alpine` runtime côté frontend)
- Image backend (L185) : l'étape finale réinstalle les seules dépendances de production (`npm ci --omit=dev`), jamais le `node_modules` du builder — aucun jest, `@nestjs/cli` ni typescript dans l'image (529 → 254 Mo). Elle démarre par `node dist/main` (`nest start` est un outil de dev). Un module importé par `src/` doit donc être dans `dependencies`, sinon l'image plante au démarrage alors que les tests passent.
- NestJS 12 (L190) : les paquets `@nestjs/*` sont ESM seuls, chargés depuis notre CommonJS par `require(esm)` de Node (l'appli tourne dès Node 22.12). Jest, lui, ne sait les `require` que sur Node ≥ 24.9 avec `--experimental-vm-modules` : la config Jest (`package.json` et `test/jest-e2e.json`) les fait donc passer par `backend/jest/nest-esm-to-cjs.mjs` (`transformIgnorePatterns` : `/node_modules/(?!@nestjs/)`), qui les recompile en CommonJS avec `typescript.transpileModule` (identifiant `require` propre au module renommé, `import.meta.url` remplacé par l'URL du fichier). `npm test` reste `jest` et passe sous Node 22 (porte, Big-Blue) comme 24 (CI). Retirer ce transformeur = 47 suites rouges sous Node 22. Note de montée : `docs/montees/2026-11-29-nestjs-11-vers-12.md`.
- React 19 (L192) : Recharts parcourt les enfants d'un graphique avec `react-is`, qui doit avoir la majeure de React (un `react-is` 18 ignorerait sans erreur un fragment autour d'une série) ; depuis Recharts 3 (L193) c'est une dépendance pair, déclarée dans nos `dependencies` (plus d'`overrides`) et gardée par `src/lib/recharts-react-is.test.tsx`. Types : `React.JSX.Element`, jamais `JSX.Element` global. Note de montée : `docs/montees/2026-11-29-react-18-vers-19.md`.
- Recharts 3 (L193) : chaque graphique porte `accessibilityLayer={false}` (activé par défaut en v3 : le `<svg>` devient un arrêt de tabulation `role="application"` sans nom, même sous `aria-hidden`) — vérifié par `src/lib/recharts-accessibility-layer.test.ts`. Une `<Legend>` à plusieurs séries prend `itemSorter={legendInSeriesOrder([...])}` (`lib/chart-theme.ts`), sinon la v3 trie par nom. Au clic d'un secteur de `<Pie>`, la donnée d'origine se lit dans `payload` (la v3 retire `id` du secteur). L'ordre de dessin suit `zIndex` (barres 300, lignes et `ReferenceLine` 400), plus l'ordre du code. Les `formatter`/`labelFormatter` d'infobulle reçoivent `ValueType | undefined` / `ReactNode`. Note de montée : `docs/montees/2026-11-29-recharts-2-vers-3.md`.
- Tailwind 4 (L194) : plus de `tailwind.config.ts` ni de PostCSS ; plugin `@tailwindcss/vite` (vite.config.ts), thème dans le `@theme inline` de `src/index.css` (couleurs reliées aux jetons HSL de `:root`), classes maison (`card`, `btn-*`, `badge-*`, `input`, `stat-*`, `tabular`) en `@utility`. Le préflight v3 gardé là où il se voyait (couleur de bordure, curseur main des boutons, gris des textes indicatifs). Ruptures à connaître : `space-y-*` / `divide-y` posent la marge / bordure SOUS chaque enfant sauf le dernier (un dernier enfant masqué en CSS laisse un écart : prendre `flex flex-col gap-*`) ; la hauteur de ligne de `text-xs`… est relative à la police (une taille imposée en ligne garde 1rem par `lineHeight`) ; renommages `outline-hidden`, `backdrop-blur-xs`, `wrap-break-word`, `pointer-coarse:`, `bg-linear-to-*`. `cn()` (`lib/utils.ts`) passe par tailwind-merge 3, seule majeure qui connaît les classes v4 (la 2.x prenait `bg-linear-to-*` pour une couleur de fond et effaçait le dégradé, L199 ; gardé par `src/lib/cn-tailwind4.test.ts`). Navigateurs : Chrome 111, Safari 16.4, Firefox 128 au moins. Note de montée : `docs/montees/2026-11-29-tailwind-3-vers-4.md`.
- Vite 8 (L195) : bundler Rolldown, minifieur Oxc, plus d'esbuild installé. Découpe des morceaux dans `build.rolldownOptions.output.codeSplitting.groups` (`react-vendor`, `tanstack`, `recharts`) : la forme objet de `manualChunks` n'existe plus. Le HTML précharge (`modulepreload`) les imports statiques de l'entrée, jamais `recharts-*`. Gardé par `frontend/scripts/build-chunks.test.mjs` (L200 : un vrai build dans un dossier jetable, ~0,7 s ; groupes `react-vendor` / `tanstack` / `recharts`, aucun code Recharts préchargé ni dans les imports statiques de l'entrée, filtre `resolveDependencies` testé à part). `plan-data.test.mjs` teste la détection de fuite sur la sortie réelle d'Oxc (`minifySync` réexporté par `vite`, UTF-8 brut). Note de montée : `docs/montees/2026-11-30-vite-6-vers-8.md`.
- Image frontend : aucun contournement musl (L185, L195) ; le lockfile porte `@rolldown/binding-linux-x64-musl` et `lightningcss-linux-x64-musl`, que `npm ci` installe sous Alpine.

## Règles projet (durables)

### Données réelles
- ❌ **JAMAIS de vraies transactions** dans les fixtures, seeds, snapshots de tests, ou dataset démo. Le dataset démo (`/api/demo`) est synthétique : 6 statements recalés au chargement (L63 : les six mois qui précèdent le mois en cours, fixtures d'origine Oct 2025 → Mar 2026, `demo-date-shift.ts`), 5 crédits fictifs (aucun prêt immobilier : L73, un loyer de 1 200 € tient lieu de charge de logement, endettement ~30 % ; le crédit auto CETELEM porte un tableau d’amortissement fictif de 36 échéances, L175, vérifié par `demo-fixtures-amortization.spec.ts`), 2 épargnes fictives, 4 suggestions.
- ❌ Ne pas commit le contenu de `data/finance/` ni de `uploads/`. C'est dans `.gitignore` et ça doit y rester.
- 🔒 **Garde d'écriture** (L206) : `.claude/settings.json` du dépôt pose un hook PreToolUse (Edit|Write|NotebookEdit) qui joue `scripts/garde-donnees.mjs` : code 2 pour tout chemin sous `data/` ou `data-local/` du dépôt — relatif, absolu, avec `../`, par lien symbolique, et le `data/` du dépôt principal depuis un worktree. Un `data/` de sous-dossier (fixtures de test) reste permis. Test : `frontend/scripts/garde-donnees.test.mjs` (Vitest). Le hook ne garde pas Bash : une redirection shell vers `data/` reste à proscrire à la main.

### PIN guard
- ✅ Tout nouvel endpoint **write** (POST/PUT/PATCH/DELETE) doit passer par `PinGuard`. Le guard est global au module racine via `APP_GUARD` ; vérifier que l'endpoint n'est pas dans la whitelist (`/health`, `/events`).
- ✅ Ajouter un test PIN guard sur le endpoint avant de merger. Pattern existant dans `pin.guard.spec.ts`.
- ✅ Mode démo : si `DEMO_FORCED_HOSTS` matche le host, le guard est bypassé ET le mode démo s'active (lecture seule, dataset isolé). Seul l’en-tête `Host` compte (jamais `X-Forwarded-Host`, forgeable) ; `DEMO_FORCED=true` force toute l’instance côté serveur — cf. `backend/src/modules/demo/forced-demo.ts` (L1). Voir `forced_demo_host_pattern.md` (mémoire user).

### Convention nom PDF LBP
- Les PDFs LBP sont nommés `releve_..._YYYYMMDD.pdf` où `YYYYMMDD` est la **date d'émission** (~9 du mois suivant), **pas la période**.
- ✅ Le relevé du mois M est dispo le ~9 de M+1. Si user dit "le mois X manque", vérifier d'abord que le PDF émis le 9 de X+1 existe.
- ❌ Ne PAS utiliser `extractMonthFromFilename` pour deviner la période — il ne reconnaît plus que le pattern `YYYY-MM` explicite (avec tiret) depuis 2026-04-28.
- ✅ La période est dérivée du **mode des dates de transactions** côté backend (`derivePeriodFromTransactions` dans `anthropic.service.ts`), via **unique-day count** (pas tx count) pour gérer le straddle de mois LBP.

### Archivage relevés
- Relevés d'années passées **déplacés** (pas supprimés) dans `data/finance/statements/archive/<YYYY>/<YYYY-MM>.json`.
- `getAllStatements()` ne lit que la racine — comportement souhaité, l'archive n'est pas exposée par défaut.
- Yearly summary `data/finance/yearly/<YYYY>.json` régénéré depuis TOUS les fichiers de `archive/<YYYY>/` à chaque archivage. Ne pas régresser cette logique.

### Détection sub-credits (loans.service)
Pour découper un crédit revolving en sub-credits :
- Filtrer **débits uniquement**, regex référence `\b\d{8,}\b` qui revient ≥ 2 fois.
- Cluster par montant **±5 %**.
- Garder un cluster seulement si : **≥ 3 mois distincts**, ≤ 1 occurrence/mois en moyenne. Si montant < 30€ → seuil monté à **≥ 4 mois distincts** (sinon les abos polluent).
- Sans ces filtres, un Carrefour Banque se découpe en 48 faux sub-credits.

### Auto-création depuis suggestions Claude
- Whitelist = liste UNIQUE des établissements de crédit `loans/credit-institutions.ts` (`CREDIT_INSTITUTIONS`, `isCreditInstitution`, `findCreditInstitution` ; L44, partagée avec `credit-detection`, grandes banques incluses pour leur crédit immobilier) — toute suggestion hors liste → pas d'auto-création.
- Regex `NOT_A_CREDIT` exclut `\b(COMPTANT|PAIEMENT CB|ACHAT CB|CB CARREFOUR|RETRAIT)\b` même si la regex de matching est large.
- **Matcher standard (`syncStandardLoan`, revu 2026-08-12)** : les identifiants (`contractRef`/`rumRefs`) sont un signal de **renfort, pas une condition** — les libellés bancaires LBP ne portent jamais la référence contrat ("Prélèvement Floa"). L'ancien matcher AND (identifier ET regex) rendait le matching bancaire impossible pour tout loan enrichi depuis un relevé de crédit → 0 occurrence → désactivation massive par `autoDeactivateStaleLoans` (incident 2026-08-12 : 26 800 € d'encours revolving disparus du dashboard en un import). L'ambiguïté multi-crédits même créancier (raison d'être du AND) est résolue par : **débits uniquement** (`amount < 0` — un virement entrant décrémenterait `usedAmount`), **1 occurrence max/mois calendaire** (la plus proche du `monthlyPayment`, mois déjà couverts par une occurrence existante skippés pour l'idempotence au re-run), **cross-loan dedup** (`allocatedTxIds` : 1 tx bancaire ↔ 1 loan).
- **Garde-fou désactivation** : `autoDeactivateStaleLoans` ne désactive JAMAIS un revolving avec `usedAmount > 0` (un encours non soldé ≠ crédit terminé ; c'est presque toujours le matcher qui n'a pas trouvé les prélèvements). Log warn + conservé actif.
- Libellés bancaires SOFINCO : les prélèvements apparaissent sous « CA Consumer Finance » (Sofinco = marque CACF) → `matchPattern` des loans SOFINCO = `SOFINCO|CA\s+CONSUMER`.
- **Tirages (draws, 2026-08-12)** : un virement ENTRANT (`amount > 0`) dont le libellé matche un revolving actif = tirage sur la réserve → occurrence `source: 'draw'` qui **augmente** `usedAmount` (`syncDraws` dans auto-sync). Règle métier (Sylvain) : seules les réserves renouvelables produisent des lignes positives, les crédits classiques ne font que des retraits. Garde-fous : tirage daté ≤ `statementDate` du dernier relevé de crédit ignoré (déjà dans le solde de baseline) ; si plusieurs réserves du même créancier matchent (2 SOFINCO), affectation à la plus grande marge sous plafond + warn — le total reste juste, le relevé de crédit suivant recale la répartition. Les tirages ne sont PAS soumis à l'invariant 1 débit/mois (dédup mensuelle et `detectDuplicates` filtrent `amount < 0`).
- Filtre `PAY_IN_N_PATTERN` (loans/loans-patterns.ts) exclut les paiements échelonnés 2-4 fois (4X CB / FacilyPay / KLARNA 4X / ALMA 3X / PAY LATER) — snooze sans création. Seuil min `MIN_OCCURRENCES_AUTO_CREATE = 5` cumulées.

### Invariant métier "1 débit/mois max par crédit" (APEX 06 — 2026-05-10)

Règle first-class : **un crédit (classic, revolving, installment) n'est JAMAIS débité plus d'une fois par mois calendaire**. Cet invariant est appliqué partout où il a un sens :

- **`addOccurrence`** dédupe par mois (Niveau 2) — garde l'occurrence de plus haute priorité (credit_statement > bank_statement > manual).
- **`detectDuplicates`** : 2 loans actifs partageant ≥1 mois d'occurrence calendaire = forcément doublon (signal `sharesMonth`). S'ajoute au critère mensualité ±5%.
- **`getSuspiciousLoans` critère 3** : un loan actif (classic/revolving) avec `startDate ≤ lastStatementDate` et **aucune occurrence dans le dernier relevé** est suspect → soit terminé, soit doublon. Reason `Absent du dernier relevé` exposé dans la modal Suspects.
- **Reset propre** : `POST /api/auto-sync/reset-loans` purge tous les loans + reset toutes les suggestions à `pending`, replay `autoCreateLoansFromSuggestions` puis `syncLoans` sur les relevés existants. Bouton "Reset" (orange) sur `/loans`. Permet de repartir d'une base saine sans re-uploader les PDFs.

Anti-pattern à NE PAS reproduire : empiler des heuristiques (regex pay-in-N, seuil min occurrences, whitelist creditors) à chaque doublon découvert. Si un doublon apparaît, demander : "y a-t-il une règle métier simple qui éliminerait ce bug à la source ?"

**Exception : les remboursements anticipés (source `early_repayment`, 2026-09-12).** Un virement SORTANT vers le créancier ≥ max(3 × mensualité, 1 000 €) n'est pas une mensualité : il coexiste avec celle du mois (exempt de la dédup Niveau 2 dans les deux sens), décrémente `usedAmount` / 100 % capital, et est **exclu de tout calcul de « mensualité »** (compteurs, graphe charge mensuelle, moyennes). Identifiants contrat/RUM comparés via `normalizeIdentifier` (sans espaces/points/tirets) ; une tx qui porte l'identifiant d'un AUTRE crédit n'est jamais un match regex-only. Rejeu sur un relevé : `POST /api/auto-sync/statements/:id/replay` (idempotent). Vécu : 22 691 € de remboursements ignorés en août 2026.

### Revenu exceptionnel (2026-09-12)

Règle déterministe post-analyse (`analysis/exceptional-income.helper.ts`) : un crédit récurrent `salary` > **3 × médiane** des salaires des relevés précédents (≥ 2 mois) → la transaction porte `exceptionalAmount = montant − médiane`, le crédit récurrent retombe à la médiane. Score, détection de revenu santé et prévisions raisonnent sur `effectiveIncome(t)`. Rejeu sans Claude : `POST /api/statements/:id/exceptional-income`. Vécu : solde de tout compte de 37 k€ classé salaire récurrent (prévisions à 37 k€/mois).

### Synchro robuste 3-sources (APEX 04 — refonte 2026-05-10, étendue APEX 05)

L'app croise 3 sources de données pour un crédit (relevé bancaire, relevé crédit, tableau d'amortissement, contrat installment N×). Pour éviter incohérences/doublons, tout passe par des helpers unifiés :

**Modèle Loan : 3 kinds.** Champ `kind: 'classic' | 'revolving' | 'installment'` (fallback sur `type` pour les loans pré-APEX 05). Le kind détermine la stratégie de matching/synchro :
- `classic` : tableau d'amortissement + mensualités fixes, durée connue
- `revolving` : carte de crédit renouvelable, balance qui varie, occurrences mensuelles
- `installment` : paiement N fois (Cofidis 4XCB, Alma 4X, Klarna 3X, FacilyPay…) avec `installmentSchedule[]` ({dueDate, amount, paid, paidOccurrenceId?}). Échéancier extrait directement du contrat 4XCB au moment de l'import (toutes les dates calculées depuis `signatureDate + delta`).

**1. `findExistingLoan(signals)`** dans `loans.service.ts` — matcher unique avec scoring confidence :
| Confidence | Critère |
|---|---|
| `high` | contractRef match tolérant (lowercase + strip espaces/tirets, substring) |
| `high` | rumNumber match dans rumRefs[] |
| `medium` | creditor exact + monthlyAmount ±5% |
| `low` | description regex match loan.matchPattern |

**2. `mergeLoanPatch(loan, patch, source)`** static, règles priorité par champ :

Priorité sources : `user > amortization > credit_statement > bank_statement > suggestion`.

| Champ | Règle |
|---|---|
| `creditor`, `contractRef` | Preserve user-set, auto-fill si vide. |
| `rumRefs[]` | **Additif** (union dédup-normalisée), jamais écrase. |
| `startDate` | amortization gagne canonical, credit_statement auto-fill si vide. |
| `endDate` | amortization > credit_statement, user override. |
| `initialPrincipal`, `amortizationSchedule` | amortization-only. |
| `monthlyPayment`, `taeg` | toute source non-revolving. |
| `maxAmount`, `usedAmount` | credit_statement-only (revolving). |
| `lastStatementSnapshot` | credit_statement-only. |

**3. `ImportOrchestratorService`** (loans/import-orchestrator.service.ts) — point d'entrée unique pour les 3 paths d'import. Tous appellent `findExistingLoan` AVANT de créer un loan, puis `applyStatementSnapshot` ou `applyAmortizationSchedule` qui délègue à `mergeLoanPatch`.

**4. `computeLoanState(loan, asOfDate?)`** (loans/loans-state.helper.ts + frontend miroir lib/loan-state.ts) — calcul exact du capital restant en alignant chaque occurrence sur la portion `capitalPaid` de la ligne schedule du même mois (vs naïf qui inclut intérêts).

**5. `getLoanHealth(loan)`** + chip 🟢🟡🔴 sur les cards :
- **complete** : amortization OU statement récent (≤60j) ET ≥3 occurrences sur 6 derniers mois
- **partial** : 1-2 critères manquants
- **gap** : 0 statement récent ET ≤1 occurrence

**6. Cleanup pay-in-N rétrospectif** : `GET /api/loans/suspicious` + bouton "Suspects" sur `/loans` détectent les loans probablement créés à tort (≤4 occurrences sur ≤4 mois consécutifs et arrêtés ≥60j, OU name match `PAY_IN_N_PATTERN`). Deux actions : suppression bulk OU **conversion en `kind='installment'`** via `POST /api/loans/:id/convert-to-installment` (reconstruit `installmentSchedule[]` depuis les occurrences détectées). Les `kind='installment'` sont skip de la détection suspect (légitimes par construction).

**7. Import contrat installment** (APEX 05) : `CreditStatementService` distingue désormais "contrat de paiement en N fois" (`installmentDetails != null`) vs relevé mensuel revolving. Le tool Claude retourne l'échéancier complet (`count`, `amount`, `installments[]`, `merchant`, `signatureDate`, `totalAmount`). `ImportOrchestratorService.importInstallmentContract()` crée un Loan `kind='installment'` avec `installmentSchedule[]` directement depuis les dates calculées.

**8. Matcher installment dans `auto-sync`** : pour `kind='installment'`, `syncInstallmentLoan()` parcourt chaque ligne non payée et cherche dans le statement courant une transaction (date ±3j de `dueDate`, amount ±0.50€, creditor pattern). Match exact → `markInstallmentPaid(loanId, lineIndex, paidOccurrenceId)` (idempotent). Aucun risque de doublon/auto-création comme pour `classic`/`revolving`.

Doc complète dans `.claude/output/apex/04-loans-synchro-robust/` et `.claude/output/apex/05-loans-installment-kind/`.

### Santé financière (module `health/`, 2026-08-12)

- **Les chiffres en code, les mots au LLM** : le verdict (rouge/orange/vert) et les 4 blocs (reste à vivre, charge dette, flux tirages, trajectoire) sont calculés par `HealthService` (déterministe, testé). Le LLM ne fait QUE rédiger les conseils depuis des agrégats — jamais de calcul, jamais de libellé de transaction ni `income.label` dans le prompt (test sentinelle le verrouille).
- Endpoints : `GET /api/health-check/diagnostic` · `GET/PUT /api/health-check/thresholds` + `POST .../reset` · `POST/GET /api/health-check/advice`. Le `/api/health` technique (health-status.controller) est distinct — ne pas le toucher.
- Revenus : détection générique par cluster stable ≥ 3 mois hors tirages (`income-detection.helper.ts`) — aucun nom d'employeur en dur ; override manuel `manualMonthlyIncome` dans les seuils prime sur tout.
- Conseils IA **locale** : Ollama local (RTX 5090), modèle `qwen3:32b` (bench 2026-08-12 vs gemma3:27b : meilleure fidélité chiffres + priorisation TAEG ; ~8 s à chaud, ~53 s à froid). Config `OLLAMA_ADVICE_BASE_URL`/`OLLAMA_ADVICE_MODEL` (défaut localhost:11434 — à surcharger si déploiement hors le PC dev). Fail-loud : Ollama down → HTTP 502 explicite, AUCUN fallback cloud.
- Frontend : page `/health` (bandeau verdict + 4 cartes + conseils + drawer seuils), tuile dashboard.
- Les virements vers l'épargne ne comptent pas dans les dépenses courantes du reste à vivre (décision 2026-08-12 : épargner ≠ consommer).

### Détection crédits & N× par LLM local (module `credit-detection/`, 2026-08-12)

- **Tri déterministe AVANT le LLM (L44, règles de Sylvain 2026-10-01, `credit-detection/deterministic-triage.ts`)** : (1) établissement de la liste partagée nommé par TOUS les libellés du cluster → `classic` (suggestion loan), ou `installment` si un libellé porte un indicateur de fractionné (`PAY_IN_N_PATTERN`, nombre lu dans « 4X ») ou si c'est une société BNPL (Klarna, Alma, Pledg) ; les grandes banques (crédit immobilier) ne comptent qu'avec un mot de crédit hors nom de la banque, « alma » qu'accolé à un indicateur, « paypal » seul hors liste ; (2) impôts/DGFIP, trésor public, amendes, loyer, URSSAF, retraits, virements sortants → exclus, jamais abonnement ; (3) ambigus → LLM : établissement mêlé à d'autres libellés, mot de crédit (PRET, MENSUALITE, CREDIT, EMPRUNT…) ou fractionné chez un non-listé, série non mensuelle ; (4) toute autre série mensuelle → `subscription` nommée d'après le libellé nettoyé (`subscriptionNameFromLabel`). Indicateurs de fractionné : `4X`, `4XCB`, `3 FOIS`… Mots de crédit : PRET, MENSUALITE, CREDIT, EMPRUNT, ECHEANCE PRET, LOA, LLD, REMBOURSEMENT. Un libellé d'allure bancaire (FINANC…, CONSUMER, BANK, BANQUE) non tranché par la liste part au LLM (libellés tronqués « CA CONSUMER FINANC »). Nom d'abonnement : processeur en tête (PayPal, Google, SumUp, SQ…) → marchand après « * » ; un cluster dont les libellés donnent plusieurs noms (ou aucun) part au LLM. Grande banque : `matchPattern` = `mortgageBankMatchPattern` (nom ET mot de crédit hors du nom, jamais CONSUMER / PERSONAL FINANCE), aussi pour l'auto-création d'auto-sync, qui exige le mot de crédit dans le libellé. La classification de règle (confidence 1) passe par le même validateur. Le 502 « Ollama indisponible » reste réservé au cas où aucun cluster n'a pu être traité.
- **Trois verrous** : clustering déterministe (par créancier|marchand, sous-séries de montants ±5 %) → tri déterministe, puis classification qwen3:32b local (`OLLAMA_DETECTION_MODEL`) pour les seuls ambigus → validateur déterministe (espacement mensuel, 1/mois, garde créancier existant fuzzy, séries ≥6 occ stables → subscription) → SUGGESTIONS uniquement (bandeau /loans), jamais de création directe.
- **Gardes du validateur (2026-10-01, revue 2026-08-13 #2 #3)** : les gardes « créancier existant » (fuzzy + `findExistingLoan`) testent le creditor LLM (containment fuzzy) **et** `cluster.creditor` déterministe — premier mot du libellé, donc comparé par MOT ENTIER si ≥ 4 caractères, sinon égalité stricte, mots génériques (`permanent`, `pour`…) ignorés. Une suggestion `subscription` est validée PAR SOUS-SÉRIE de montant (`splitByAmount` ±5 %, comme installment : une suggestion par sous-série valide, label suffixé du montant) et exige fraîcheur (`series_ended` > 60 j, par sous-série : ancien tarif ou option résiliée jamais suggérés) + ≥ 2 mois distincts + espacement mensuel (`checkIntervals`). Montant suffixé au libellé seulement si plus d'une sous-série est ÉMISE. Repli montant variable (énergie, conso) : si AUCUNE sous-série n'est émise, une seule série est validée — occurrences postérieures à la dernière sous-série morte (ancien tarif exclu de la médiane), sinon tout le cluster — montant médian, libellé sans suffixe ; pas de repli si une sous-série a été bloquée par l'anti-re-suggestion. Depuis L44, `upsertMany` dédupe les suggestions `subscription` par creditor + montant ±5 % : chaque sous-série émise persiste sa suggestion. Une suggestion `subscription` n'est pas proposée si un abonnement suivi (creditor ou nom) ou une suggestion `rejected`/`snoozed` matche en fuzzy à ±5 % (`existing_subscription`, `subscription_already_dismissed`) — série longue reroutée comprise. Depuis L44 (ex-L43), la même anti-re-suggestion bloque aussi les branches installment et classic/revolving (`loan_already_dismissed`). Seuls les choix de l'UTILISATEUR bloquent : `rejected`, ou `snoozed` avec `resolvedBy: 'user'` — les reports d'auto-sync (`snooze(id, 'auto')`) et les reports historiques sans `resolvedBy` ne bloquent pas (sinon l'échéancier N× de la détection n'était plus fusionné).
- **Exception privacy documentée** : les libellés de transactions partent au LLM de détection — acceptable car strictement local (jamais de fallback cloud). Le module conseils santé reste agrégats-only.
- Endpoints : `POST /api/credit-detection/scan` (bouton /loans, ~2 min) + hook post-import fire-and-forget (résultat dans l import-log). Erreurs par cluster agrégées dans `errors[]` — un Ollama up-mais-cassé donne 200 avec erreurs, l UI les affiche.
- Accept d une suggestion N× : `POST /api/loan-suggestions/:id/accept-installment` → loan kind=installment avec échéancier reconstruit (occurrences seedées, paidOccurrenceId réels).
- Dédup suggestions : par creditor, sauf suggestions installment → creditor+montant arrondi (plusieurs plans simultanés du même créancier coexistent) et suggestions subscription (des deux côtés) → creditor APPROXIMATIF (suite de mots de l'un dans l'autre, sans .com/SAS…) + montant ±5 % (L44 : deux abonnements d'un même opérateur coexistent ; une hausse > 5 % est une nouvelle suggestion, même si l'ancien tarif a été refusé).
- Diagnostic santé : « opérations neutres » (paire entrée/sortie même montant ≤7 j, hors créanciers/épargne) exclues des dépenses courantes (`details.operationsNeutres`).

### Two-phase tool-use Claude
- Phase 1 = `extract_transactions`, Phase 2 = `analyze_finances`. **Toujours vérifier que phase 1 a retourné > 0 transactions** avant de lancer phase 2 — sinon plantage.
- **Pas de `tool_choice` forcé** (L76) : `claude-sonnet-5-5` refuse `{ type: 'tool' }` et `{ type: 'any' }` (400 `tool_choice: type "tool" and "any" are not supported for this model`). Tous les appels qui n'attendent qu'un outil (`extract_transactions`, `analyze_finances`, `extract_credit_statement`, `extract_amortization_schedule`, `categorize_transactions`, `suggest_category_rules`) suivent la même forme, en helpers dans `backend/src/modules/analysis/forced-tool.helper.ts` :
  1. `tool_choice: AUTO_TOOL_CHOICE` (`{ type: 'auto' }`) ;
  2. l'outil porte `strict: true`, avec `additionalProperties: false` sur chaque objet du schéma et un `required` complet (une valeur absente se dit `null` ou chaîne vide, d'où les `type: ['string', 'null']`) ; seules quelques propriétés de masse restent optionnelles (`targetAccountNumber` par transaction, `label`/`asOfDate` des comptes externes) pour ne pas gonfler la sortie ;
  3. le system prompt se termine par `onlyToolInstruction('<outil>')` : « Tu dois répondre en appelant l'outil <outil>, et uniquement lui. » ;
  4. `auto` ne GARANTIT pas l'appel : `runWithToolRetry` relance UNE fois si la réponse n'a aucun `tool_use` du bon nom (hors `max_tokens`, géré par `runWithMaxTokensRetry`), puis `requireToolUse` lève une erreur explicite (`ToolUseMissingError`, ou la classe métier du service). Jamais de parse d'un texte libre. Un refus (`stop_reason: 'refusal'`, HTTP 200) n'est jamais relancé : `requireToolUse` lève `ToolUseRefusedError` (message avec `stop_details.category`).
  5. `output_config: EXTRACTION_OUTPUT_CONFIG` (`{ effort: 'low' }`) sur les six appels : sur Sonnet 5.5 la réflexion adaptative est active par défaut à l'effort `high` et **compte dans `max_tokens`** ; ces extractions / classifications n'ont pas besoin de raisonner longuement. Budgets en conséquence : phase 1 32k (relance 64k), crédit 8k, amortissement 16k (relance 64k), phase 2 16000, auto-catégorisation 8192, suggestions de règles 8192. Chaque appel contrôle `stop_reason === 'max_tokens'` (erreur explicite, ou lot ignoré avec avertissement pour l'auto-catégorisation) : un `tool_use` tronqué ne rend jamais une liste partielle.
  - Pas non plus de `temperature` / `top_p` / `top_k` (valeur non par défaut refusée sur ce modèle) ni de prefill assistant ; pas de `thinking` explicite (adaptatif par défaut, borné par l'effort `low`).
  - Un nouvel appel à outil unique réutilise ces helpers ; `expectAutoStrictCall` (`forced-tool-spec.ts`) vérifie la forme dans les tests de chaque service.
  - `ANALYZE_TOOL.description` peut rester en EN (pas de risque pratique).
- **Titulaire du relevé** (L198) : sous l'API 2026-10-21, la phase 1 a pris le premier nom de la page 1 (adresse d'un tiers) pour `accountHolder`. La consigne vit dans `ACCOUNT_HOLDER_DESCRIPTION` (outil) et le prompt système (« pas le premier nom de la page », chaîne vide en cas de doute). Le nom lu est ensuite contrôlé sans modèle par `resolveAccountHolder` (`analysis/account-holder.helper.ts`, appelé par `AnalysisService.applyAccountHolder` à l'import et à la ré-analyse) : vide, adresse (chiffres, RUE, CEDEX…) ou organisme (BANQUE, CENTRE FINANCIER…) → refusé ; nom sans aucun mot commun avec le titulaire établi (≥ 2 relevés précédents, variantes regroupées) → refusé ; refusé = titulaire établi, sinon `Unknown`. Le journal ne cite aucun nom. Limite : sans historique, un nom de personne plausible mais faux n'est pas détectable.
- **Titulaire écarté, à l'écran (L202)** : le nom lu écarté reste sur le relevé (`accountHolderReview` : `read`, `reason`) — sauf rien lu (vide, `Unknown`) — et `StatementSummary.accountHolderToReview` le signale à l'Historique. La page du relevé affiche l'encadré « Titulaire à vérifier » (`components/account-holder-notice.tsx`) ; `POST /api/statements/:id/account-holder` `{ decision: 'use-read' | 'keep' }` (400 / 404 / 409 si rien en attente) : `use-read` pose le nom lu et `accountHolderConfirmedAt` (aussi sur les autres relevés EN ATTENTE dont le nom lu est le même — `sameReadName` : mêmes mots, civilités et ordre près — et plausible : jamais une adresse qui contient le nom validé) ; `keep` retire le signal mais garde le nom lu, laissé de côté (`accountHolderReview.dismissedAt`, plus de marque à l'Historique), choix qui survit à la ré-analyse quand le même nom est relu ; `reopen` revient sur `keep`. Décision qui ne s'applique plus (déjà tranché ailleurs) → 409 ; l'encadré désactive alors ses boutons et propose « Recharger le relevé ». Les messages d'échec sont en français avec leur remède (`decisionErrorText`), jamais le texte brut du navigateur ou du serveur. Un titulaire validé prime sur la fréquence (`establishedHolder` : validation la plus récente) et survit à la ré-analyse du même relevé. « Même titulaire » (`sameHolder`) : une personne de l'un (nom coupé sur ET / OU) a TOUS ses mots dans une personne de l'autre — « DUPONT » = « JEAN DUPONT », « JEAN MARTIN » ≠ « JEAN DUPONT » ; une initiale ne vaut que pour un mot qui commence par elle (« J. DUPONT » = « JEAN DUPONT » ≠ « MARIE DUPONT ») et un prénom composé est un seul mot (« JEAN-PIERRE » ≠ « JEAN »). Mots d'adresse qui sont aussi des noms (PLACE, CHEMIN, COURS, QUAI, ROUTE, BAT) : adresse seulement suivis d'un article, de SAINT ou d'une lettre seule ; « SA » n'est plus un refus (« José Sá »).

### Cache JSON après schema change
- Si un module backend ajoute un champ, le cache JSON existant ne contient pas ce champ → re-fetch peut renvoyer des objets incomplets. **Buster le cache** (suppression du fichier ou bump version) avant rebuild backend.

### Emplacements
- Sources : `~/projects/developpeur/finance-tracker` (Big-Blue). Données réelles : `data/` (`local/run.sh`) ou `data-local/` (`docker-compose.local.yml`), jamais versionnées.
- Prod démo : chart `developpeur-gitops/charts/finance-tracker`, PVC `finance-backend-data` (ns `preprod`).
