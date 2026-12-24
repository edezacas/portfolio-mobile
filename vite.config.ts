import { text } from 'node:stream/consumers';
import react from '@vitejs/plugin-react';
import { loadEnv, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { defineConfig } from 'vitest/config';
import worker from './worker/index';

const CSP = [
  "default-src 'self'",
  "connect-src 'self' https://api.dropboxapi.com https://content.dropboxapi.com https://data-api.ecb.europa.eu",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ');

/** Only in the build: the development server needs inline scripts. */
const contentSecurityPolicy: Plugin = {
  name: 'content-security-policy',
  apply: 'build',
  transformIndexHtml: () => [
    { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' },
  ],
};

/** Runs the proxy of the published app in the development server. */
const quotes: Plugin = {
  name: 'quotes',
  configureServer: ({ middlewares, config }) => {
    middlewares.use(`${config.base}quotes`, async (request, response) => {
      const { method, headers } = request;
      const body = method === 'POST' ? await text(request) : undefined;
      const init = { method, body, headers: { Origin: headers.origin ?? '' } };
      const answer = await worker.fetch(new Request(`http://${headers.host}/quotes`, init));
      response.writeHead(answer.status, Object.fromEntries(answer.headers)).end(await answer.text());
    });
  },
};

export default defineConfig(({ mode }) => ({
  base: loadEnv(mode, process.cwd()).VITE_BASE || '/',
  plugins: [
    react(),
    contentSecurityPolicy,
    quotes,
    // no runtime caching: only the app's own files are kept, never an answer of Dropbox or the ECB.
    // A new version waits until the user accepts it in the app, or closes it.
    VitePWA({
      injectRegister: 'script-defer',
      manifest: {
        name: 'Portfolio móvil',
        short_name: 'Portfolio',
        lang: 'es',
        display: 'standalone',
        background_color: '#2a1426',
        theme_color: '#2a1426',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      // the glob already takes them
      includeManifestIcons: false,
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        // a file of its own, not a page of the app
        navigateFallbackDenylist: [/\/licencias\.txt$/],
      },
    }),
  ],
  test: { include: ['{src,worker}/**/*.test.{ts,tsx}'], setupFiles: ['src/testing/setup.ts'] },
}));
