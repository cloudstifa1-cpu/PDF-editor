// Offline support. App files: try network first (so updates show up), fall back to cache.
// Big library files: cache first (they never change for a given version).
const CACHE = 'pdf-editor-v49';
const SHELL = [
  './', 'index.html', 'convert.html', 'css/app.css', 'manifest.webmanifest',
  'js/app.js', 'js/ui.js', 'js/export.js', 'js/forms.js', 'js/fields.js', 'js/pagewords.js', 'js/takeout.js', 'js/wipe.js', 'js/scrub.js', 'js/doctree.js', 'js/find.js', 'js/marks.js', 'js/ghost.js', 'js/formulas.js', 'js/blanks.js', 'js/boxes.js', 'js/details.js', 'js/textstyle.js', 'js/print.js', 'js/autosave.js', 'js/reader.js', 'js/ocr.js', 'js/create.js', 'js/signature.js',
  'js/pages.js', 'js/convert.js', 'js/compress.js',
  'js/ai.js', 'js/templates.js', 'js/layout.js', 'js/imgedit.js', 'js/pdfimages.js', 'js/office.js', 'js/drawml.js', 'js/charts.js', 'js/slides.js', 'js/sheets.js', 'js/oldword.js', 'js/oldslides.js', 'js/vault.js', 'js/finger.js', 'js/redact.js', 'js/compare.js', 'js/looks.js', 'js/letters.js', 'js/oldoffice.js',
  'vendor/pdf.min.mjs', 'vendor/pdf.worker.min.mjs', 'vendor/pdf-lib.min.js', 'icons/icon-192.png',
];

// Safari (iPhone) refuses a response that was redirected, so store a clean copy.
const clean = async res => res.redirected ? new Response(await res.blob(), { status: res.status, statusText: res.statusText, headers: res.headers }) : res;
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(SHELL.map(async u => {
    const res = await fetch(u, { cache: 'no-cache' }); if (res.ok) await c.put(u, await clean(res));
  }))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const isVendor = url.pathname.includes('/vendor/');
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    if (isVendor) {
      const hit = await cache.match(e.request);
      if (hit) return hit;
      const res = await clean(await fetch(e.request));
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    }
    try {
      const res = await clean(await fetch(e.request, { cache: 'no-cache' }));   // always check for a newer app
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    } catch {
      return (await cache.match(e.request, { ignoreSearch: true }))
        || (e.request.mode === 'navigate' ? await cache.match('index.html') : Response.error());
    }
  })());
});
