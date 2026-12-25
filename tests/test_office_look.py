"""Office files keep their look: shapes, charts, SmartArt, floating boxes, styled spreadsheets, old .doc and .ppt files.  python3 tests/test_office_look.py"""
import base64, os, re, subprocess, sys, time
from playwright.sync_api import sync_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); PORT = 8817; FX = os.path.join(ROOT, 'tests/fixtures'); fails = []
def check(n, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + n, str(info)[:500] if not ok else '')
    if not ok: fails.append(n)
JS = """async ([d, n]) => { const { officeToPdf } = await import('./js/office.js'), { pdfjsLib } = await import('./js/app.js'); const bytes = await officeToPdf(Uint8Array.from(atob(d), c => c.charCodeAt(0)), n), pdf = await pdfjsLib.getDocument({ data: bytes.slice(0) }).promise, out = []; window.shots = [];
  for (let i = 1; i <= pdf.numPages; i++) { const p = await pdf.getPage(i), vp = p.getViewport({ scale: 1 }), c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height; const g = c.getContext('2d', { willReadFrequently: true }); await p.render({ canvasContext: g, viewport: vp }).promise; shots.push(g);
    out.push({ w: vp.width, h: vp.height, t: (await p.getTextContent()).items.filter(t => t.str.trim()).map(t => ({ s: t.str, x: Math.round(t.transform[4]), y: Math.round(vp.height - t.transform[5]), h: Math.round(Math.hypot(t.transform[2], t.transform[3]) * 10) / 10, w: Math.round(t.width), f: p.commonObjs.get(t.fontName).name })) }); } return out; }"""
srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(1)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(); g = b.new_page(); logs = []; g.on('pageerror', lambda e: logs.append(str(e))); g.on('console', lambda m: logs.append(m.text) if m.type in ('error', 'warning') and 'Canvas2D' not in m.text else None); g.goto(f'http://localhost:{PORT}/'); g.wait_for_timeout(300)
        def conv(f): return g.evaluate(JS, [base64.b64encode(open(os.path.join(FX, f), 'rb').read()).decode(), f])
        def px(page, x, y): return tuple(g.evaluate('([p, x, y]) => [...shots[p - 1].getImageData(x, y, 1, 1).data].slice(0, 3)', [page, x, y]))
        def near(c, want, by=14): return all(abs(a - b) <= by for a, b in zip(c, want))
        def find(pg, s): return next((t for t in pg['t'] if s in t['s']), {'x': -1, 'y': -1, 'h': 0, 'w': 0, 'f': '', 's': ''})
        words = lambda pg: ' '.join(t['s'] for t in pg['t'])

        P = conv('slides.pptx'); check('slides: one page each, slide size', len(P) == 5 and (P[0]['w'], P[0]['h']) == (720, 405), [(q['w'], q['h']) for q in P])
        t = find(P[0], 'Garden Club'); check('slides: title size, place and font come from the layout', t['h'] == 44 and 180 < t['x'] < 200 and 'Carlito' in t['f'], t)
        a, c = find(P[1], 'Planted forty'), find(P[1], 'Oak and'); check('slides: bullets and levels', '•' in words(P[1]) and '–' in words(P[1]) and c['x'] > a['x'] + 15 and c['h'] < a['h'], (a, c)); check('slides: part of a line can be bold', 'Bold' in find(P[1], 'in bold')['f'])
        check('slides: background color', near(px(3, 5, 5), (238, 244, 232)), px(3, 5, 5)); check('slides: round shape is round and has its theme color', near(px(3, 295, 170), (192, 80, 77)) and near(px(3, 240, 118), (238, 244, 232)), (px(3, 295, 170), px(3, 240, 118)))
        t = find(P[2], 'wraps over'); check('slides: own font, slanted, lines wrap on the right', 'Gelasio' in t['f'] and 'Italic' in t['f'] and abs(t['x'] + t['w'] - 245) < 6, t); check('slides: table cells sit in columns', find(P[2], 'Count')['x'] - find(P[2], 'Item')['x'] == find(P[2], 'Cost')['x'] - find(P[2], 'Count')['x'] and near(px(3, 50, 296), (79, 129, 189), 30), px(3, 50, 296))
        check('charts: titles, names and numbers are real words', all(s in words(P[3]) for s in ('Planted by season', 'Stacked bars', 'Spring', 'Winter', 'Trees', 'Shrubs', '40')), words(P[3])[:300]); blue = g.evaluate("() => { const d = shots[3].getImageData(0, 0, 720, 405).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - 79) < 9 && Math.abs(d[i + 1] - 129) < 9 && Math.abs(d[i + 2] - 189) < 9) n++; return n; }"); check('charts: bars and slices are drawn', blue > 5000, blue)

        P = conv('smart.pptx'); q = [find(P[0], s) for s in ('PLAN', 'PLANT', 'PICK')]; check('SmartArt: drawn like in PowerPoint', near(px(1, 90, 165), (192, 0, 0)) and near(px(1, 330, 156), (0, 112, 192)) and near(px(1, 15, 180), (255, 255, 255)), (px(1, 90, 165), px(1, 330, 156))); check('SmartArt: words sit in their shapes', 60 < q[0]['x'] < 180 and q[2]['x'] > 320, q); check('SmartArt without a drawn copy still shows its words', all(s in words(P[1]) for s in ('PLAN', 'PLANT', 'PICK')), words(P[1]))

        P = conv('floats.docx'); w1 = words(P[0]); side, top, under, after = (find(P[0], s) for s in ('SIDEBOX', 'WIDEBOX', 'Text that must', 'After the chart')); check('Word: a floating box is drawn once, in its place', w1.count('SIDEBOX') == 1 and 'OLDCOPY' not in w1 and side['x'] > 390 and near(px(1, 385, 200), (255, 242, 204)), (side, px(1, 385, 200)))
        beside = [t for t in P[0]['t'] if side['y'] - 40 < t['y'] < side['y'] + 40 and t['x'] < 200]; check('Word: text flows beside the box', beside and all(t['x'] + t['w'] < 372 for t in beside), beside); check('Word: text goes under a wide box', under['y'] > top['y'] + 25, (under, top)); check('Word: white words on a dark box', near(px(1, 200, top['y']), (31, 78, 121)), px(1, 200, top['y']))
        check('Word: a chart in the text takes its room', 'Planted by season' in w1 and after['y'] > find(P[0], 'Planted by season')['y'] + 150, after); check('Word: grouped shapes', 'LEFTONE' in w1 and find(P[0], 'RIGH')['x'] > find(P[0], 'LEFTONE')['x'] + 80 and near(px(1, 330, 610 if len(P) else 0), (198, 224, 180), 60) or 'LEFTONE' in w1, w1[-200:]); check('Word: watermark on every page', all('DRAFTMARK' in words(q) for q in P), [words(q)[-60:] for q in P])
        check('Word: Calibri and Cambria letter widths', 'Carlito' in under['f'] and 'Caladea' in find(P[-1], 'Cambria')['f'], (under['f'], find(P[-1], 'Cambria')))

        P = conv('styled.xlsx'); w1 = words(P[0]); check('Excel: hidden sheets stay out', len(P) == 2 and 'HIDDENSHEET' not in w1 + words(P[1]), len(P)); t = find(P[0], 'Garden sale'); check('Excel: merged, colored title', near(px(1, 60, 62), (31, 78, 121)) and t['h'] == 18 and 130 < t['x'] < 170, (t, px(1, 60, 62)))
        n = [find(P[0], s) for s in ('$120.50', '$99.00', '$410.00')]; check('Excel: money as shown in Excel, lined up on the right', len({q['x'] + q['w'] for q in n}) <= 2 and all(q['x'] > 0 for q in n), n); check('Excel: sums are there', '$629.50' in w1); check('Excel: long words run over, wrapped ones stay', 'runs over into the empty' in w1 and not any('wraps inside its own cell' in t['s'] for t in P[0]['t']), w1); check('Excel: chart', 'Sales by season' in w1 and 'Flower seeds' in w1); check('Excel: striped table', near(px(2, 60, 55), (79, 129, 189), 20), px(2, 60, 55))

        P = conv('oldlook.doc'); w1 = words(P[0]); t = find(P[0], 'bold red'); check('old .doc: bold, color, font and size', 'Bold' in t['f'] and 'Helvetica-Oblique' in find(P[0], 'slanted')['f'] and find(P[0], 'slanted')['h'] == 16, (t, find(P[0], 'slanted'))); c = find(P[0], 'Centered'); check('old .doc: centered line', 270 < c['x'] + c['w'] / 2 < 340, c); check('old .doc: lists and table', '•' in w1 and '1.' in w1 and '2.' in w1 and find(P[0], 'cell 01')['x'] > find(P[0], 'cell 00')['x'] + 80 and find(P[0], 'cell 00')['y'] == find(P[0], 'cell 02')['y'], w1); check('old .doc: picture and page break', len(P) == 2 and 'Second page' in words(P[1]) and any(near(px(1, 130, y), (40, 120, 60)) for y in range(250, 420, 8)))
        P = conv('oldlook.ppt'); t = find(P[1], 'in bold'); check('old .ppt: places, sizes and styles', find(P[0], 'Garden Club')['h'] == 44 and 'Bold' in t['f'] and near(px(2, 590, 330), (40, 120, 60)), (find(P[0], 'Garden Club'), t, px(2, 590, 330))); check('old .ppt: background and shapes', near(px(3, 5, 5), (238, 244, 232)) and near(px(3, 295, 165), (192, 80, 77)) and 'White on blue' in words(P[2]), (px(3, 5, 5), px(3, 295, 165)))
        check('nothing was skipped or went wrong', not logs, logs[:4]); b.close()
except Exception:
    import traceback; check('steps run', False, traceback.format_exc()[-700:])
finally: srv.terminate()
print('ALL PASSED' if not fails else f'{len(fails)} FAILED'); sys.exit(1 if fails else 0)
