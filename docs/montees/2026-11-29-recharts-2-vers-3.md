# Recharts 2 → 3 : un clic de camembert muet, un arrêt de tabulation par graphique, une légende retriée

Fiche de montée de version. Bibliothèque : `recharts` 2.15.4 → 3.11.3, dans un front React 19.3 + Vite 6.4
(TanStack Router 1.170, Query 5.108, Vitest 5 en jsdom), type-checké par TypeScript (`tsc -b`, tests
compris). Douze graphiques : courbes, aires, barres empilées, barres + courbe (`ComposedChart`), deux
camemberts. Natures de source entre crochets : [mesure du 2026-11-29] = joué pendant la montée ;
[guide] = guide de migration 3.0 du wiki Recharts ; [source] = lu dans `node_modules/recharts/lib` 3.11.3 ;
[déduction] = non démontré à part.

## Symptômes
1. Type-check rouge, onze erreurs, toutes dans des `formatter` / `labelFormatter` d'infobulle typés
   `(v: number, name: string)` ou `(m: string)`, et un `onClick` de `<Pie>` qui lisait `d.category`.
   [mesure du 2026-11-29]
2. **Piège muet** : au clic sur une part de camembert, le champ `id` de la donnée n'est plus sur l'objet
   reçu. Un `onClick={(d) => select(d.id)}` reçoit `undefined` : la part ne se sélectionne plus, sans
   erreur. [source : `Pie.js`, `delete entryWithoutId.id` — « id … never spread on rendered elements to
   avoid duplicate DOM ids. The raw entry, id included, stays available through `payload` »] [mesure :
   test de clic rouge avec l'ancien code]
3. Chaque graphique devient un arrêt de tabulation : `<svg tabindex="0" role="application">` sans nom
   accessible, y compris sous un conteneur `aria-hidden="true"`. [mesure du 2026-11-29, Playwright :
   1 élément `tabindex=0` par graphique en v3, 0 en v2] [guide : `accessibilityLayer` vaut `true` par défaut]
4. Légende réordonnée par nom : « ALMA 4X » passe devant « CETELEM » alors que les barres empilées gardent
   leur ordre. [mesure : captures avant/après de la page des crédits] [guide : « the default order may have
   changed », `itemSorter` par défaut `'value'`]
5. Ligne de référence passée DEVANT les barres (en v2 elle était dessous, déclarée avant elles).
   [mesure : masque de différence des captures] [source : `DefaultZIndexes` — barres 300, `ReferenceLine`
   400 par défaut]
6. Tests : un mock qui écrivait `Line.defaultProps.isAnimationActive` plante au chargement (plus de
   `defaultProps`) ; des sélecteurs `.recharts-xAxis .recharts-cartesian-axis-tick` ne trouvent plus les
   étiquettes, rendues dans une couche à part `.recharts-xAxis-tick-labels` ; un `mouseMove` suivi d'une
   lecture synchrone de l'infobulle échoue (survol traité à l'image suivante). [mesure du 2026-11-29]
7. Sans effet visible : barres de hauteur nulle plus dessinées (72 → 28 rectangles dans le DOM, même
   image) ; bords des barres arrondis différemment (± 1 px). [mesure du 2026-11-29]

## Causes
1. Types d'infobulle resserrés : `Formatter` reçoit `value: ValueType | undefined`, `name: NameType |
   undefined`, `labelFormatter` reçoit un `ReactNode`. [source : `types/component/DefaultTooltipContent.d.ts`]
2. Secteur de `Pie` : la donnée est étalée sur le secteur SAUF `id` ; elle reste entière dans `payload`.
3. `accessibilityLayer` activé par défaut depuis 3.0. [guide]
4. `Legend.itemSorter` par défaut `'value'`. [guide, types]
5. Système de `zIndex` (3.4) : l'ordre de dessin suit des couches fixes, plus l'ordre du code. [guide]
6. Composants en fonctions sans `defaultProps` ; couches z-index portalisées ; souris temporisée par
   `requestAnimationFrame` (`throttleDelay: 'raf'`). [source]
7. `react-is` est devenu une dépendance PAIR de Recharts (`peerDependencies`), plus une dépendance
   propre. [mesure : `npm view recharts@3 peerDependencies`]

## Détection
1. `npx tsc -b` après la montée : symptôme 1.
2. Lire le guide et chercher chaque rupture dans `src/` : `CategoricalChartState`, `Customized`,
   `activeIndex`, `isFront`, `alwaysShow`, `blendStroke`, `payload` de `Legend`, `TooltipProps` dans un
   `content` — aucun ici. `CartesianGrid` sans axe nommé (pas de `xAxisId`/`yAxisId`) : non concerné.
3. Le piège 2 ne se voit ni au type-check ni dans le guide : lire ce que `Pie` passe au clic.
4. Captures avant/après à 390 et 1440 px de chaque page à graphique, **fenêtre fixée à la hauteur de la
   page avant l'attente** : une capture pleine page redimensionne la fenêtre et Recharts 2 rejoue alors
   son animation (graphique vide sur l'« avant ») ; Recharts 3 respecte `prefers-reduced-motion`. Comparer
   le nombre de tracés et le texte des graduations, puis un masque de différence pixel.

## Corrections
1. Formateurs : `formatter={(v, name) => [formatEUR(Number(v)), String(name)]}`,
   `labelFormatter={(m) => monthLabel(String(m))}`.
2. Clic de secteur : lire `d.payload` (`(d.payload as { id?: string }).id`), test de clic avec un
   secteur à la forme de la v3 (sans `id` au premier niveau).
3. `accessibilityLayer={false}` sur chaque graphique (comportement de la v2), vérifié par un test de
   source. Une navigation clavier dans les graphiques serait un lot à part : nom accessible, consigne.
4. `itemSorter` qui rend le rang de la série (`legendInSeriesOrder(dataKeys)`) ; éviter `null`, dont
   l'ordre peut varier d'un rendu à l'autre (types de Recharts).
5. `zIndex={DefaultZIndexes.bar - 1}` sur la ligne de référence qui doit rester sous les barres.
6. Tests : envelopper `Line` dans le mock (`createElement(actual.Line, { ...props, isAnimationActive:
   false })` — un enfant s'inscrit par contexte, pas par type) ; viser `.recharts-xAxis-tick-labels
   .recharts-cartesian-axis-tick-value` ; attendre l'infobulle (`findBy…`).
7. `react-is` déclaré dans nos `dependencies` à la majeure de React, `overrides` retiré ; un test de garde
   vérifie que la copie chargée par Recharts a la majeure de React et reconnaît ses fragments.

## Résultat
Type-check, Vitest et build verts. Huit pages à graphique (tableau de bord, bilan annuel, crédits avec
tableau d'amortissement ouvert, prévisions, santé, épargne, relevé, dépenses), 390 et 1440 px : mêmes
graphiques, mêmes graduations, aucune erreur console nouvelle (les alertes « width(0) and height(0) » du
tableau de bord à 390 px existaient déjà en v2). [mesure du 2026-11-29]
