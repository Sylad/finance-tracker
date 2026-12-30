# Failles connues — relevé du 30 décembre 2026 (L208)

Lot L208, demande D-32 du registre parent (relevé du 30-12 : Dependabot 2 hautes ; npm audit
1 critique et 2 hautes). Règle suivie : production d'abord, `npm audit fix` sans `--force`, aucune
montée majeure ici.

## Avant / après (`npm audit`, 2026-12-30)

Colonnes : critique / haute / modérée / basse.

| Paquet npm | Périmètre | Avant (855628f2) | Après |
|---|---|---|---|
| backend | production (`--omit=dev`) | 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 |
| backend | complet | 0 / 0 / 1 / 1 | 0 / 0 / 2 / 0 |
| frontend | production (`--omit=dev`) | 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 |
| frontend | complet | 1 / 2 / 1 / 0 | 0 / 2 / 0 / 0 |
| racine | production et complet | 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 |

La critique et les deux hautes de npm audit sont toutes dans `frontend`, en dépendances de
développement. Rien à corriger en production.

## Alertes Dependabot (relevées le 2026-12-30)

Les 2 hautes ouvertes de Dependabot sont les alertes 110 et 111, toutes deux sur `cross-spawn` : ce lot
les corrige. Ce ne sont pas les 2 hautes de npm audit (`parse5`, comptée aussi sur `jsdom`) : Dependabot a
écarté seul l'alerte `parse5` (112, `auto_dismissed`, dépendance de développement).

| Alerte | État | Paquet | Avis | Corrigée en | Verrouillée | Suite | Détail |
|---|---|---|---|---|---|---|---|
| 110 | open | `cross-spawn` | GHSA-m6qr-m48x-3xhh | 7.1.0 | 7.1.2 | corrigée | par ce lot : frontend 7.0.6 → 7.1.2, backend déjà en 7.1.2 |
| 111 | open | `cross-spawn` | GHSA-w3gc-668g-rf8f | 7.1.1 | 7.1.2 | corrigée | par ce lot, même montée |
| 112 | auto_dismissed | `parse5` | GHSA-wp8c-jm64-5g84 | 8.1.1 | 7.3.0 | justifiée | voir « Ce qui reste » ; montée majeure de jsdom en lot à part |

Les alertes lisent les lockfiles de `main` : 110 et 111 ne se fermeront qu'une fois ce commit poussé.

Sources et limites. Numéro, état, paquet, gravité et version corrigée : sortie relevée par la revue de L208
pour `gh api "repos/<dépôt>/dependabot/alerts?per_page=5"` (cette session n'a ni `gh` ni remote GitHub).
L'avis de chaque alerte n'a pas été lu sur l'alerte : c'est le seul avis du paquet qui a cette gravité et
cette version corrigée (`https://api.github.com/advisories/<GHSA>`, lus le 2026-12-30). Versions verrouillées (au 2026-12-30) :
`npm ls --package-lock-only`, contrôlées par `frontend/scripts/failles-l208.test.mjs`. Inconnu : l'alerte
Dependabot de l'avis critique GHSA-ghv9-86vm-4v8m (`cross-spawn`, corrigée en 7.1.0, donc couverte par 7.1.2)
n'apparaît pas dans cette sortie ; son numéro et son état n'ont pas été lus.

## Ce qui a changé

`npm audit fix` dans `backend` et `frontend` : seuls les deux `package-lock.json` bougent, et seulement
des entrées de développement.

- **Critique, corrigée** : `cross-spawn` 7.0.6 → 7.1.2 (frontend, tiré par eslint) — GHSA-ghv9-86vm-4v8m,
  GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f, injections de commande sous Windows. Le backend était déjà en 7.1.2.
- `minimatch` 11.0.9 → 11.0.31 (backend et frontend), `brace-expansion` 5.1.0 → 5.1.6.
- `@nestjs/cli` 12.0.15 → 12.1.0 et ses `@inquirer/*` (backend).

## Ce qui reste, et pourquoi

- **Les 2 hautes : une seule faille**, `parse5` 7.3.0 (GHSA-wp8c-jm64-5g84, déni de service sur une paire de
  substitution mal formée), comptée aussi sur `jsdom` 25.0.1 qui le tire. `parse5` n'est corrigé qu'en 8.1.1,
  hors de la plage `^7.1.2` de jsdom 25 : il faut une montée majeure de jsdom. Risque accepté d'ici là :
  jsdom ne sert qu'à Vitest, sur le HTML de nos propres tests ; il est absent du site servi (nginx + `dist/`).
- **2 modérées (backend)** : `minimatch` 11.0.10, version exacte exigée par `@nestjs/cli` 12.1.0 (dernière
  publiée), GHSA-p9q2-3w37-w9wr. Outil de développement, absent de l'image finale (`npm ci --omit=dev`).
  `npm audit` propose de redescendre à `@nestjs/cli` 12.0.11 par `--force` : écarté. Attendre la version suivante.

## Proposé en lot à part

**jsdom 25 → 31.3.0 (frontend, développement)** : ferme les 2 hautes (`parse5` `^8.1.1`). Six majeures d'écart ;
exige Node `^22.22.2 || ^24.15.0 || >=26` (CI et images en Node 24, à vérifier ≥ 24.15). À contrôler : les
110 fichiers de tests Vitest, surtout ceux qui lisent des styles calculés (`src/test/tailwind-box.ts`) ou simulent
`matchMedia`.

Option plus courte : jsdom 27.4.0 suffit à rendre `npm audit` vide côté frontend (essai sur une copie du
lockfile, tests non joués), avec Node `^20.19.0 || ^22.12.0 || >=24.0.0`.
