# SDK Anthropic TypeScript 0.91 → 1.x : changement de version d'API (2026-10-21), aucune rupture de code pour des appels Messages + outil

Fiche de montée de version. Bibliothèque : `@anthropic-ai/sdk` 0.91.1 → 1.14.0, côté serveur
(back NestJS CommonJS, Node 22 / 24), en dépendance de production. Usage couvert : `messages.create`
et `messages.stream(...).finalMessage()`, outils clients en `strict: true` avec `tool_choice: auto`,
PDF en bloc `document` base64 dans un message `user`, `output_config.effort`, classes d'erreur
(`APIError`, `AuthenticationError`, `RateLimitError`) ; un client par service, construit avec
`apiKey` seul. Natures de source entre crochets : [mesure du 2026-11-29] = joué pendant la
montée ; [guide] = guide de migration de la version d'API 2026-10-21 ; [changelog] = CHANGELOG du
paquet ; [source] = lu dans le code publié ; [déduction] = non démontré à part.

## Symptômes
1. Aucun ici : build, type-check (`tsc --noEmit`, specs comprises) et Jest verts du premier coup,
   même nombre de suites et de tests avant et après (76 / 1377). [mesure du 2026-11-29]
2. Ce qui change sans bruit : la 1.0.0 envoie `anthropic-version: 2026-10-21` (au lieu de
   `2023-06-01`) et passe la clé en `Authorization: Bearer` (au lieu de `X-Api-Key`). [guide]
   [changelog : 1.0.0 « add support for new API version 2026-10-21 »]
3. `npm install` ajoute quatre dépendances de production transitives : `@opentelemetry/api`,
   `standardwebhooks`, `@stablelib/base64`, `fast-sha256`. Licence du SDK : Apache-2.0 (MIT
   jusqu'en 0.x). [mesure du 2026-11-29 : `package-lock.json`]

## Causes
La 1.0.0 n'est majeure que parce qu'elle suit la version d'API 2026-10-21 ; ses ruptures sont
celles de cette version [changelog] [guide] :
1. API — `temperature`, `top_p`, `top_k` refusés (400) même à leur valeur par défaut, et retirés
   des types ; bloc `document` directement dans un message `assistant` refusé ; `citations` non
   vides sur un `text` d'un message `user` refusées ; champs dépréciés de l'Admin API et de
   l'Analytics API retirés.
2. SDK — `MessageParam` devient une union par rôle (`UserMessageParam | AssistantMessageParam |
   SystemMessageParam`) ; Text Completions retiré ; `betas` retiré des méthodes Models non bêta ;
   compaction côté client retirée du tool runner ; un client ne tient plus qu'un identifiant
   (`apiKey`, `authToken`, `credentials`, `config` ou `profile` : deux à la fois → `TypeError`) ;
   la clé part en `Authorization: Bearer`.

## Détection
1. Chercher dans le code : `temperature|top_p|top_k|extra_body`, `'document'` et la construction
   des messages `assistant`, `citations|search_result`, `MessageParam` (interface qui l'étend,
   accès à `content` sans tester `role`), `completions`, `models.list|retrieve` avec `betas`,
   `toolRunner` / `compactionControl`, `new Anthropic({` avec plusieurs identifiants,
   `X-Api-Key` (proxy, passerelle, journal, bouchon de test). Ici : aucun cas — les tests
   vérifient déjà qu'aucun appel n'envoie `temperature`/`top_p`/`top_k`, les PDF partent dans des
   messages `user`, chaque client reçoit `apiKey` seul, pas de proxy. [mesure du 2026-11-29]
2. Compter avant / après : même nombre de tests Jest, puis type-check : le compilateur trouve les
   ruptures de types (union `MessageParam`, paramètres retirés), pas les valeurs passées par une
   variable étalée ni le rôle d'un bloc `document`. [guide] [mesure du 2026-11-29]
3. Rejouer la suite sans réseau ni clé, pour prouver qu'aucun test n'appelle l'API :
   `env -u ANTHROPIC_API_KEY unshare -rn sh -c 'ip link set lo up && npm test'` (sans le
   loopback, les tests e2e qui ouvrent un serveur local échouent en ENETUNREACH). [mesure du
   2026-11-29 : 1377 / 1377]
4. Démarrer l'appli construite avec les seules dépendances de production (`npm ci --omit=dev`
   dans une copie de `package*.json` + `dist/`) et interroger la santé, avec une clé factice puis
   sans `ANTHROPIC_API_KEY` : 200 les deux fois — en 1.x, `new Anthropic({ apiKey: undefined })`
   ne lève pas (l'identifiant n'est cherché qu'à la requête). [mesure du 2026-11-29]

## Geste
1. `npm install @anthropic-ai/sdk@^1.14.0`, puis `npm ci` pour rejouer le verrou comme la CI.
   [mesure du 2026-11-29]
2. Rien d'autre dans le code ici. Ailleurs, selon les cas du point Détection 1 : supprimer
   `temperature`/`top_p`/`top_k` (sur les modèles 4.7 et suivants l'échantillonnage ne change
   pas ; sur un modèle plus ancien réglé autrement qu'aux valeurs par défaut, c'est un choix de
   produit) ; déplacer un `document` dans un message `user` ; retirer les `citations` du texte
   renvoyé en `user` ; écrire `type X = Anthropic.MessageParam & {…}` au lieu de
   `interface X extends Anthropic.MessageParam` ; garder un seul identifiant par client ; si un
   proxy lit `X-Api-Key`, le poser soi-même (`defaultHeaders: { 'X-Api-Key': key, Authorization:
   null }`) ou changer le proxy. [guide]
3. Mettre à jour le suivi des licences si le projet en tient un (Apache-2.0). [guide]
4. Retour arrière : remettre `^0.91.1` et `npm install` ; le code n'a pas changé. [déduction]

## Versions concernées
`@anthropic-ai/sdk` 1.14.0 (toute 1.x envoie 2026-10-21) ; API version 2026-10-21 ; Node 22.23
(tests, démarrage) ; Jest 30.5, TypeScript 6.0. `npm audit --omit=dev` : 0 faille après.
Node 24 (CI, image) : non vérifié ici. Aucun appel réel à l'API : le comportement du modèle avec
la nouvelle version d'API n'est pas mesuré.

## Source
- Vécu 2026-11-29 : montée du back NestJS d'une application de gestion.
- https://platform.claude.com/docs/en/api/migration-2026-10-21 (sections « Breaking changes » et
  « SDK and CLI changes », onglet TypeScript) ; `CHANGELOG.md` de `@anthropic-ai/sdk` 1.14.0.

## Statut
prouvé (build, type-check, tests, démarrage) ; appel réel non vérifié
