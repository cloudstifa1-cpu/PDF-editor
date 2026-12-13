"""Convert files (DocFlip inside the PDF Editor) test. Run from the repo root:  python3 tests/test_convert.py
Opens Convert files from the home screen with the internet blocked, runs several conversions and saves each result."""
import asyncio, base64, os, subprocess, sys, time
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8796
FIX = lambda n: os.path.join(ROOT, 'tests', 'fixtures', n)

CASES = [  # file, target chip text, result ending, first bytes of a good result
    ('sample.docx', '.pdf', '.pdf', b'%PDF'),
    ('sample.docx', '.txt', '.txt', None),
    ('sample.docx', '.epub', '.epub', b'PK'),
    ('sample.pdf', 'JPG', '.jpg', b'\xff\xd8'),
    ('sample.xlsx', '.csv', '.csv', None),
    ('sample.csv', '.xlsx', '.xlsx', b'PK'),
]

async def main():
    srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    fails = []
    def check(name, ok, info=''):
        print(('PASS ' if ok else 'FAIL ') + name, info)
        if not ok: fails.append(name)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch()
            ctx = await b.new_context(viewport={'width': 380, 'height': 800}, has_touch=True, is_mobile=True, accept_downloads=True)
            outside = []
            async def block(route):   # no internet: everything must come from the app itself
                if 'fonts.g' not in route.request.url: outside.append(route.request.url)   # decorative font only; falls back offline
                await route.abort()
            await ctx.route(lambda u: not u.startswith(f'http://localhost:{PORT}'), block)
            pg = await ctx.new_page()
            errs = []
            pg.on('pageerror', lambda e: errs.append(str(e)))
            await pg.goto(f'http://localhost:{PORT}/')

            # With a PDF open and unsaved, Convert files opens inside the app: no "leave this page", PDF stays open
            dialogs = []
            pg.on('dialog', lambda d: (dialogs.append(d.message), asyncio.ensure_future(d.dismiss())))
            await pg.set_input_files('#filePdf', FIX('sample.pdf')); await pg.wait_for_selector('.page canvas')
            await pg.evaluate("() => import('/js/app.js').then(m => { m.S.dirty = true; })")
            await pg.click('#btnMenu'); await pg.click('#menu [data-act="convertfiles"]')
            await pg.wait_for_selector('#convertPane', state='visible')
            fr = pg.frame_locator('#convertFrame')
            await fr.locator('h1').wait_for()
            check('Convert files opens inside the app (no page change)', pg.url.rstrip('/').endswith(str(PORT)) and await fr.locator('h1').text_content() == 'Convert files', pg.url)
            check('no "leave this page" warning', not dialogs, str(dialogs))
            await fr.locator('#backToEditor').click()
            await pg.wait_for_selector('#convertPane', state='hidden')
            check('Close brings you back with the PDF still open', await pg.is_visible('.page canvas') and 'sample' in await pg.inner_text('#docName'))
            await pg.evaluate("() => import('/js/app.js').then(m => { m.S.dirty = false; })")
            await pg.goto(f'http://localhost:{PORT}/convert.html')
            check('on its own, the converter still has its Back button', await pg.is_visible('#backToEditor') and 'Back' in await pg.text_content('#backToEditor'))
            acc = await pg.get_attribute('#file', 'accept') or ''
            check('file list greys out what it can\'t convert', all(t in acc for t in ('.docx', '.pdf', 'image/png', '.epub', 'text/csv', 'application/zip')) and 'msword' not in acc and '*/*' not in acc)

            # bright text: the main words must be near-white on the dark page
            ratio = await pg.evaluate("""() => {
              const lum = s => { const [r, g, b] = s.match(/\\d+/g).slice(0, 3).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
              const a = lum(getComputedStyle(document.querySelector('.sub')).color), b = lum(getComputedStyle(document.body).backgroundColor);
              return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); }""")
            check('small text is high contrast (7:1 or more)', ratio >= 7, f'{ratio:.1f}:1')

            for name, chip, end, magic in CASES:
                await pg.set_input_files('#file', FIX(name))
                await pg.locator('#targets .chip', has_text=chip).first.click()
                await pg.click('#go')
                try:
                    await pg.wait_for_selector('#resultList li', timeout=30000)
                    rname = await pg.text_content('#resultList li .nm')
                    async with pg.expect_download() as dl:
                        await pg.click('#resultList li button')
                    data = open(await (await dl.value).path(), 'rb').read()
                    good = rname.endswith(end) and len(data) > 20 and (magic is None or data.startswith(magic))
                    if end in ('.txt', '.csv'):
                        good = good and (b'Raven Test Report' in data if name.endswith('docx') else b'Paper' in data)
                    check(f'{name} -> {end}', good, f'{rname}, {len(data)} bytes')
                except Exception as e:
                    check(f'{name} -> {end}', False, str(e)[:150])

            # pictures: PNG -> JPG, and several pictures -> zip
            from PIL import Image
            png = FIX('pic.png'); Image.new('RGB', (40, 30), (0, 120, 255)).save(png)
            try:
                await pg.set_input_files('#file', png)
                await pg.locator('#targets .chip', has_text='.jpg').first.click(); await pg.click('#go')
                await pg.wait_for_selector('#resultList li')
                check('PNG -> JPG', (await pg.text_content('#resultList li .nm')).endswith('.jpg'))
                await pg.set_input_files('#file', [png, FIX('sample.csv')])
                await pg.locator('#targets .chip', has_text='.zip').first.click(); await pg.click('#go')
                await pg.wait_for_selector('#resultList li')
                check('two files -> one zip', (await pg.text_content('#resultList li .nm')).endswith('.zip'))
            finally:
                os.remove(png)

            check('works with no internet (no outside downloads)', not outside, ', '.join(outside)[:200])
            check('no page errors', not errs, '; '.join(errs)[:300])

            # Android app: Save goes through the app into Downloads
            pg2 = await ctx.new_page()
            await pg2.add_init_script("window.AndroidBridge = { saveFile(n, t, b64) { window.__saved = [n, t, b64.length]; return 'Saved to Downloads: ' + n; } };")
            await pg2.goto(f'http://localhost:{PORT}/convert.html')
            await pg2.set_input_files('#file', FIX('sample.xlsx'))
            await pg2.locator('#targets .chip', has_text='.csv').first.click(); await pg2.click('#go')
            await pg2.wait_for_selector('#resultList li'); await pg2.click('#resultList li button')
            saved = await pg2.wait_for_function('() => window.__saved')
            s = await saved.json_value()
            check('Android app saves into Downloads', s[0].endswith('.csv') and s[2] > 10, str(s))
            await b.close()
    finally:
        srv.terminate()
    print('ALL PASSED' if not fails else f'{len(fails)} FAILED')
    sys.exit(1 if fails else 0)

asyncio.run(main())
