// Guides theme bootstrap — runs before paint (blocking <script src>), so a
// saved dark choice is applied with zero flash. CSP-safe: external file,
// no inline script needed. Mirrors src/lib/theme.ts storage conventions
// (sharetext.theme = 'dark' | 'light' | 'system' | null → system).
(function () {
  var media = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)');
  function apply() {
    var saved;
    try { saved = localStorage.getItem('sharetext.theme'); } catch (e) { /* use system */ }
    var dark = saved === 'dark' ||
      (saved !== 'light' && !!media && media.matches);
    document.documentElement.classList.toggle('dark', dark);
    document.documentElement.classList.toggle('light', !dark);
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    document.querySelectorAll('meta[name="theme-color"]').forEach(function (meta) {
      meta.content = dark ? '#181818' : '#fbfbfd';
      meta.removeAttribute('media');
    });
  }
  apply();
  // Some articles place chrome metadata after the pre-paint bootstrap.
  document.addEventListener('DOMContentLoaded', apply);
  if (media) media.addEventListener('change', apply);
  window.addEventListener('storage', function (event) {
    if (event.key === 'sharetext.theme' || event.key === null) apply();
  });
})();
