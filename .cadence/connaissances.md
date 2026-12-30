# Connaissances du projet

- Dans la copie de revue, les deux node_modules pointent vers le dépôt réel et contiennent les anciennes versions. Utiliser `npm ls --package-lock-only` pour vérifier les versions du lot. (L208, 2026-12-30)
- Dans la copie de revue, Vitest fonctionne avec `--configLoader runner --no-cache` malgré les `node_modules` en lecture seule. (L208, 2026-12-30)
