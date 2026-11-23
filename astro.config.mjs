import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';
import tailwindcss from '@tailwindcss/vite';
import { resolveTheme } from './scripts/themes.mjs';
import { writeThemeArtifacts } from './scripts/theme-css.mjs';
import { buildThemeAssets } from './scripts/theme-assets.mjs';

// SSR on Cloudflare Workers. platformProxy lets `astro dev` read bindings
// (D1, R2, vars) from wrangler.jsonc locally.
// Tailwind v4 is wired via its Vite plugin (the old @astrojs/tailwind
// integration is deprecated).

// tulid M2: themes are no longer chosen at build time. Every package theme under src/themes/ (those with a
// theme.json) is compiled into the one Worker through the generated src/themes/registry.ts, and each request picks
// one at runtime. The `#theme` and `#theme-css` aliases are gone. `theme` below is only the configured default,
// stamped into dist/theme.json. The generated files are written for ALL themes and are byte-identical no matter
// which theme this process selected (see the design rule in scripts/theme-css.mjs).
const theme = resolveTheme();
writeThemeArtifacts();

// Stamp every build with the theme it was compiled for. The deploy scripts
// refuse to ship an artifact whose stamp disagrees with the current
// selection — without this, `deploy --skip-build` happily deploys whatever
// design happened to be in dist/, and nothing ever knows.
const themeStamp = {
  name: 'minshop:theme-stamp',
  hooks: {
    'astro:build:done': async () => {
      const { writeFileSync, mkdirSync } = await import('node:fs');
      // fileURLToPath, not URL.pathname: on Windows .pathname gives "/C:/dev/..." and mkdir fails (tulid M0 fix).
      const { fileURLToPath } = await import('node:url');
      mkdirSync(fileURLToPath(new URL('./dist', import.meta.url)), { recursive: true });
      writeFileSync(
        fileURLToPath(new URL('./dist/theme.json', import.meta.url)),
        `${JSON.stringify({ theme: theme.id }, null, 2)}\n`,
      );
    },
  },
};

// tulid M2: the dev-only test/bench routes live in src/dev-routes/ (outside src/pages, so they are never file-routed)
// and are registered ONLY for `astro dev`. A production build never sees them, so their code and route names are not
// in dist/. They keep their own BENCH_ENABLED + loopback guard for the dev server.
const DEV_ROUTES = ['bench', 'auth', 'links', 'tenants', 'platform', 'legacy-probe'];
const devOnlyRoutes = {
  name: 'tulid:dev-only-routes',
  hooks: {
    'astro:config:setup': ({ command, injectRoute }) => {
      if (command !== 'dev') return;
      for (const name of DEV_ROUTES) {
        injectRoute({
          pattern: `/api/dev-${name}`,
          entrypoint: new URL(`./src/dev-routes/dev-${name}.ts`, import.meta.url),
          prerender: false,
        });
      }
      // Underscore paths are not file-routed. This is the only registration, and only for astro dev.
      injectRoute({
        pattern: '/app/_styleguide',
        entrypoint: new URL('./src/features/design/StyleguidePage.astro', import.meta.url),
        prerender: false,
      });
    },
  },
};

// Same port the e2e server uses. `astro dev` here is the Cloudflare workerd runtime (@cloudflare/vite-plugin),
// not a second Node server on 4321. The banner lists local URLs once that server is listening.
// Playwright still passes `--port 8787` (e2e/support/start-server.mjs), which is the same command the suite
// ran before this entry-point work. `server.port` makes a bare `npm run dev` bind that port too.
const devBanner = {
  name: 'tulid:dev-banner',
  hooks: {
    'astro:server:start': async () => {
      try {
        const { fileURLToPath } = await import('node:url');
        const { printDevBanner } = await import('./tools/dev-banner.mjs');
        printDevBanner(fileURLToPath(new URL('.', import.meta.url)));
      } catch (err) {
        console.error('[dev] could not print the local URL banner');
        console.error(err);
      }
    },
  },
};

// tulid M2: each package theme's stylesheet is built as a static asset, /_themes/<id>/<version>/theme.css, into
// public/_themes/ before Astro collects public/ (so it lands in dist/client and is served by the asset layer, outside
// the Worker bundle). Only for `dev` and `build`: `astro check` and `sync` do not need CSS. In `astro dev` the files
// are built once at start, so a new Tailwind class needs a dev-server restart to appear in them.
const themeAssets = {
  name: 'tulid:theme-assets',
  hooks: {
    'astro:config:setup': async ({ command, logger }) => {
      if (command !== 'dev' && command !== 'build') return;
      const built = await buildThemeAssets();
      for (const { href, bytes } of built) logger.info(`theme stylesheet ${href} (${(bytes / 1024).toFixed(1)} KiB)`);
    },
  },
};

export default defineConfig({
  output: 'server',
  // Screenshot runs set STOREPIER_E2E (e2e/support/start-server.mjs). The toolbar is position:fixed and was covering fields.
  devToolbar: { enabled: process.env.STOREPIER_E2E !== '1' },
  // Wrangler/workerd, on the port e2e already uses. `npm run dev` must not fall back to Astro's 4321.
  server: { port: 8787 },
  integrations: [themeStamp, devOnlyRoutes, themeAssets, devBanner],
  // Replaced by the equivalent middleware guard so the bearer-capability
  // /pay/otk_… form can support clients that omit Origin without weakening
  // cookie-authenticated Admin/account forms.
  security: { checkOrigin: false },
  adapter: cloudflare({
    // Keep Cloudflare Images opt-in. The adapter otherwise auto-provisions an
    // IMAGES binding even though minshop stores and serves originals from R2.
    imageService: 'passthrough',
    platformProxy: { enabled: true },
  }),
  // The Tailwind plugin still builds the Admin stylesheet (src/styles/admin.css). The storefront stylesheet is built
  // per theme by themeAssets above.
  vite: {
    plugins: [
      tailwindcss(),
      {
        // Node's HTTP server drops an idle keep-alive socket after 5s. The e2e API fixture keeps one connection
        // for the whole test. c8-blog leaves it idle while the browser renders /blog, then the teardown POST
        // reads ECONNRESET and never reaches the worker (no access log, server still answering other hosts).
        name: 'tulid:dev-keepalive',
        apply: 'serve',
        configureServer(server) {
          return () => {
            const httpServer = server.httpServer;
            if (!httpServer || !('keepAliveTimeout' in httpServer)) return;
            httpServer.keepAliveTimeout = 0;
          };
        },
      },
    ],
    server: {
      // Trace HTML and screenshots land in these folders. Vite treats a new .html file as "page reload …",
      // which Astro logs as `[watch]`. That reload runs while the blog teardown POST is in flight.
      watch: {
        // e2e writes screenshots, and local D1 writes SQLite under .wrangler. Watching either restarts the
        // dev server mid-run, and the next request gets ECONNREFUSED.
        ignored: ['**/e2e-results/**', '**/e2e-report/**', '**/.wrangler/**', '**/dist/**'],
      },
    },
  },
});
