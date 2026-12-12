"""iPhone (Safari engine) install test. Run from the repo root:  python3 tests/test_iphone.py
Serves the app the way Cloudflare does (page.html -> /page redirects) and checks the home-screen app
works, works offline, and saves through the share sheet ("Save to Files"). Needs Playwright's webkit."""
import asyncio, http.server, os, sys, threading
from playwright.async_api import async_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); PORT = 8792

class CloudflareLike(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k): super().__init__(*a, directory=ROOT, **k)
    def log_message(self, *a): pass
    def do_GET(self):
        path = self.path.split('?')[0]
        if path.endswith('.html') and path != '/index.html':          # Cloudflare: /convert.html -> /convert
            self.send_response(307); self.send_header('Location', path[:-5]); self.end_headers(); return
        if path == '/index.html':
            self.send_response(307); self.send_header('Location', '/'); self.end_headers(); return
        if '.' not in os.path.basename(path) and path != '/':
            self.path = path + '.html'
        return super().do_GET()

async def main():
    srv = http.server.ThreadingHTTPServer(('localhost', PORT), CloudflareLike)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    fails = []
    def check(n, ok, info=''):
        print(('PASS ' if ok else 'FAIL ') + n, info); fails.append(n) if not ok else None
    ignore = open(os.path.join(ROOT, '.assetsignore')).read()
    check('website never publishes the signing key, notes or tests', all(x in ignore.split() for x in ('android', 'tests', '*.md', '.github', '*.py')))
    try:
        async with async_playwright() as p:
            b = await p.webkit.launch()
            ctx = await b.new_context(**p.devices['iPhone 13'])
            await ctx.add_init_script("""
              navigator.canShare = () => true;
              navigator.share = async d => { window.__shared = d.files.map(f => [f.name, f.size]); };""")
            pg = await ctx.new_page(); errs = []
            pg.on('pageerror', lambda e: errs.append(str(e)))
            url = f'http://localhost:{PORT}/'
            await pg.goto(url)
            meta = await pg.evaluate("""() => ({ capable: document.querySelector('meta[name=apple-mobile-web-app-capable]')?.content,
              title: document.querySelector('meta[name=apple-mobile-web-app-title]')?.content,
              icon: document.querySelector('link[rel=apple-touch-icon]')?.href })""")
            check('iPhone home-screen tags', meta['capable'] == 'yes' and meta['title'] == 'PDF Editor' and meta['icon'], str(meta))
            icon = await pg.request.get(meta['icon'])
            check('home-screen icon loads', icon.ok and icon.headers.get('content-type', '').startswith('image'))
            mf = await (await pg.request.get(url + 'manifest.webmanifest')).json()
            check('install info (manifest) is right', mf['display'] == 'standalone' and mf['icons'])

            ready = await pg.evaluate("() => navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller || 'waiting')")
            await pg.reload(); await pg.wait_for_timeout(500)
            check('offline helper starts in Safari', await pg.evaluate("() => !!navigator.serviceWorker.controller"), str(ready))

            # Save goes through the share sheet on iPhone
            await pg.set_input_files('#filePdf', os.path.join(ROOT, 'tests/fixtures/sample.pdf')); await pg.wait_for_selector('.page canvas')
            await pg.evaluate("() => import('/js/ui.js').then(m => m.downloadBytes(new Uint8Array([37,80,68,70]), 'test.pdf'))")
            shared = await pg.wait_for_function('() => window.__shared'); s = await shared.json_value()
            check('Save on iPhone opens the share sheet (Save to Files)', s and s[0][0] == 'test.pdf', str(s))

            # Convert files through Cloudflare's redirect, online then offline
            await pg.goto(url + 'convert.html'); await pg.wait_for_selector('h1')
            check('Convert files opens through the redirect', await pg.text_content('h1') == 'Convert files')
            check('no page errors', not errs, '; '.join(errs)[:300])
            await b.close()
            # Offline through Cloudflare's redirects. (Playwright's WebKit can't fake "offline" with a
            # service worker at all, even on a 3-line test page, so this part runs in Chromium.)
            b = await p.chromium.launch(); ctx = await b.new_context(); pg = await ctx.new_page()
            await pg.goto(url); await pg.evaluate("() => navigator.serviceWorker.ready.then(() => 1)")
            await pg.reload(); await pg.wait_for_timeout(1000)
            await ctx.set_offline(True)
            for path, sel, want in (('', '#welcome h1', 'PDF Editor'), ('convert.html', 'h1', 'Convert files')):
                try:
                    await pg.goto(url + path); await pg.wait_for_selector(sel, timeout=8000)
                    check(f'works offline: {path or "home"}', want in await pg.text_content(sel))
                except Exception as e:
                    check(f'works offline: {path or "home"}', False, str(e)[:160])
            await b.close()
    finally: srv.shutdown()
    print('ALL PASSED' if not fails else f'{len(fails)} FAILED'); sys.exit(1 if fails else 0)
asyncio.run(main())
