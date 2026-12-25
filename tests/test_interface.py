"""Menu groups, page counter and tool bar arrows. Run from the repo root:  python3 tests/test_interface.py"""
import os, subprocess, sys, time
from playwright.sync_api import sync_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); PORT = 8797
SHOTS = os.environ.get('SHOTS')
ACTS = 'ai details blackword compare save share print find comments bookmarks reader redo forms ocr organize combine convert layout stamps pdfimages templates compress protect vault create convertfiles closepdf close'.split()
fails = []
def check(n, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + n, info)
    if not ok: fails.append(n)
srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(1)
try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        for name, opts in {'phone': dict(viewport={'width': 360, 'height': 760}, has_touch=True, is_mobile=True),
                           'narrow window': dict(viewport={'width': 390, 'height': 800}),
                           'desktop': dict(viewport={'width': 1280, 'height': 800})}.items():
            c = b.new_context(**opts); g = c.new_page(); errs = []; g.on('pageerror', lambda e: errs.append(str(e)))
            g.goto(f'http://localhost:{PORT}/'); g.wait_for_timeout(400)
            check(f'{name}: no arrows or counter before a file opens', not any(g.is_visible(s) for s in ('#toolsLeft', '#toolsRight', '#pageInfo')))
            g.set_input_files('#filePdf', os.path.join(ROOT, 'tests/fixtures/sample.pdf')); g.wait_for_selector('.page canvas'); g.wait_for_timeout(500)
            i, v, d = (g.locator(s).bounding_box() for s in ('#pageInfo', '#viewer', '#docName'))
            check(f'{name}: page counter shows and is off the page', g.is_visible('#pageNum') and i['y'] + i['height'] <= v['y'], g.inner_text('#pageNum'))
            check(f'{name}: file name has room', d['width'] >= 60, f"{d['width']:.0f}px")
            r = g.evaluate("() => { const t = document.querySelector('#topbar'); return t.scrollWidth <= t.clientWidth; }")
            check(f'{name}: top bar fits', r)
            if SHOTS: g.screenshot(path=f'{SHOTS}/{name}-open.png')
            if name == 'desktop':
                check('desktop: all tools fit, no arrows', not g.is_visible('#toolsLeft') and not g.is_visible('#toolsRight'))
                g.click('#zoomIn')
            else:
                check(f'{name}: right arrow shows there are more tools', g.is_visible('#toolsRight') and not g.is_visible('#toolsLeft'))
                for _ in range(6):
                    if not g.is_visible('#toolsRight'): break
                    g.click('#toolsRight'); g.wait_for_timeout(700)
                e = g.locator('.tool[data-tool="redact"]').bounding_box()
                check(f'{name}: arrow slides to the last tool, then goes away', not g.is_visible('#toolsRight') and g.is_visible('#toolsLeft') and e['x'] + e['width'] <= opts['viewport']['width'])
                if SHOTS: g.screenshot(path=f'{SHOTS}/{name}-end.png')
                g.click('.tool[data-tool="redact"]')
                check(f'{name}: last tool can be picked', 'active' in g.get_attribute('.tool[data-tool="redact"]', 'class'))
                g.click('.tool[data-tool="select"]')
                check(f'{name}: earlier tool can still be picked', 'active' in g.get_attribute('.tool[data-tool="select"]', 'class'))
            g.click('#btnMenu')
            check(f'{name}: every menu feature is still there, once each', sorted(g.eval_on_selector_all('#menu [data-act]', 'e => e.map(x => x.dataset.act)')) == sorted(ACTS))
            check(f'{name}: five headings', g.eval_on_selector_all('#menu h3', 'e => e.map(x => x.textContent)') == ['File', 'Edit', 'Pages', 'Convert', 'Lock'])
            cut = g.eval_on_selector_all('#menu .btn', 'e => e.filter(x => x.scrollWidth > x.clientWidth + 1).map(x => x.textContent)')
            check(f'{name}: no menu words cut off', not cut, str(cut))
            h = g.evaluate("() => { const s = document.querySelector('#menu .sheet-body'); return s.scrollHeight / s.clientHeight; }")
            check(f'{name}: menu is under two screens', h < 2, f'{h:.2f}')
            if SHOTS: g.screenshot(path=f'{SHOTS}/{name}-menu.png')
            g.click('#menu [data-act="vault"]', trial=True)
            check(f'{name}: Close menu stays in reach at the bottom', g.locator('#menu [data-act="close"]').bounding_box()['y'] > 0)
            g.click('#menu [data-act="close"]'); check(f'{name}: Close menu works', not g.is_visible('#menu'))
            check(f'{name}: no errors', not errs, str(errs)); c.close()
        b.close()
finally: srv.terminate()
print('ALL PASSED' if not fails else f'{len(fails)} FAILED'); sys.exit(1 if fails else 0)
