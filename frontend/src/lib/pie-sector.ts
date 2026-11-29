/**
 * Donnée d'origine d'un secteur de `<Pie>` reçu au clic (L193). Recharts 3 étale
 * l'entrée sur le secteur SANS son `id` (pour éviter des id DOM en double) : lire
 * `sector.id` rend `undefined` sans erreur. L'entrée entière reste dans `payload`.
 */
export function pieEntry<T>(sector: { payload?: unknown }): T {
  return sector.payload as T;
}
