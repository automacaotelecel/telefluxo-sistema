import { defineConfig } from 'vite'
import type { Plugin } from 'vite'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

// No build multipágina, impede que o manifesto Samsung seja injetado em tim.html.
function isolateTimManifest(): Plugin {
  return {
    name: 'telefluxo-tim-manifest-isolation',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const entry = bundle['tim.html'];
      if (!entry || entry.type !== 'asset' || typeof entry.source !== 'string') return;
      entry.source = entry.source.replace(/<link\b[^>]*rel=["']manifest["'][^>]*>/g, (tag) =>
        tag.includes('/tim/manifest.webmanifest') ? tag : ''
      );
    },
  };
}

export default defineConfig({
  plugins: [
    react(),
    isolateTimManifest(),

    VitePWA({
      registerType: 'autoUpdate',
      // A Samsung registra seu SW apenas em main.tsx; a TIM usa /tim-sw.js.
      injectRegister: null,

      manifest: {
        name: 'TeleFluxo',
        short_name: 'TeleFluxo',
        description: 'Sistema inteligente de gestão TeleFluxo',
        theme_color: '#0f172a',
        background_color: '#0f172a',
        display: 'standalone',
        orientation: 'portrait',
        scope: '/',
        start_url: '/',
        icons: [
          {
            src: '/logo2.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any maskable',
          },
          {
            src: '/logo2.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable',
          },
        ],
      },

      workbox: {
        // Incorpora Web Push sem substituir o service worker Workbox da Samsung.
        importScripts: ['/push-handler.js'],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
        globPatterns: ['**/*.{js,css,html,ico,png,svg,webp}'],
        globIgnores: ['tim.html', 'tim/**', 'tim-sw.js', '**/TimPortal-*.js', '**/tim-main-*.js'],
        navigateFallbackDenylist: [/^\/tim(?:\/|$)/, /^\/tim\.html$/],
        maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
      },
    }),
  ],

  build: {
    // Segundo entrypoint isolado. index.html (Samsung) permanece exatamente o mesmo.
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        tim: fileURLToPath(new URL('./tim.html', import.meta.url)),
      },
    },
    sourcemap: false,
    chunkSizeWarningLimit: 2000,
  },
})