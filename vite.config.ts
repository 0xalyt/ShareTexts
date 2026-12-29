import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import type {IncomingMessage, ServerResponse} from 'node:http';
import path from 'path';
import {defineConfig, type Connect, type Plugin, type ViteDevServer} from 'vite';
import {visualizer} from 'rollup-plugin-visualizer';
import {heroFilmAssets, heroFilmDarkAssets, heroFilmPhoneMedia} from './src/lib/heroFilmAssets';

/** Before-paint selection matches the player's theme and phone framing. */
const heroFilmPoster = (): Plugin => ({
  name: 'hero-film-poster',
  transformIndexHtml(_html, context) {
    if (path.basename(context.filename) !== 'index.html') return;
    return [{
      tag: 'meta',
      attrs: {
        name: 'hero-film-posters', 'data-light': heroFilmAssets.poster, 'data-dark': heroFilmDarkAssets.poster,
        'data-light-mobile': heroFilmAssets.mobile.poster, 'data-dark-mobile': heroFilmDarkAssets.mobile.poster,
        'data-phone-media': heroFilmPhoneMedia,
      },
      injectTo: 'head-prepend',
    }];
  },
});

/** Serve the static guides hub at its canonical extensionless URL in dev.
 *  Production does the same (server.ts app.get('/guides'), vercel.json
 *  rewrite). Without this, Vite's SPA fallback returns the app shell for
 *  /guides and the client renders its 404 view on a 200 status. */
const guidesHub = () => ({
  name: 'guides-hub',
  configureServer(server: ViteDevServer) {
    server.middlewares.use((req: IncomingMessage, res: ServerResponse, next: Connect.NextFunction) => {
      const url = (req.url || '').split('?')[0];
      if (url === '/guides' || url === '/guides/') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(fs.readFileSync(path.resolve(__dirname, 'public/guides/index.html')));
        return;
      }
      next();
    });
  },
});

/** Emit the lazy-chunk list for the service worker (P4 STEP 1a).
 *  `dist/precache.json` lists every dynamic-entry file the build produced; the
 *  worker precaches them at install so a tab that was opened under the previous
 *  build can still import its own chunk after a deploy. Without this the chunk
 *  is a 404 and the page can only recover by reloading. */
const precacheManifest = () => ({
  name: 'precache-manifest',
  apply: 'build' as const,
  closeBundle() {
    const manifestPath = path.resolve(__dirname, 'dist/.vite/manifest.json');
    if (!fs.existsSync(manifestPath)) return;
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<string, {
      file: string;
      css?: string[];
      isDynamicEntry?: boolean;
    }>;
    const lazy = new Set<string>();
    for (const entry of Object.values(manifest)) {
      if (!entry.isDynamicEntry) continue;
      lazy.add('/' + entry.file);
      for (const css of entry.css ?? []) lazy.add('/' + css);
    }
    fs.writeFileSync(path.resolve(__dirname, 'dist/precache.json'), JSON.stringify([...lazy], null, 2));
  },
});

// The Freebuff mirror copies the repo into <root>/.freebuff recursively.
// Chokidar compares unix-style absolute paths, so anchor the ignore there.
const freebuffMirror = path.resolve(__dirname, '.freebuff').replace(/\\/g, '/');

export default defineConfig(() => {
  return {
    define: {
      'import.meta.env.VITE_LINK_PREVIEW_AVAILABLE': JSON.stringify(process.env.VERCEL !== '1'),
    },
    plugins: [
      react(),
      tailwindcss(),
      heroFilmPoster(),
      guidesHub(),
      precacheManifest(),
      // Only with ANALYZE=1 (`npm run build:analyze`): a treemap of what is
      // actually in each chunk. The size gate reads the real build instead.
      ...(process.env.ANALYZE
        ? [
            visualizer({ filename: 'audit/bundle.html', template: 'treemap', gzipSize: true, brotliSize: false }),
            // Same data, machine-readable, so a report can name the heaviest
            // modules instead of pointing at a picture.
            visualizer({ filename: 'audit/bundle.json', template: 'raw-data', gzipSize: true, brotliSize: false }),
          ]
        : []),
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    build: {
      // .vite/manifest.json is the input for dist/precache.json (below).
      manifest: true,
      rollupOptions: {
        output: {
          manualChunks: {
            'vendor-react': ['react', 'react-dom'],
            // Motion deliberately has no manual vendor chunk: LazyMotion loads
            // its feature bundle after first render, and an object-form manual
            // chunk would make those features eager again.
            // The wire protocol is lazy through import() in the session
            // factory; deliberately no manual webrtc chunk — object-form manual
            // chunks become eager entries and silently defeat that split.
            // The signaling client only matters once a room opens, but it is
            // a static import of src/lib/socket.ts — so at least keep it in
            // its own long-lived chunk: an app release must not re-download
            // it (hashed + immutable cache), and it parses in parallel.
            'vendor-socket': ['socket.io-client'],
          },
        },
      },
    },
    server: {
      // Reserved .test hostname used only by the browser gate that emulates a
      // public production origin for Chrome's Local Network Access permission.
      allowedHosts: ['sharetexts-lna.test'],
      // The link-preview unfurler lives on the signaling server, not on vite.
      // The client probes same-origin first (correct for server.ts deploys),
      // so every dev/gate run without this proxy logs a console 404 before
      // falling back — noise the browser gates rightly treat as an error.
      // The proxy makes dev match production shape; the worker's graceful
      // fallback answer keeps previews honestly unavailable when unimplemented.
      proxy: {
        ...(process.env.VITE_SIGNALING_URL ? {
          '/api/preview': {
            target: process.env.VITE_SIGNALING_URL,
            changeOrigin: true,
          },
        } : {}),
        // Real device photos are served by the Worker in production; plain
        // vite dev has no handler — proxy same-origin so Nearby cards get
        // Wikimedia-backed portraits instead of falling back to silhouettes.
        '/api/device-image': {
          target: process.env.VITE_SIGNALING_URL || 'https://sharetexts.online',
          changeOrigin: true,
        },
      },
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {
        // The signaling server writes runtime state into the project root
        // (.rooms-total.json — the lifetime rooms counter). Without this,
        // every room creation force-reloads every open page mid-session.
        ignored: [
          '**/.rooms-total.json',
          '**/.rooms-confirmed-total.json',
          // This checkout lives inside a Freebuff mirror that copies the
          // repo INTO itself recursively — node_modules and all, several
          // levels deep. Without the exclusion the watcher scan is hundreds
          // of thousands of files: vite prints ready and then answers
          // nothing for minutes on a contended machine.
          // Anchored absolutely at THIS root — a bare '**/.freebuff/**' also
          // matches every file when the checkout itself lives inside such a
          // mirror (this one does), which silently disables ALL invalidation:
          // vite then serves stale transforms forever and edits never reload.
          `${freebuffMirror}/**`,
          '**/audit/**',
        ],
      },
    },
  };
});