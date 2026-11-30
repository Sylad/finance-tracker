# Tailwind CSS 3 → 4 : une marge sous un élément masqué, une ligne qui grandit avec la police, une mesure de test sans configuration

Fiche de montée de version. Bibliothèque : `tailwindcss` 3.4.19 → 4.3.5, dans un front React 19.3 + Vite 6.4
(Vitest 5 en jsdom), thème sombre fait de jetons HSL (`--bg: 222 22% 7%`) lus par des couleurs Tailwind, une
vingtaine de classes maison (`card`, `btn-*`, `badge-*`, `input`) écrites en `@apply`. Natures de source entre
crochets : [mesure du 2026-11-29] = joué pendant la montée ; [guide] = guide de montée officiel de Tailwind 4 ;
[outil] = sortie de `npx @tailwindcss/upgrade` ; [déduction] = non démontré à part.

## Méthode de contrôle
Deux serveurs Vite côte à côte sur le même backend de démo : la version 3 (copie de `HEAD`) et la version 4.
Pour chaque page, à 390 et 1440 px : capture pleine page et masque de différence au pixel (pixelmatch), puis
comparaison des boîtes (`getBoundingClientRect`) et des styles calculés de chaque élément. La capture seule ne
suffit pas : sur une page de 262 000 px de haut, Chromium rend une capture abîmée (bloc noir) d'une fois sur
l'autre ; la comparaison des boîtes, elle, est exacte. [mesure du 2026-11-29]

## Symptômes
1. L'outil de montée s'arrête au milieu : « Cannot apply unknown utility class `tabular` ». [outil]
2. Le build reste vert, mais la carte « Relevés récents » du tableau de bord prend 4 px de haut au téléphone.
   [mesure : masque de différence, 390 px]
3. Le score du grand anneau du tableau de bord remonte de 1,6 px, son « / 100 » passe de 16 à 19,2 px de haut.
   [mesure : boîtes, 1440 px]
4. Les tableaux sans padding horizontal sur les en-têtes rétrécissent de 2 px (bilan annuel : 422 → 420 px à
   390 px de large ; anticrénelage du texte différent sur tout le tableau). [mesure]
5. Tests : la mesure de boîte des cibles tactiles (`tailwindcss/resolveConfig` + `tailwind.config.ts`) ne se
   charge plus ; des tests qui lisaient `.badge-info {`, `break-words` ou `[@media(pointer:coarse)]` dans le
   source échouent. [mesure]
6. Sans effet visible : couleurs à opacité écrites en `oklab(... / 0.15)` au lieu de `rgba` (mêmes pixels) ;
   `-rotate-90` devient la propriété `rotate` (bord de l'anneau anticrénelé autrement, 46 pixels) ; `divide-y`
   change l'enfant qui porte la bordure (boîtes de 1 px différentes, mêmes pixels). [mesure]

## Causes
1. L'outil convertit chaque classe de `@layer components` / `utilities` en `@utility`, mais pas une classe de
   `@layer base` ; or `@apply` ne connaît plus que les utilitaires. [guide, outil]
2. `space-y-*` : v3 posait `margin-top` sur chaque enfant sauf le premier (et sautait `[hidden]`) ; v4 pose
   `margin-bottom` sur chaque enfant sauf `:last-child`. Si les derniers enfants sont masqués en CSS (`hidden
   md:flex`), le dernier visible garde sa marge. [guide]
3. `text-xs` donnait `line-height: 1rem` ; v4 donne `calc(1 / 0.75)`, relatif à la taille de police. Une taille
   imposée en ligne (`style={{ fontSize }}`) agrandit désormais la ligne. [source : `tailwindcss/theme.css`]
4. Le préflight v4 remet `padding: 0` sur tous les éléments ; v3 laissait le 1 px que le navigateur met aux
   `th`/`td`. [guide]
5. Plus de configuration JavaScript ni de `resolveConfig` : le thème est en CSS. [guide]

## Corrections
1. `.tabular` passe en `@utility tabular` (au lieu d'une règle de base) ; l'outil peut finir.
2. `@tailwindcss/vite` remplace PostCSS + autoprefixer (préfixes faits par Lightning CSS) ; `tailwind.config.ts`
   devient un `@theme inline` dans `src/index.css`, les couleurs restent `hsl(var(--jeton))`.
3. Préflight v3 gardé là où il se voit : couleur de bordure par défaut (le jeton `--border`, v4 prend
   `currentcolor`), main sur les boutons (v4 : curseur par défaut), texte indicatif gris `#9ca3af` (v4 : couleur du
   texte à 50 %).
4. « Relevés récents » : `flex flex-col gap-1` au lieu de `space-y-1`. Contrôle : sur toutes les pages, à 390,
   768 et 1440 px, aucun autre conteneur `space-*` / `divide-*` dont le dernier enfant soit masqué.
5. Anneau de score : `lineHeight: '1rem'` à côté de la taille imposée.
6. Écart 4 (1 px de padding des `th`) **gardé** : c'est un reste de feuille de style du navigateur, sans effet de
   lecture ; le tableau perd 2 px et le texte bouge de moins de 1,6 px.
7. La mesure de boîte des tests lit maintenant les variables du thème (`theme.css` du paquet, puis le `@theme`
   du projet) : espacement = multiple de `--spacing`, hauteur de ligne = `--text-<taille>--line-height` ; un test
   fixe les valeurs (h-6 = 24 px, text-xs = 16 px…).
8. Renommages faits par l'outil, à connaître : `outline-none` → `outline-hidden` (garde le contour en mode
   contraste forcé), `backdrop-blur-sm` → `backdrop-blur-xs`, `break-words` → `wrap-break-word`,
   `[overflow-wrap:anywhere]` → `wrap-anywhere`, `[@media(pointer:coarse)]:` → `pointer-coarse:` (placée après `lg:`
   dans le CSS, elle l'emporte toujours : vérifié dans la sortie du build), `bg-gradient-to-*` → `bg-linear-to-*`,
   `z-[45]` → `z-45`. L'échelle d'arrondis maison (`rounded` 6 px, `rounded-sm` 4 px) n'est pas renommée : l'outil
   voit qu'elle est surchargée.
9. Le plugin `tailwindcss-animate` est retiré : aucune de ses classes n'était employée (seul `duration-500`, qui
   ne touchait que des transitions).
10. `tailwind-merge` (L199, suite de la revue) : la 2.x, faite pour Tailwind 3, ne connaît pas les classes v4.
   Elle lisait `bg-linear-to-*` comme une couleur de fond : `cn('bg-linear-to-r from-a', 'bg-b')` rendait
   `from-a bg-b`, dégradé effacé sans erreur ; et `outline-hidden` ne cédait pas à `outline-none`. Montée en 3.7
   (faite pour Tailwind 4) ; `src/lib/cn-tailwind4.test.ts` rouge en 2.6.2, vert en 3.7. Aucun des 97 appels
   `cn()` du code ne change de résultat (comparaison v2 / v3, toutes branches activées). Les deux corrections de
   mise en page (points 4 et 5) ont leur test : `recent-statements.test.tsx`, `score-ring.test.tsx`.

## Détection
Masques de différence et comparaison des boîtes sur les 22 routes à 390 et 1440 px, contre la version 3 servie
en parallèle. Rien de ce qui précède ne casse le build ni le type-check.

## Prérequis
Navigateurs : Chrome 111, Safari 16.4, Firefox 128 au moins (`color-mix`, `@property`, couches en cascade).
Image Docker Alpine : le lockfile porte les binaires musl de `@tailwindcss/oxide` et de `lightningcss`, installés
par `npm ci` (build de l'image vérifié).
