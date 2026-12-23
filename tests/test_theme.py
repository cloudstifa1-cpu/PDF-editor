"""Look-and-feel test (EverLife theme). Run from the repo root:  python3 tests/test_theme.py"""
import asyncio, os, subprocess, sys, time
from playwright.async_api import async_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); PORT = 8794

CONTRAST = """sel => { const lum = s => { const [r,g,b] = s.match(/\\d+(\\.\\d+)?/g).slice(0,3).map(v => { v /= 255; return v <= .03928 ? v/12.92 : ((v+.055)/1.055)**2.4; }); return .2126*r+.7152*g+.0722*b; };
  const el = document.querySelector(sel); let bgEl = el, bg;
  while (bgEl) { bg = getComputedStyle(bgEl).backgroundColor; if (!/rgba\\(.*, 0\\)|transparent/.test(bg)) break; bgEl = bgEl.parentElement; }
  if (!bgEl) bg = 'rgb(11,14,18)';
  const a = lum(getComputedStyle(el).color), b = lum(bg); return (Math.max(a,b)+.05)/(Math.min(a,b)+.05); }"""

async def main():
    srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(1)
    fails = []
    def check(n, ok, info=''):
        print(('PASS ' if ok else 'FAIL ') + n, info); fails.append(n) if not ok else None
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(); pg = await b.new_page(viewport={'width': 380, 'height': 800})
            await pg.goto(f'http://localhost:{PORT}/'); await pg.wait_for_timeout(500)
            txt = await pg.inner_text('#welcome')
            check('company name under the title', 'EVERLIFE SOFTWARE' in txt.upper())
            check('instructions on the opening screen', 'mark up, fill, and sign' in txt and 'Your files stay on your device' in txt)
            check('no version line on screen', 'Version' not in await pg.inner_text('body'))
            check('only one Open button (top bar), and it says what it opens', await pg.locator('#welcome [data-act="open"]').count() == 0 and 'Word' in await pg.inner_text('#btnOpen'))
            check('Convert files button is short', (await pg.inner_text('#welcome [data-act="convertfiles"]')).strip().upper() == 'CONVERT FILES')
            emoji = await pg.evaluate("() => [...document.querySelectorAll('#welcome .btn, #tools .tool, #menu .btn.row')].filter(b => /\\p{Extended_Pictographic}/u.test(b.textContent)).length")
            check('no icons on home, tool and menu buttons', emoji == 0, f'{emoji} with icons')
            check('tool bar and page counter hidden until a file opens', not await pg.is_visible('#tools') and not await pg.is_visible('#pageInfo'))
            fonts = await pg.evaluate("async () => { await document.fonts.ready; return [document.fonts.check('700 20px Cinzel'), document.fonts.check('400 20px \"EB Garamond\"'), getComputedStyle(document.querySelector('#welcome h1')).fontFamily]; }")
            check('fantasy fonts load from the app (works offline)', fonts[0] and fonts[1] and 'Cinzel' in fonts[2], str(fonts))
            bar = await pg.evaluate("() => getComputedStyle(document.querySelector('#welcome [data-act=\"create\"]')).boxShadow")
            check('hub-style buttons (blue bar on the left)', 'inset' in bar and '63, 176, 224' in bar, bar)
            for sel in ('#welcome .intro', '#welcome .company', '#welcome [data-act="create"]'):
                r = await pg.evaluate(CONTRAST, sel); check(f'bright text {sel}', r >= 7, f'{r:.1f}:1')
            await pg.set_input_files('#filePdf', os.path.join(ROOT, 'tests/fixtures/sample.pdf')); await pg.wait_for_selector('.page canvas')
            check('tool bar shows once a file is open', await pg.is_visible('#tools'))
            await pg.evaluate("() => document.querySelector('#toast').textContent = ''")
            await pg.click('.tool[data-tool="highlight"]'); await pg.wait_for_timeout(300)
            check('a normal tap picks the tool without a bubble', 'Drag over text' not in (await pg.text_content('#toast') or '') and 'active' in await pg.get_attribute('.tool[data-tool="highlight"]', 'class'))
            await pg.locator('.tool[data-tool="pen"]').evaluate("e => e.scrollIntoView({ inline: 'center' })"); await pg.wait_for_timeout(200)
            box = await pg.locator('.tool[data-tool="pen"]').bounding_box()
            await pg.mouse.move(box['x'] + 20, box['y'] + 20); await pg.mouse.down(); await pg.wait_for_timeout(700); await pg.mouse.up()
            await pg.wait_for_timeout(100)
            check('long press shows what the tool does', len(await pg.text_content('#toast') or '') > 5 and await pg.is_visible('#toast'), await pg.text_content('#toast'))
            check('long press does not switch the tool', 'active' in await pg.get_attribute('.tool[data-tool="highlight"]', 'class'))
            r = await pg.evaluate(CONTRAST, '#toast'); check('tool bubble is bright and readable', r >= 7, f'{r:.1f}:1')
            name_w = await pg.evaluate("() => document.querySelector('#docName').getBoundingClientRect().width")
            check('file name has room in the top bar', name_w >= 60, f'{name_w:.0f}px')
            for sel in ('#pageNum', '.tool.active span', '#btnOpen', '#btnOpen small'):
                r = await pg.evaluate(CONTRAST, sel); check(f'bright enough {sel}', r >= 7, f'{r:.1f}:1')
            left = [f for f in ('css/app.css', 'convert.html', 'index.html') if any(c in open(os.path.join(ROOT, f), encoding='utf-8').read().lower() for c in ('#f2b544', '242, 181, 68', '242,181,68', '#2b2210', '#2a2112'))]
            check('no old gold left in the app look', not left, str(left))
            await pg.goto(f'http://localhost:{PORT}/convert.html')
            bg = await pg.evaluate("() => getComputedStyle(document.body).backgroundImage")
            check('Convert files uses the same dark/blue look', '15, 40, 54' in bg and 'Cinzel' in await pg.evaluate("() => getComputedStyle(document.querySelector('h1')).fontFamily"))
            await b.close()
    finally: srv.terminate()
    print('ALL PASSED' if not fails else f'{len(fails)} FAILED'); sys.exit(1 if fails else 0)
asyncio.run(main())
