import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

export default defineConfig({
  // Tailwind 4 (L194) : plugin Vite officiel, à la place de PostCSS + autoprefixer ; sa configuration
  // vit dans src/index.css (@theme).
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    // dist/.vite/manifest.json : la liste des fichiers que le build a produits,
    // lue par scripts/test-nginx-cache.sh pour distinguer les actifs à empreinte
    // d'un fichier copié tel quel dans assets/ (plutôt que deviner par regex).
    manifest: true,
    // `modulepreload` hints on the HTML entry: only the chunks the entry
    // imports statically (rolldown runtime, react-vendor, tanstack, shared
    // utils), so the browser fetches them in parallel with the entry instead
    // of discovering them after it. Under Vite 8 (L195) the HTML deps are
    // exactly those static imports; recharts and route chunks are lazy and
    // must never be preloaded here — the filter keeps that guarantee even if
    // a future Vite widens the list (Vite 6 passed the dynamic import map).
    modulePreload: {
      polyfill: false,
      resolveDependencies: (_filename, deps, { hostType }) =>
        hostType === 'html' ? deps.filter((d) => !/recharts-/.test(d)) : deps,
    },
    // Vite 8 (L195) : le bundler est Rolldown. `rollupOptions` devient `rolldownOptions` et la forme
    // objet de `manualChunks` n'existe plus : la découpe passe par `codeSplitting.groups` (un groupe
    // capture les modules dont le chemin correspond, et leurs dépendances non prises par un groupe de
    // priorité plus haute).
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            // React core stays in the critical path but is split out so it can
            // be cached independently across deploys.
            { name: 'react-vendor', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 3 },
            // TanStack Router/Query are large enough (and cacheable) to live in
            // their own chunk.
            { name: 'tanstack', test: /node_modules[\\/]@tanstack[\\/]/, priority: 2 },
            // Recharts is only used on a few routes (statement, forecast, yearly,
            // savings, loans…). Splitting it out keeps the initial bundle lean.
            { name: 'recharts', test: /node_modules[\\/]recharts[\\/]/, priority: 1 },
          ],
        },
      },
    },
  },
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.VITE_API_TARGET ?? 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
});
