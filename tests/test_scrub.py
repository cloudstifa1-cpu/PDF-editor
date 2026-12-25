"""Black out also cleans bookmarks, comments, links, form answers and attached files; warnings for signed and limited PDFs.
Run from the repo root:  python3 tests/test_scrub.py"""
import io, logging, os, re, subprocess, sys, tempfile, time
from playwright.sync_api import sync_playwright
from pypdf import PdfReader, PdfWriter
from pypdf.generic import ArrayObject, DictionaryObject, FloatObject, NameObject, NumberObject, TextStringObject, StreamObject
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); PORT = 8809; TMP = tempfile.mkdtemp()
fails = []; logging.getLogger('pypdf').setLevel(logging.CRITICAL)
def check(n, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + n, str(info)[:500] if not ok else '')
    if not ok: fails.append(n)
def page_pdf(lines):
    """A small PDF: one list of (x, y, text) per page."""
    objs = [b'<</Type/Catalog/Pages 2 0 R>>', None, b'<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>']; kids = []
    for pg in lines:
        body = b'BT /F1 14 Tf ' + b' '.join(b'1 0 0 1 %d %d Tm (%s) Tj' % (x, y, t.encode()) for x, y, t in pg) + b' ET'
        objs.append(b'<</Length %d>>stream\n%s\nendstream' % (len(body), body)); objs.append(b'<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents %d 0 R/Resources<</Font<</F1 3 0 R>>>>>>' % len(objs)); kids.append(b'%d 0 R' % len(objs))
    objs[1] = b'<</Type/Pages/Kids[%s]/Count %d>>' % (b' '.join(kids), len(kids)); pdf, at = b'%PDF-1.4\n', []
    for i, o in enumerate(objs): at.append(len(pdf)); pdf += b'%d 0 obj\n%s\nendobj\n' % (i + 1, o)
    x = len(pdf); return pdf + b'xref\n0 %d\n0000000000 65535 f \n' % (len(objs) + 1) + b''.join(b'%010d 00000 n \n' % a for a in at) + b'trailer<</Size %d/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF' % (len(objs) + 1, x)
def everything(path):
    """Every string and unpacked stream stored in the file."""
    r = PdfReader(path); out = []
    def walk(o):
        if isinstance(o, dict): [walk(v) for v in o.values()]
        elif isinstance(o, list): [walk(v) for v in o]
        elif isinstance(o, (str, bytes)): out.append(o if isinstance(o, str) else o.decode('latin1'))
    for i in range(1, r.trailer['/Size']):
        try: o = r.get_object(i)
        except Exception: continue
        walk(o)
        if hasattr(o, 'get_data'):
            try: d = o.get_data().decode('latin1'); out += [d, re.sub(r'<([0-9a-fA-F]+)>', lambda m: bytes.fromhex(m[1] + '0' * (len(m[1]) % 2)).decode('latin1'), d)]
            except Exception: pass
    walk(r.trailer.get('/Info')); return '\n'.join(out)
def annot(**k): return DictionaryObject({NameObject('/' + a): v for a, v in k.items()})
rect = lambda *r: ArrayObject([FloatObject(v) for v in r])

def plain_docx():   # without the little preview picture, which can't be read
    import zipfile; src = zipfile.ZipFile(ROOT + '/tests/fixtures/paper.docx'); b = io.BytesIO()
    with zipfile.ZipFile(b, 'w') as z: [z.writestr(n, src.read(n)) for n in src.namelist() if not n.endswith('.jpeg')]
    return b.getvalue()
w = PdfWriter(); w.append(PdfReader(io.BytesIO(page_pdf([[(72, 700, 'Contract for Zelda Quimby of Tulsa'), (72, 660, 'Case number 88-4417 is open')], [(72, 700, 'Second page has nothing private')], [(72, 700, 'Third page')]]))))
w.outline.clear() if hasattr(w.outline, 'clear') else None
w.add_outline_item('Contract for Zelda Quimby', 0); w.add_outline_item('Second page', 1); w.add_attachment('zelda.txt', b'Zelda Quimby full record'); w.add_attachment('clean.txt', b'Nothing private in here'); w.add_attachment('list.docx', plain_docx()); w.add_attachment('photo.png', b'\x89PNG....'); w.add_attachment('inner.pdf', page_pdf([[(72, 700, 'Letter to Zelda'), (72, 680, 'Quimby')]])); w.add_attachment('fine.pdf', page_pdf([[(72, 700, 'A plain letter')]]))
T = TextStringObject; form = StreamObject(); form.set_data(b'BT /F1 12 Tf (Ask Zelda Quimby) Tj ET'); form.update({NameObject('/Type'): NameObject('/XObject'), NameObject('/Subtype'): NameObject('/Form'), NameObject('/BBox'): rect(0, 0, 100, 20)})
w.pages[1][NameObject('/Annots')] = ArrayObject([w._add_object(a) for a in (
    annot(Type=NameObject('/Annot'), Subtype=NameObject('/Text'), Rect=rect(10, 10, 30, 30), Contents=T('Ask Zelda  Quimby about it'), T=T('Boss')),
    annot(Type=NameObject('/Annot'), Subtype=NameObject('/FreeText'), Rect=rect(10, 50, 110, 70), Contents=T('Ask Zelda Quimby'), RC=T('<p>Zelda Quimby</p>'), DA=T('/Helv 12 Tf 0 g'), AP=DictionaryObject({NameObject('/N'): w._add_object(form)})),
    annot(Type=NameObject('/Annot'), Subtype=NameObject('/Link'), Rect=rect(10, 90, 30, 110), A=annot(S=NameObject('/URI'), URI=T('https://x.test/?q=Zelda%20Quimby'))),
    annot(Type=NameObject('/Annot'), Subtype=NameObject('/Link'), Rect=rect(10, 120, 30, 140), A=annot(S=NameObject('/URI'), URI=T('https://keep.test/'))))])
w.add_metadata({'/Title': 'Zelda Quimby file'}); w.write(TMP + '/secret.pdf')
w = PdfWriter(); w.append(PdfReader(io.BytesIO(page_pdf([[(72, 700, 'Plain words')]])))); w._root_object[NameObject('/AcroForm')] = annot(Fields=ArrayObject([w._add_object(annot(FT=NameObject('/Sig'), T=T('s'), V=w._add_object(annot(Type=NameObject('/Sig'), Filter=NameObject('/Adobe.PPKLite'), ByteRange=ArrayObject([NumberObject(n) for n in (0, 10, 20, 30)]), Contents=T('x')))))]), SigFlags=NumberObject(3)); w.write(TMP + '/signed.pdf')
from pypdf.constants import UserAccessPermissions as U
w = PdfWriter(); w.append(PdfReader(io.BytesIO(page_pdf([[(72, 700, 'Plain words')]])))); w.encrypt('', 'boss', permissions_flag=U.PRINT, algorithm='RC4-128'); w.write(TMP + '/limited.pdf')

srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(1)
try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        def start(f, answers=None):
            c = b.new_context(viewport={'width': 1280, 'height': 1200}, accept_downloads=True); g = c.new_page(); g.set_default_timeout(8000); g.asked = []; g.errs = []; g.on('pageerror', lambda e: g.errs.append(str(e)))
            g.on('dialog', lambda d: (g.asked.append(d.message), d.accept() if (answers is None or answers.pop(0)) else d.dismiss()))
            g.goto(f'http://localhost:{PORT}/'); g.wait_for_timeout(300); g.set_input_files('#filePdf', TMP + '/' + f); g.wait_for_selector('.page canvas'); g.wait_for_timeout(500); return g
        def save(g, name):
            with g.expect_download() as d: g.click('#btnSave')
            path = os.path.join(TMP, name); d.value.save_as(path); return path
        def word(g, t): g.click('#btnMenu'); g.click('#menu [data-act="blackword"]'); g.fill('#sheet #bw', t); g.click('#sheet #go'); g.wait_for_timeout(700)
        try:
            g = start('secret.pdf'); word(g, 'zelda quimby'); out = save(g, 'a.pdf'); raw = everything(out)
            check('the name is gone from every corner of the file', not re.search(r'zelda|quimby', raw, re.I), [raw[max(0, m.start() - 60):m.end() + 40] for m in re.finditer('zelda|quimby', raw, re.I)][:4])
            r = PdfReader(out); t = [o['/Title'] for o in r.outline]
            check('bookmarks stay, only the name is covered', len(t) == 2 and t[0].startswith('Contract for') and '█' in t[0] and t[1] == 'Second page', t)
            an = [a.get_object() for a in r.pages[1]['/Annots']]; check('comments and other links stay', any('about it' in a.get('/Contents', '') for a in an) and any(a.get('/A', {}).get('/URI') == 'https://keep.test/' for a in an), an)
            check('attached files with the name, or that cannot be read, are taken out; clean ones stay', sorted(r.attachments) == ['clean.txt', 'fine.pdf', 'list.docx'] and r.attachments['clean.txt'][0] == b'Nothing private in here', sorted(r.attachments))
            g.wait_for_selector('#sheet #okScrub'); s = g.inner_text('#sheet'); check('and it says so in plain words', '3 attached' in s.lower() and 'kept' in s.lower(), s); g.click('#sheet #okScrub')

            g = start('secret.pdf'); o = g.locator('.page').first.bounding_box(); k = o['width'] / 612; g.click('.tool[data-tool="redact"]')
            def box(x0, y0, x1, y1): g.mouse.move(o['x'] + x0 * k, o['y'] + y0 * k); g.mouse.down(); g.mouse.move(o['x'] + x1 * k, o['y'] + y1 * k); g.mouse.up()
            box(143, 78, 240, 98); raw = everything(save(g, 'b.pdf')); check('a box drawn by hand cleans the other places too', not re.search(r'zelda|quimby', raw, re.I), [raw[max(0, m.start() - 60):m.end() + 40] for m in re.finditer('zelda|quimby', raw, re.I)][:3])
            check('ordinary words are left alone', 'Second page' in raw and 'about it' in raw)

            g = start('secret.pdf'); out = save(g, 'c.pdf'); check('without black boxes nothing is taken out', PdfReader(out).attachments and 'Zelda' in PdfReader(out).outline[0]['/Title'])

            # words that still show on other pages
            open(TMP + '/two.pdf', 'wb').write(page_pdf([[(72, 700, 'Call Zelda Quimby')], [(72, 700, 'Zelda Quimby again')]]))
            g = start('two.pdf'); o = g.locator('.page').first.bounding_box(); k = o['width'] / 612; g.click('.tool[data-tool="redact"]'); box(100, 78, 200, 98); save(g, 'd.pdf'); g.wait_for_selector('#sheet #okScrub'); s = g.inner_text('#sheet')
            check('it warns when the same words still show on another page', 'page 2' in s and 'Zelda Quimby' in s, s)

            g = start('signed.pdf'); raw0 = open(TMP + '/signed.pdf', 'rb').read(); check('a signed PDF with no changes is saved exactly as it was', open(save(g, 's0.pdf'), 'rb').read() == raw0 and not g.asked, g.asked)
            H = "async () => { const { addAnnots } = await import('/js/app.js'); addAnnots([{ type: 'highlight', page: 1, x: 60, y: 80, w: 90, h: 20, color: '#ffff00' }]); }"
            g = start('signed.pdf', [False, True]); g.evaluate(H); g.click('#btnSave'); g.wait_for_timeout(600); check('changing a signed PDF asks first', len(g.asked) == 1 and 'signature' in g.asked[0].lower(), g.asked)
            save(g, 's1.pdf'); check('and saves after yes', len(g.asked) == 2)
            g = start('limited.pdf', [True]); check('owner limits are pointed out when it opens', 'limits' in g.inner_text('#toast').lower(), g.inner_text('#toast')); g.evaluate(H); save(g, 'l.pdf'); check('and again before the limits are lost', len(g.asked) == 1 and 'limits' in g.asked[0].lower(), g.asked)
            check('no page errors', not g.errs, g.errs)
        except Exception as e:
            import traceback; check('steps run', False, traceback.format_exc()[-500:])
        b.close()
finally: srv.terminate()
print('ALL PASSED' if not fails else f'{len(fails)} FAILED'); sys.exit(1 if fails else 0)
