"""Word / Excel / PowerPoint → PDF test. Run from the repo root:  python3 tests/test_office.py
Opens each sample file through the app's Open button and checks the PDF it makes."""
import asyncio, os, subprocess, sys, time
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8798
FIX = lambda n: os.path.join(ROOT, 'tests', 'fixtures', n)

READ = """async () => {
  const { S } = await import('/js/app.js');
  let text = '';
  for (let i = 1; i <= S.pdf.numPages; i++) {
    const tc = await (await S.pdf.getPage(i)).getTextContent();
    text += tc.items.map(t => t.str).join(' ') + '\\n';
  }
  const p1 = await S.pdf.getPage(1), ops = await p1.getOperatorList();
  return { name: S.name, pages: S.pdf.numPages, text, dirty: S.dirty,
           images: ops.fnArray.filter(f => f === 85 || f === 86).length };
}"""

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
            ctx = await b.new_context(viewport={'width': 380, 'height': 800}, has_touch=True, is_mobile=True)
            pg = await ctx.new_page()
            errs = []
            pg.on('pageerror', lambda e: errs.append(str(e)))
            pg.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
            await pg.goto(f'http://localhost:{PORT}/')

            accept = await pg.get_attribute('#filePdf', 'accept')
            check('file list shows Word, Excel and PowerPoint files', all(x in accept for x in ('.docx', '.xlsx', '.pptx', '.csv', 'wordprocessingml')))

            async def open_file(n):
                await pg.evaluate("() => import('/js/app.js').then(m => { m.S.dirty = false; document.querySelector('#toast').textContent = ''; })")
                await pg.set_input_files('#filePdf', FIX(n))
                await pg.wait_for_function(f"() => document.querySelector('#toast').textContent.includes('Made a PDF from {n}')", timeout=20000)
                await pg.wait_for_selector('.page canvas')
                return await pg.evaluate(READ)

            r = await open_file('sample.docx')
            check('Word: opens as PDF with .pdf name', r['name'] == 'sample.pdf', r['name'])
            check('Word: heading, paragraph, bold, bullet kept', all(s in r['text'] for s in ('Raven Test Report', 'First paragraph', 'Bold line here', '•', 'Bullet one')))
            check('Word: table cells kept', all(s in r['text'] for s in ('Name', 'Amount', 'Widget', '42')))
            check('Word: page break makes page 2', r['pages'] == 2 and 'Second page text' in r['text'].split('\n')[1], f"{r['pages']} pages")
            check('Word: picture kept', r['images'] >= 1, f"{r['images']} images")
            check('Word: marked unsaved so Save is offered', r['dirty'] is True)

            # mixed styles inside one line, headers and footers
            r = await open_file('rich.docx')
            pp = await pg.evaluate("""async () => {
              const { S } = await import('/js/app.js'), out = [];
              for (let i = 1; i <= S.pdf.numPages; i++) {
                const p = await S.pdf.getPage(i); await p.getOperatorList(); const tc = await p.getTextContent();
                out.push(tc.items.filter(t => t.str.trim()).map(t => ({ s: t.str, x: t.transform[4], y: t.transform[5], w: t.width, h: t.height, f: p.commonObjs.get(t.fontName).name })));
              } return out; }""")
            p1 = pp[0]
            font = lambda word: next((t['f'] for t in p1 if word in t['s']), 'MISSING')
            for word, want in (('Plain start', 'Caladea-Regular'), ('boldword', 'Caladea-Bold'), ('italicword', 'Caladea-Italic'), ('bothword', 'Caladea-BoldItalic'),
                               ('believ', 'Caladea-Bold'), ('able, H', 'Caladea-Regular'), ('boldinbullet', 'Caladea-Bold'), ('cell plain', 'Caladea-Regular'), ('boldcell', 'Caladea-Bold')):
                check(f'Word: "{word}" keeps its own style', font(word).startswith(want + '-'), font(word))
            it = {k: next(t for t in p1 if k in t['s']) for k in ('bigword', 'blueword', 'un', 'believ', 'able, H', 'spancell', 'lastcell')}
            check('Word: bigger letters stay bigger', it['bigword']['h'] > it['blueword']['h'] * 1.5)
            check('Word: a word that is part bold is not split apart', abs(it['believ']['x'] + it['believ']['w'] - it['able, H']['x']) < 1 and it['believ']['y'] == it['able, H']['y'])
            check('Word: nothing runs off the page', all(t['x'] >= 50 and t['x'] + t['w'] <= 562 and 20 < t['y'] < 780 for q in pp for t in q))
            words = [' '.join(t['s'] for t in q) for q in pp]
            check('Word: page break after text on the same line works', 'beforebreak' in words[0] and 'afterbreak' in words[1])
            check('Word: first page has its own header', 'FirstPageHeader' in words[0] and 'LeftHead' not in words[0])
            hd = {k: next(t for t in pp[1] if k in t['s']) for k in ('LeftHead', 'MidHead', 'RightHead')}
            check('Word: header sits left, middle and right on one line', abs(hd['LeftHead']['x'] - 90) < 3 and abs(hd['MidHead']['x'] + hd['MidHead']['w'] / 2 - 306) < 3 and abs(hd['RightHead']['x'] + hd['RightHead']['w'] - 522) < 3 and len({t['y'] for t in hd.values()}) == 1)
            check('Word: header is on the following page too', 'LeftHead' in words[2])
            check('Word: new section has its own header', 'SectionTwoHeader' in words[-1] and 'LeftHead' not in words[-1])
            squash = [''.join(x.split()) for x in words]
            check('Word: footer page numbers are right on every page', all(f'Page{i + 1}of{len(pp)}' in x for i, x in enumerate(squash)), f'{len(pp)} pages')
            top = max(t['y'] for t in pp[1] if 'afterbreak' in t['s'])
            check('Word: page text starts below the header', top < min(t['y'] for t in hd.values()) - 20)
            check('Word: no lines lost', all(f'Filler line {i} ends' in ' '.join(words) for i in range(45)))
            if os.environ.get('SHOTS'):
                import base64; b64 = await pg.evaluate("async () => { const { S } = await import('/js/app.js'); const b = new Uint8Array(await S.pdf.getData()); let s = ''; for (const c of b) s += String.fromCharCode(c); return btoa(s); }")
                open(os.environ['SHOTS'] + '/rich.pdf', 'wb').write(base64.b64decode(b64))

            # real list numbers
            r = await open_file('lists.docx')
            rows = await pg.evaluate("""async () => {
              const { S } = await import('/js/app.js'), out = [];
              for (let i = 1; i <= S.pdf.numPages; i++) { const m = new Map();
                for (const t of (await (await S.pdf.getPage(i)).getTextContent()).items) if (t.str.trim()) { const y = Math.round(t.transform[5]); m.set(y, [...(m.get(y) || []), { s: t.str, x: t.transform[4] }]); }
                out.push(...m.values()); } return out; }""")
            def label(text):
                for row in rows:
                    for i, t in enumerate(row):
                        if t['s'].strip().startswith(text): return ''.join(x['s'] for x in row[:i]).strip()
                return 'MISSING'
            for text, want in (('first item', '1.'), ('second item', '2.'), ('sub one', 'a)'), ('sub two', 'b)'), ('deep one', '(i)'), ('deep two', '(ii)'), ('sub three', 'c)'),
                               ('third item', '3.'), ('sub again', 'a)'), ('fourth item', '4.'), ('starts at five', '5.'), ('then six', '6.'), ('back to one', '1.'),
                               ('Terms', 'ARTICLE I'), ('legal a', '1.1'), ('legal b', '1.2'), ('legal deep', '1.2.1'), ('Payment', 'ARTICLE II'), ('legal c', '2.1'),
                               ('dot item', '•'), ('circle item', 'o'), ('style number one', '1.'), ('style number two', '2.'), ('list paragraph no mark', ''), ('turned off', ''), ('cell item one', '2.'), ('cell item two', '3.')):
                check(f'Word list: "{text}" is numbered {want or "(nothing)"}', label(text) == want, label(text))
            X = lambda text: next(t['x'] for row in rows for t in row if t['s'].strip().startswith(text))
            second = next(row for i, row in enumerate(rows) if i and rows[i - 1][-1]['s'].startswith('first item'))
            check('Word list: second line lines up under the text', abs(second[0]['x'] - X('first item')) < 1)
            check('Word list: deeper levels sit further in', X('first item') < X('sub one') < X('deep one'))
            check('Word: indented paragraph stays indented', abs(X('indented quote') - 90 - 72) < 1, X('indented quote'))

            # pictures inside table cells
            r = await open_file('tablepics.docx')
            got = await pg.evaluate("""async () => {
              const { S } = await import('/js/app.js'), { OPS } = await import('/vendor/pdf.min.mjs'), out = [];
              const mul = (a, b) => [a[0]*b[0]+a[2]*b[1], a[1]*b[0]+a[3]*b[1], a[0]*b[2]+a[2]*b[3], a[1]*b[2]+a[3]*b[3], a[0]*b[4]+a[2]*b[5]+a[4], a[1]*b[4]+a[3]*b[5]+a[5]];
              for (let i = 1; i <= S.pdf.numPages; i++) {
                const p = await S.pdf.getPage(i), ops = await p.getOperatorList(), pics = []; let m = [1,0,0,1,0,0]; const st = [];
                ops.fnArray.forEach((f, k) => { const a = ops.argsArray[k];
                  if (f === OPS.save) st.push(m); else if (f === OPS.restore) m = st.pop(); else if (f === OPS.transform) m = mul(m, a);
                  else if (f === OPS.paintImageXObject || f === OPS.paintJpegXObject) pics.push({ x: m[4], y: m[5], w: m[0], h: m[3] }); });
                out.push({ pics, text: (await p.getTextContent()).items.filter(t => t.str.trim()).map(t => ({ s: t.str, x: t.transform[4], y: t.transform[5] })) });
              } return out; }""")
            g1 = got[0]; ty = lambda pg_, s: next(t['y'] for t in pg_['text'] if s in t['s']); body = [i for i in g1['pics'] if i['y'] < 700]
            near = lambda a, b: abs(a - b) < 1
            check('Word table: all pictures in the cells are drawn', len(body) == 5, f'{len(body)} of 5')
            check('Word table: picture sizes and shape kept', any(near(i['w'], 100) and near(i['h'], 50) for i in body) and any(near(i['w'], 50) and near(i['h'], 100) for i in body) and any(near(i['w'], 40) and near(i['h'], 20) for i in body))
            check('Word table: too-wide picture is shrunk to its cell', any(near(i['w'], 205.2) and near(i['h'], 102.6) for i in body), str([round(i['w']) for i in body]))
            cen = next(i for i in body if near(i['w'], 50)); check('Word table: centered picture is centered in its cell', near(cen['x'] + 25, 306 + 108))
            cap = next(i for i in body if near(i['w'], 100)); check('Word table: caption and picture keep their order', ty(g1, 'caption above') > cap['y'] + 49 and ty(g1, 'caption below') < cen['y'])
            check('Word table: table inside a table keeps its text', 'nestedone' in r['text'] and 'nestedtwo' in r['text'])
            check('Word table: header picture on every page', all(any(near(i['w'], 40) and i['y'] > 700 for i in q['pics']) for q in got))
            last = got[-1]; big = next((i for i in last['pics'] if near(i['w'], 200)), None)
            check('Word table: big picture moves to the next page whole', len(got) == 2 and big and big['y'] > 54 and ty(last, 'afterbig') < big['y'], f'{len(got)} pages')

            # paper size and margins from the Word file
            r = await open_file('paper.docx')
            got = await pg.evaluate("""async () => { const { S } = await import('/js/app.js'), out = [];
              for (let i = 1; i <= S.pdf.numPages; i++) { const p = await S.pdf.getPage(i), v = p.getViewport({ scale: 1 });
                out.push({ size: [Math.round(v.width), Math.round(v.height)], t: (await p.getTextContent()).items.filter(t => t.str.trim()).map(t => ({ s: t.str, x: t.transform[4], y: t.transform[5], r: t.transform[4] + t.width })) }); }
              return out; }""")
            sizes = [q['size'] for q in got]
            check('Word paper: legal, sideways letter, A4 and small pages keep their size', sizes == [[612, 1008], [792, 612], [595, 842], [595, 842], [300, 400]], str(sizes))
            at = lambda i, s: next(t for t in got[i]['t'] if s in t['s'])
            check('Word paper: left margin comes from the file', [round(at(i, s)['x']) for i, s in ((0, 'legal page'), (1, 'sideways page'), (2, 'a4 page'), (4, 'tiny page'))] == [144, 36, 72, 30])
            check('Word paper: right margin comes from the file', all(t['r'] <= 612 - 72 + 1 for t in got[0]['t'] if 'HEAD' not in t['s']) and all(t['r'] <= 756.5 for t in got[1]['t']) and max(t['r'] for t in got[1]['t']) > 650)
            check('Word paper: top margin comes from the file', 1008 - 144 - 20 < at(0, 'legal page')['y'] < 1008 - 144 and 612 - 36 - 20 < at(1, 'sideways page')['y'] < 612 - 36)
            check('Word paper: margins can change partway down a page', round(at(2, 'narrow part')['x']) == 200 and at(2, 'narrow part')['y'] < at(2, 'a4 page')['y'])
            check('Word paper: header fits the paper on each page', all(abs(at(i, 'HEADMID')['x'] / 2 + at(i, 'HEADMID')['r'] / 2 - c) < 2 for i, c in ((0, 342), (1, 396))))
            check('Word paper: nothing runs off the paper', all(0 <= t['x'] and t['r'] <= q['size'][0] and 0 < t['y'] < q['size'][1] for q in got for t in q['t']))

            # line spacing and space between paragraphs
            r = await open_file('spacing.docx')
            got = await pg.evaluate("""async () => { const { S } = await import('/js/app.js'), out = [];
              for (let i = 1; i <= S.pdf.numPages; i++) out.push((await (await S.pdf.getPage(i)).getTextContent()).items.filter(t => t.str.trim()).map(t => ({ s: t.str, y: t.transform[5] })));
              return out; }""")
            flat = got[0]
            def step(word): i = next(i for i, t in enumerate(flat) if t['s'].startswith(word)); return flat[i]['y'] - flat[i + 1]['y'], flat[i + 1]['y'] - flat[i + 2]['y']
            Y = lambda word: next(t['y'] for t in flat if t['s'].startswith(word))
            near = lambda a, b: abs(a - b) < 0.6
            one = 12 * 1.17
            check('Word spacing: single', all(near(v, one) for v in step('single')), step('single'))
            check('Word spacing: double is twice as far', all(near(v, one * 2) for v in step('double')), step('double'))
            check('Word spacing: exact size', all(near(v, 30) for v in step('exactly')), step('exactly'))
            check('Word spacing: "at least" never squeezes the letters', all(near(v, one) for v in step('atleast')), step('atleast'))
            check('Word spacing: space after and before a paragraph add up', near(Y('gapA') - Y('gapB'), one + 30) and near(Y('gapB') - Y('gapC'), one), Y('gapA') - Y('gapB'))
            check('Word spacing: no gap between list lines of the same style', near(Y('ctxA') - Y('ctxB'), one) and near(Y('ctxB') - Y('afterctx'), one + 15), Y('ctxA') - Y('ctxB'))
            check('Word spacing: a blank line takes one line', 25 < Y('afterctx') - Y('afterblank') < 30, Y('afterctx') - Y('afterblank'))
            check('Word spacing: works in table cells', near(Y('cellB') - Y('cellC') - (Y('cellA') - Y('cellB')), 20 + (12 - 11) * 0.92), (Y('cellA') - Y('cellB'), Y('cellB') - Y('cellC')))
            n = sum(t['s'].startswith('story') for t in got[1])
            check('Word spacing: a double-spaced page holds as many lines as Word', n == 23, f'{n} lines')
            check('Word spacing: no story lines lost', all(any(t['s'] == f'story line {i}' for q in got for t in q) for i in range(60)))

            # fonts, spelled numbers, kept headings, no lone lines, columns, inner tables, table styles, repeated heading rows
            r = await open_file('layout.docx')
            pp = await pg.evaluate("""async () => { const { S } = await import('/js/app.js'), out = [];
              for (let i = 1; i <= S.pdf.numPages; i++) { const p = await S.pdf.getPage(i); await p.getOperatorList();
                out.push((await p.getTextContent()).items.filter(t => t.str.trim()).map(t => ({ s: t.str.trim(), x: t.transform[4], y: t.transform[5], f: p.commonObjs.get(t.fontName).name }))); }
              return out; }""")
            find = lambda w: next(((i, t) for i, q in enumerate(pp) for t in q if t['s'].startswith(w)), (None, None))
            check('Word fonts: Times, Courier and Arial each keep their look', [find(x)[1]['f'] for x in ('timesword', 'courierword', 'arialword')] == ['Times-Roman', 'Courier', 'Helvetica'])
            row = lambda w: ' '.join(t['s'] for t in pp[find(w)[0]] if abs(t['y'] - find(w)[1]['y']) < 1)
            check('Word list: numbers spelled out', row('art two').startswith('Article Two.') and row('part two').startswith('Second part:'), row('art two') + ' / ' + row('part two'))
            check('Word: heading moves with the text under it', find('KeptHeading')[0] == find('undertext')[0] == find('fill 43')[0] + 1)
            wi = find('widowpara')[0]; more = [t for t in pp[wi + 1] if t['s'].startswith('token')]
            check('Word: no lone line at a page end', len({round(t['y']) for t in pp[wi] if 'token' in t['s']}) >= 2 and len({round(t['y']) for t in more}) >= 2)
            check('Word table: heading row repeats on each page', sum(any(t['s'] == 'REPEATHEAD' for t in q) for q in pp) == 2 and all(find(f'trow{i}')[1] for i in range(70)))
            a, b_, c = (find(x)[1] for x in ('col 0', 'col 11', 'BELOWCOLS'))
            check('Word columns: two even columns side by side', abs(a['y'] - b_['y']) < 1 and b_['x'] - a['x'] > 200, (a['x'], b_['x']))
            check('Word columns: text after them starts below', c['y'] < min(t['y'] for t in pp[find('col 0')[0]] if t['s'].startswith('col')) and c['x'] == a['x'])
            check('Word columns: three columns fill in order', len({round(t['x']) for t in pp[find('three 0')[0]]}) == 3 and all(find(f'three {i}')[1] for i in range(120)))
            check('Word table: inner table keeps its grid', abs(find('in00')[1]['y'] - find('in01')[1]['y']) < 1 and find('in01')[1]['x'] > find('in00')[1]['x'] + 40 and find('in10')[1]['y'] < find('in00')[1]['y'])
            check('Word table: style makes the heading row bold', find('r0c1')[1]['f'] == 'Times-Bold' and find('r1c1')[1]['f'] == 'Times-Roman', find('r0c1')[1]['f'])

            r = await open_file('sample.xlsx')
            check('Excel: sheet names and cells kept', all(s in r['text'] for s in ('Budget', 'Item', 'Cost', 'Paper', '12.5', 'Ink', 'printer')))
            check('Excel: wide sheet split over pages, all 30 columns present', all(f'Column{i}' in r['text'] for i in (1, 15, 30)) and r['pages'] >= 3, f"{r['pages']} pages")
            check('Excel: header row repeated on each column page', r['text'].count('Column') >= 30)

            r = await open_file('sample.csv')
            check('CSV: cells kept', all(s in r['text'] for s in ('City', 'Tulsa', '413000', 'Norman')))

            r = await open_file('sample.pptx')
            check('PowerPoint: one page per slide', r['pages'] == 2, f"{r['pages']} pages")
            check('PowerPoint: title and text kept', all(s in r['text'] for s in ('Slide One Title', 'Point about apps', 'Second slide words')))
            w = await pg.evaluate("() => import('/js/app.js').then(async m => { const v = (await m.S.pdf.getPage(1)).getViewport({scale:1}); return v.width > v.height; })")
            check('PowerPoint: pages are landscape like slides', w)

            # other alphabets, old Word and PowerPoint files
            r = await open_file('world.docx')
            check('Letters: Greek, Russian and Polish are real, searchable words', all(x in ''.join(r['text'].split()) for x in ('Ελληνικά', 'Русскийжирный', 'Łódź', 'ячейка')), r['text'][:90])
            check('Letters: nothing turned into question marks', '?' not in r['text'])
            check('Letters: Chinese, Arabic, Hebrew, emoji and check box are drawn', r['images'] >= 8, r['images'])
            r = await open_file('world.csv'); check('Letters: work in spreadsheets', 'Москва' in r['text'] and 'Αθήνα' in r['text'] and '?' not in r['text'], r['text'])
            ink = await pg.evaluate("""async () => { const { S } = await import('/js/app.js'), p = await S.pdf.getPage(1), t = (await p.getTextContent()).items.find(i => i.str.includes('Москва')), vp = p.getViewport({ scale: 4 }), c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
              const g = c.getContext('2d'); await p.render({ canvasContext: g, viewport: vp }).promise; const x = t.transform[4] * 4, y = vp.height - t.transform[5] * 4, out = [];
              for (let k = 0; k < 6; k++) { const d = g.getImageData(x + t.width * 4 * k / 6, y - 26, t.width * 4 / 6, 28).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] && d[i] < 128) n++; out.push(n); } return out; }""")
            check('Letters: every letter is really drawn', min(ink) > 10, ink)
            r = await open_file('oldword.doc'); check('Old Word: words are kept', all(x in ''.join(r['text'].split()) for x in ('Oldreporttitle', '“curly”quotes', 'Ωmega', 'cell11', 'Pagetwooftheoldfile')), r['text'][:200])
            r = await open_file('oldslides.ppt'); check('Old PowerPoint: one page per slide with its words', r['pages'] == 2 and 'Slide One Title' in r['text'] and 'Second slide words' in r['text'].split('\n')[1], r['text'])
            await pg.evaluate("() => import('/js/app.js').then(async m => { m.S.annots.push({ id: 9999, type: 'text', page: 1, x: 60, y: 300, size: 14, color: '#000000', text: 'Привет 你好' }); })")
            t = await pg.evaluate("async () => { const { S, pdfjsLib } = await import('/js/app.js'), { buildPdf } = await import('/js/export.js'); const d = await pdfjsLib.getDocument({ data: await buildPdf(S) }).promise; return (await (await d.getPage(1)).getTextContent()).items.map(i => i.str).join(' '); }")
            check('Letters: work in text you add to a PDF', 'Привет' in t, t)
            open('/tmp/thing.xyz', 'wb').write(b'hello'); await pg.set_input_files('#filePdf', '/tmp/thing.xyz'); await pg.wait_for_function("() => document.querySelector('#toast').textContent.includes('is something else')", timeout=5000); check('unknown file gets a clear message', True)

            # a broken file shows a message instead of crashing
            bad = FIX('broken.docx')
            open(bad, 'wb').write(b'not really a word file')
            try:
                await pg.set_input_files('#filePdf', bad)
                await pg.wait_for_function("() => [...document.querySelectorAll('.toast,#toast')].some(t => /Could not open/.test(t.textContent))", timeout=10000)
                check('broken file shows a clear message', True)
            except Exception as e:
                check('broken file shows a clear message', False, str(e)[:120])
            finally:
                os.remove(bad)

            check('no page errors', not errs, '; '.join(errs)[:300])
            await b.close()
    finally:
        srv.terminate()
    print('ALL PASSED' if not fails else f'{len(fails)} FAILED')
    sys.exit(1 if fails else 0)

asyncio.run(main())
