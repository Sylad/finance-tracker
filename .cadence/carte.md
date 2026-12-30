# Carte — finance-tracker

## Écrans
- **404** (`components/not-found.tsx`, `defaultNotFoundComponent`) : « Page introuvable » + lien vers le tableau de bord, visible seulement une fois connecté (Root redirige vers /login avant).
- **Titres d'onglet** (`components/layout/page-title.ts`) : « <libellé de navigation> — Finance Tracker » sur correspondance EXACTE d'une page ; seule sous-page : `/history/<id>` (« <Mois Année> — Historique », L173 ; liste `SUB_PAGES`). Tout autre chemin, sous-chemin d'une page connue compris (`/plan/x`, `/loans/x`), = « Page introuvable — Finance Tracker ». Connexion : « Connexion — Finance Tracker ».

## Décisions (L169)
- Camemberts de /expenses et du relevé : `aria-hidden` + `rootTabIndex={-1}` ; l'information passe par la légende / liste de catégories. Testés avec un `Pie` simulé qui reproduit le tabindex du `<g>` racine de recharts.
- Cibles ≥ 24 px : classe `min-h-6`, testée par classe (jsdom sans mise en page) dans `components/l169-targets.test.tsx`.
- Bilan annuel : le tableau « Détail mois par mois » défile dans une région nommée, `tabIndex=0`.
- Nouvelle sous-route imbriquée dans le routeur → l'ajouter à `SUB_PAGES`, sinon le test R2 d'app-shell échoue.

## Décisions (L173)
- Titre d'onglet du détail d'un relevé : « <Mois Année> — Historique — Finance Tracker » (« Relevé introuvable — Historique » si absent, titre parent pendant le chargement) ; nom posé par `usePageTitleDetail`, lu par AppShell. README.md (paragraphe L169) décrit ce titre.
- Texte de la Nouveauté L173 : le titre d'onglet est lu par un lecteur d'écran à l'OUVERTURE de la page (URL directe, nouvel onglet, rechargement), pas en navigation interne : l'app n'a ni annonceur de route ni focus déplacé (focus sur BODY après un clic, revue UX L173). Un annonceur de route serait un lot à part, pour toute l'app.

## Décisions (L180, D-1 — échéancier réel d'un crédit, carte Crédits > Tableau d'amortissement)
- `matchDebitsToSchedule` (front `lib/loan-state.ts`, miroir back `loans-state.helper.ts`, mêmes tests des deux côtés) : un prélèvement va à l'échéance de SON mois, ou à celle d'un mois voisin qui n'a AUCUN débit. Un mois voisin déjà prélevé n'est jamais pris : un débit en trop reste non rattaché (compté une fois dans les mensualités, pas dans le capital), jamais de chaîne de décalages.
- Courbe Réel (`lib/amortization-series.ts`) : un point seulement dans un mois où un débit a eu lieu ; il compte chaque échéance rattachée au mois de SON débit (avance comprise). « Dernier prélèvement connu » = mois du dernier débit réel. Une échéance prélevée le mois voisin n'est pas un trou (pas de « aucun prélèvement ») : pas de point ce mois-là, l'infobulle dit « Échéance prélevée en … » / « Prélèvement compté pour l'échéance de/d'… », la phrase « Échéance de/d'X prélevée en Y ».
- Tests de cohérence (`amortization-chart.test.tsx`) : lus sur ce que l'écran rend (phrase, infobulles) contre les débits du jeu.
- Nouveautés compilées à la main (même format que `cadence news build`) quand cadence n'est pas disponible, puis `nouveautes-tailles.mjs` et `npm run plan`.
- L181 : seuls les mois qui portent une MENSUALITÉ prélevée bloquent un rattachement décalé. Un remboursement anticipé seul dans un mois (hors tableau, 100 % capital) ne prend pas la place de l'échéance : la mensualité décalée y est rattachée. Le mois de l'anticipé garde son point Réel (c'est un débit) ; la phrase dit « Échéance de X prélevée en Y ».

## Décisions (L182 — une forme de mois par usage sur /loans)
- `lib/month-label.ts` : `monthLabel` (« juillet 2026 ») pour tout ce qui se lit (infobulles, phrase, note des mois sans relevé, tableau accessible) ; `monthAxisLabel` (« Juil 26 ») réservé aux axes des deux graphiques. Dates de jour (doublons « créé 08/07/2026 ») : `formatDate`.
- Garde de source (`lib/month-label.test.ts`) : fichiers de /loans + modules `@/lib/*` qu'ils importent (hors `month-label` et `utils`) ; interdit le NOM `formatMonth(Short)` (appel, référence, import renommé), l'option `month` textuelle (guillemets ou gabarit), `Intl.DateTimeFormat`, tout nom de mois français en dur. Ses motifs sont eux-mêmes testés sur les contournements connus et sur les usages légitimes.
- Infobulle de « Charge crédits » testée par un `Tooltip` relais (displayName `Tooltip`, recharts le reconnaît) qui garde ses propriétés : `labelFormatter` est appelé comme l'écran l'appelle.
- Nouveautés L179 : captures refaites (axe « Mai 26 ») et texte corrigé ; entrée L182 avec deux captures. Compilées à la main au format de cadence news.

## Décisions (L188 — configuration du compilateur prête pour TypeScript 6, lot « config: true »)
- `backend/tsconfig.json` (type-check, specs comprises) : plus de `baseUrl` ; `rootDir: ".."` (une spec importe `frontend/src/lib/merchant-key.ts`) ; `types: ["node", "jest"]` (TS 6 : `types` vide par défaut). `tsconfig.build.json` : `rootDir: ./src`, `include: ["src"]`, `types: ["node"]` → `dist/main.js` inchangé. Valable sous 5.9.3 (mesuré) et 6.0.3 (mesuré avant la séparation). Garde : `src/build-config.spec.ts`. Base figée `tsc-backend` toujours `{}`.
- `cadence.yaml` : `tsc-backend` fige `backend/tsconfig.build.json` avec `tsconfig.json` (la paire est une seule configuration du compilateur).
- Porte d'un lot `config: true` : il ne touche que les `configs:` de l'analyse, `cadence.yaml`, les tests, `docs/` et `.cadence/`. `package.json`, le verrou, README et `about.tsx` sont du code : la montée des paquets (TypeScript ^6.0.3, `@nestjs/cli` / `@nestjs/schematics` ^12, `overrides` glob ^14.0.6 et `test-exclude > minimatch` ^11.0.9 pour l'audit à 0, `--config` avec `allowOutsidePaths: true` dans le test L49, README / À propos « TypeScript 6 ») va dans un lot ordinaire à créer par le lead, mesures dans `docs/montees/2026-11-29-typescript-5-9-vers-6.md`.

## Décisions (L196 — montée des paquets TypeScript 6 et CLI Nest 12, backend)
- `backend/package.json` : `typescript ^6.0.3`, `@nestjs/cli ^12.0.15`, `@nestjs/schematics ^12.0.17`, `overrides` `glob ^14.0.6` et `test-exclude > minimatch ^11.0.9` → `npm audit` complet à 0. Garde : cas « dépend de TypeScript 6 et de la CLI Nest 12 » de `src/build-config.spec.ts`.
- Test L49 : `--config` vers une copie de `nest-cli.json` avec `allowOutsidePaths: true` (les `typeRoots` venaient de L188). README et À propos : « NestJS 11 + TypeScript 6 ».

## Décisions (L202 — titulaire écarté signalé et validable)
- Écran : page du relevé (`/history/<id>`), encadré « Titulaire à vérifier » sous l'en-tête (`components/account-holder-notice.tsx`), deux choix ; message vert « … est enregistré comme titulaire (n relevés) » après validation. Historique : mention « titulaire à vérifier » sous la banque. Sous-titre : « Titulaire inconnu » au lieu de « Unknown » (`holderLabel`).
- Workflow : import / ré-analyse → `checkStatementHolder` (helper) pose `accountHolderReview` si un nom lu est écarté → l'utilisateur tranche par `POST /api/statements/:id/account-holder` (`use-read` / `keep`) → `decideAccountHolder` ; `use-read` valide aussi les autres relevés en attente au même nom.
- Décisions : le titulaire validé (`accountHolderConfirmedAt`) prime sur la fréquence et sur la ré-analyse du même relevé ; « même titulaire » = inclusion de tous les mots d'une personne (plus un seul mot commun) ; mots d'adresse ambigus refusés seulement en contexte d'adresse. Le nom lu est toujours gardé : la règle se change sans perte, l'utilisateur corrige d'un clic.
- `StatementNotFound` sorti de `statement.$id.tsx` (la fonction de page est au-delà du seuil figé : on n'y ajoute pas de lignes).

## Décisions (L202, corrections des revues code et UX)
- Propagation de `use-read` : seulement aux relevés en attente dont le nom lu est le MÊME (`sameReadName`) et plausible ; jamais une revue « implausible » ni un nom laissé de côté.
- « Même titulaire » : initiale = mot qui commence par elle ; prénom composé = un seul mot (« JEAN-PIERRE DUPONT » ≠ « JEAN DUPONT », aussi pour l'historique).
- `keep` ne supprime plus le nom lu : `accountHolderReview.dismissedAt`, encadré neutre « Nom lu laissé de côté » + « Revenir sur ce choix » (`reopen`) ; survit à la ré-analyse si le même nom est relu.
- Encadré : libellé « Laisser le titulaire inconnu » (plus « Ignorer »), phrase d'action avant le clic, guillemets à espaces insécables, focus sur la confirmation (`role=status`, tabIndex -1), erreurs en français (`decisionErrorText`), 409 → boutons désactivés + « Recharger le relevé », spinner `motion-safe:animate-spin` (ce spinner seulement).

## Décisions (L203 — relevé sans mois précédent)
- Page du relevé (`/history/<id>`) : le relevé du mois calendaire précédent n'est demandé (`GET /api/statements/<id>`) que s'il figure dans la liste `/api/statements` (`usePreviousStatement`, `lib/previous-statement.ts`) : plus de 404 ni d'erreur console sur le plus ancien relevé.
- Ligne sous Débits (`DebitsComparison`, `components/previous-comparison.tsx`, qui porte aussi `DeltaBadge`), un statut par cause (`usePreviousStatement`) : `none` → « Pas de relevé en avril 2026 : importe-le pour comparer les débits. » (gris, lien /upload) ; `list-error` (liste /api/statements en échec, on ne sait pas si le mois existe) → « Comparaison avec avril 2026 non chargée : … Recharge la page. » ; `unreadable` (listé mais GET en échec) → « Relevé d’avril 2026 illisible : réimporte-le … ». Les deux échecs : `text-warning` + `role="status"`. Pendant le chargement : rien. Libellés testés mot pour mot (`previous-comparison.test.tsx`, `statement-detail.test.tsx`).
- Mois en milieu de phrase : `monthInSentence` (« avril 2026 ») et `ofMonthInSentence` (« d’avril », « de mai ») dans `lib/utils.ts` ; `formatMonth` (« Avril 2026 ») reste pour les titres et le « vs Avril 2026 » de l'écart.
- Sans mois précédent, aucune catégorie n'est marquée « nouveau » (le badge n'a de sens qu'avec un point de comparaison). « Mois précédent » reste le mois calendaire, pas le dernier relevé existant.
- `docs/qa/expectations.md` : section « relevé le plus ancien » (phrase présente, aucune requête vers le mois précédent).

## Décisions (L204 — tiret omis d'un prénom composé, titulaire à vérifier en démo)
- `sameHolder` : les mots d'un nom qui se suivent, dans l'ordre, comme les parties d'un prénom composé de l'autre nom sont recollés avant la comparaison (`joinCompounds`) : « JEAN PIERRE DUPONT » = « JEAN-PIERRE DUPONT » = « DUPONT JEAN PIERRE » ; restent différents « JEAN-PIERRE DUPONT » / « JEAN DUPONT », « PIERRE JEAN DUPONT » / « JEAN-PIERRE DUPONT », « JEAN PIERRE » / « JEAN-MARC ». `sameReadName` (propagation de `use-read`) n'est pas changé.
- Démo : le DERNIER relevé des fixtures porte `accountHolderReview` (nom lu « Mme Camille Exemple », `differs_from_history`, titulaire affiché « Alex Démo ») ; test `demo-holder-review.spec.ts` (la revue est celle que poserait `resolveAccountHolder` face aux autres relevés). Le rafraîchissement horaire de la démo (`restoreHolderReviews`) remet titulaire et revue des fixtures en place si un visiteur a tranché.
- `docs/qa/expectations.md` : ligne « encadré Titulaire à vérifier » sous `/history/<mois du dernier relevé>`.

## Décisions (L207 — passe qualité de décembre, sans changement de comportement)
- Mesure `cadence analyse` : eslint-backend 183 → 144 (eslint-frontend 121, tsc 0/0 inchangés) ; total 304 → 265. Base NON réécrite (`--ecrire` reste au lead).
- `loans.service.ts` (22 → 1, reste max-lines) : logique pure sortie en helpers sans violation — `loans-identity.helper.ts` (refsMatch, unionRefs, loanKind), `loans-merge-patch.helper.ts` (règles de `mergeLoanPatch`, table des champs écrasés par source), `loans-matcher.helper.ts` (étapes de `findExistingLoan`), `loans-suspicious.helper.ts` (critères 1-3), `loans-duplicates.helper.ts` (détection + fusion), `loans-split.helper.ts` (découpe en sous-crédits). Les méthodes publiques et statiques (`mergeLoanPatch`, `getLoanKind`, `getLoanHealth`…) restent sur `LoansService` comme délégués.
- `auto-sync.service.ts` (14 → 2, restent constructeur à 6 injections et max-lines) : sélection des transactions dans `auto-sync-matching.helper.ts` (`pickStandardLoanTxs`, `matchInstallmentPayments`, `pickSubscriptionTxs`, `allocatedTxIds`, `normalizeIdentifier`, `isEarlyRepayment`).
- `expenses.service.ts` (7 → 1, reste le constructeur) : découpe en fonctions de module dans le même fichier ; prompt Ollama identique au caractère près.
- Nouvelle règle à tenir : un helper extrait doit être SANS violation (un fichier neuf avec violation = clé neuve refusée par le cliquet).

## Décisions (L208 — failles du relevé du 30-12, aucun écran)
- `npm audit fix` sans `--force` : seuls les lockfiles backend et frontend bougent (dépendances de développement). Constat, avant / après et restes : `docs/securite/2026-12-30-failles-connues-L208.md`.
- Dependabot ≠ npm audit : ses 2 hautes ouvertes étaient 110 et 111 (`cross-spawn`, corrigées en 7.1.2) ; la haute `parse5` (112) est écartée par Dependabot (`auto_dismissed`) et justifiée (montée majeure de jsdom, lot à part). Le document porte un tableau à colonnes fixes (alerte, état, paquet, avis, corrigée en, verrouillée, suite, détail), gardé par `frontend/scripts/failles-l208.test.mjs` : le document est daté, une montée ultérieure ne rend pas le test rouge, un retour sous la version annoncée si.
- `git am` d'un patch qui touche `backend/package-lock.json` (fins de ligne CRLF) : `--keep-cr`. Dans un worktree de run, `node_modules` est une copie de main : `npm ci` avant de dire « build et tests verts » sur un lot de lockfiles.
