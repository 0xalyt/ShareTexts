/**
 * vite.test.config.ts — the harness config, not the app config.
 *
 * The browser verification gates drive the circle/hop modules in real
 * browsers, and those modules import nothing external — zero npm deps.
 * The app config made every test pay for the whole app anyway: the dep
 * scanner crawled index.html's graph (React, the film assets, everything)
 * at boot while the transform pipeline starved the event loop — on a
 * contended machine "ready in 1554 ms" was a lie, because nothing could
 * be served for minutes afterwards. This config compiles exactly what the
 * tests import, when they import it, and nothing else.
 */
import { defineConfig } from 'vite';

export default defineConfig({
  logLevel: 'warn',
  optimizeDeps: { noDiscovery: true, include: [] },
  server: {
    watch: {
      // This checkout lives inside a Freebuff mirror that recursively
      // copies the repo INTO the repo — node_modules and all, several
      // levels deep. Watching that tree is hundreds of thousands of files
      // and the scan starves the event loop for minutes: vite prints
      // "ready" and then answers nothing. The tests never touch those
      // copies; the watcher has no business there.
      ignored: ['**/.freebuff/**', '**/audit/**'],
    },
  },
});
