"""The AI Assistant fills in form boxes, and nothing goes in before it's checked. The AI service is faked. Run from the repo root:  python3 tests/test_ai_fill.py"""
import json, os, re, subprocess, sys, tempfile, time
from playwright.sync_api import sync_playwright
from pypdf import PdfReader
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); PORT = 8807; TMP = tempfile.mkdtemp()
fails, sent, reply = [], [], [lambda boxes: '{}']
def check(n, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + n, str(info)[:400] if not ok else '')
    if not ok: fails.append(n)
def fake(r):
    b = json.loads(r.request.post_data); sent.append(b); whole = json.dumps(b, ensure_ascii=False)
    m = [p['text'] for c in b['contents'] for p in c['parts'] if 'BOXES:' in p.get('text', '')]
    boxes = json.loads(m[-1].split('BOXES:')[1].split('\n')[0]) if m else []
    r.fulfill(status=200, content_type='text/event-stream', body='data: ' + json.dumps({'candidates': [{'content': {'parts': [{'text': reply[0](boxes)}]}}]}) + '\n\n')
def answer(**want):
    """Fake AI: gives each box whose label contains the key that value. fenced = wrapped in a code block like real AIs often do."""
    return lambda boxes: '```json\n' + json.dumps({'answers': [{'id': b['id'], 'value': v} for k, v in want.items() for b in boxes if k.replace('_', ' ').lower() in b['label'].lower()]}) + '\n```'
def values(path): return {k: v.get('/V') for k, v in PdfReader(path).get_fields().items()}

srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(1)
try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        def start(f, **size):
            c = b.new_context(viewport=size or {'width': 1280, 'height': 1400}, accept_downloads=True); g = c.new_page(); g.set_default_timeout(6000); g.errs = []; g.on('pageerror', lambda e: g.errs.append(str(e)))
            g.route('https://generativelanguage.googleapis.com/**', fake); g.add_init_script("localStorage.setItem('ai.provider', 'gemini'); localStorage.setItem('ai.key.gemini', 'test')")
            g.goto(f'http://localhost:{PORT}/'); g.wait_for_timeout(300); g.set_input_files('#filePdf', os.path.join(ROOT, 'tests/fixtures', f)); g.wait_for_selector('.page canvas'); g.wait_for_timeout(500); return g
        def tell(g, words):
            g.click('#btnAI'); g.click('#sheet #aiFill'); g.fill('#sheet #details', words); g.click('#sheet #go'); g.wait_for_selector('#sheet #putIn, #sheet .fill-none')
        def save(g, name):
            with g.expect_download() as d: g.click('#btnSave')
            path = os.path.join(TMP, name); d.value.save_as(path); return path
        shown = lambda g: ' | '.join(g.eval_on_selector_all('.field-value', 'e => e.map(x => x.textContent)'))
        try:
            g = start('form.pdf'); reply[0] = answer(Full_name='Raven Ashley', Notes='Line one\nLine two', agree=True, Small='Large', State='texas', Code='12345')
            tell(g, 'My name is Raven Ashley and I live in Texas'); req = json.dumps(sent[-1], ensure_ascii=False)
            check('what you said, the form and its boxes are sent', 'I live in Texas' in req and 'Full name' in req and 'Oklahoma' in req)
            check('choices are named by the words in front of them', 'Size: Small / Large' in req, req.split('BOXES:')[1][:700])
            check('the AI is asked to answer quickly', 'thinking' in req.lower())
            check('locked and signature boxes are not offered to the AI', not re.search(r'"label": ?\\?"(Office use|Sign here)', req.split('BOXES:')[1]), req.split('BOXES:')[1][:600])
            rows = g.locator('#sheet .fill-row'); t = g.inner_text('#sheet')
            check('the check list shows what will go in, and what is there now', 'Full name' in t and 'Old Name' in t and rows.count() == 5, (rows.count(), t))
            check('an answer that is too long for its box is left out and said so', 'Code' in g.inner_text('#sheet .fill-left'), t)
            check('nothing goes in before you say so', shown(g) == '')
            g.locator('#sheet .fill-row textarea, #sheet .fill-row input[type=text]').first.fill('Raven A. Ashley')
            g.locator('#sheet .fill-row', has_text='State').locator('input[type=checkbox]').first.uncheck()
            g.click('#sheet #putIn'); g.wait_for_timeout(300)
            check('your fix is what goes in', 'Raven A. Ashley' in shown(g) and 'Line oneLine two' in shown(g), shown(g))
            check('an unticked one stays out', 'Texas' not in shown(g), shown(g))
            v = values(save(g, 'a.pdf')); check('the answers are saved in the PDF', v['person.name'] == 'Raven A. Ashley' and v['agree'] == '/Yes' and v['size'] == '/1' and v['state'] in (None, '', []), v)
            g.click('#btnUndo'); check('one Undo takes the whole fill back', shown(g) == '' and g.locator('#btnUndo').is_disabled(), shown(g))
            tell(g, 'x'); g.click('#sheet #cancel'); check('Cancel puts nothing in', shown(g) == '')

            reply[0] = answer(State='Mars', Full_name=''); tell(g, 'x'); check('made-up choices and empty answers are not used', not g.locator('#sheet .fill-row').count() and g.locator('#sheet .fill-none').count() == 1, g.inner_text('#sheet')); g.click('#sheet #cancel')
            for bad in ('sorry, I cannot do that', '{"answers": [{"id": 999, "value": "x"}, {"id": "zz"}, null]}', '{"answers": 5}'):
                reply[0] = lambda boxes, bad=bad: bad; tell(g, 'x'); check(f'odd reply is handled: {bad[:24]}', g.locator('#sheet .fill-none').count() == 1); g.click('#sheet #cancel')
            reply[0] = answer(Full_name='<img src=x onerror=window.hacked=1>'); tell(g, 'x'); g.wait_for_timeout(300); check('code in a reply is shown as plain words', not g.evaluate('window.hacked') and not g.locator('#sheet img').count())
            g.click('#sheet #cancel'); check('no page errors', not g.errs, g.errs)

            n = len(sent); g = start('aiform.pdf'); reply[0] = answer(Home_phone='555-1234', reminder=True, Cat='dog'); tell(g, 'call 555-1234'); req = json.dumps(sent[-1])
            check('password boxes are never offered or sent', 'HUSHHUSH' not in req and 'Pass code' not in req.split('BOXES:')[1], req.split('BOXES:')[1][:500]); g.click('#sheet #cancel')
            o = g.locator('.page').first.bounding_box(); k = o['width'] / 612; g.click('.tool[data-tool="redact"]'); g.mouse.move(o['x'] + 190 * k, o['y'] + 228 * k); g.mouse.down(); g.mouse.move(o['x'] + 410 * k, o['y'] + 256 * k); g.mouse.up(); g.click('.tool[data-tool="hand"]')
            tell(g, 'x'); req = json.dumps(sent[-1]); check('blacked-out boxes are never offered or sent', 'OLDBANK' not in req and 'Bank' not in req.split('BOXES:')[1], req.split('BOXES:')[1][:500])
            g.click('#sheet #putIn'); v = values(save(g, 'b.pdf')) or {}; g.wait_for_timeout(200)

            # slow AI: moves on to a quicker one, and can always be stopped
            stuck, tried = {'gemini-3.8-flash'}, []
            def slow(r):
                u = r.request.url
                if 'streamGenerate' not in u: return r.fulfill(json={'models': [{'name': 'models/' + m, 'supportedGenerationMethods': ['generateContent']} for m in ('gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite')]})
                m = re.search(r'models/([^:]+):', u)[1]; tried.append(m)
                if 'all' in stuck or m in stuck: return   # never answers
                if 'old' in stuck and 'thinking' in r.request.post_data.lower(): return r.fulfill(status=400, json={'error': {'message': 'Unknown name thinkingLevel'}})
                fake(r)
            def begin():
                g = start('form.pdf'); g.route('https://generativelanguage.googleapis.com/**', slow); tried.clear(); g.click('#btnAI'); g.click('#sheet #aiFill'); g.fill('#sheet #details', 'x'); g.clock.install(); g.click('#sheet #go'); g.wait_for_timeout(400); return g
            reply[0] = answer(Full_name='Raven Ashley'); g = begin(); g.clock.run_for(12000)
            check('it counts the seconds while you wait', re.search(r'\b1[0-3]\b', g.inner_text('#busyText')), g.inner_text('#busyText'))
            g.clock.run_for(40000); g.wait_for_selector('#sheet #putIn'); check('a slow AI is swapped for the quickest one', tried == ['gemini-3.8-flash', 'gemini-3.5-flash-lite'], tried)
            stuck = {'all'}; g = begin(); g.click('#busyStop'); g.wait_for_timeout(300)
            check('Stop goes back with your words still there', not g.locator('#busy').is_visible() and g.input_value('#sheet #details') == 'x' and g.locator('#sheet #go').is_enabled())
            g.click('#sheet #go'); g.wait_for_timeout(300)
            for _ in range(8): g.clock.run_for(45000); g.wait_for_timeout(120)
            check('it gives up by itself and says so', not g.locator('#busy').is_visible() and len(tried) <= 5, (g.inner_text('#busyText'), tried)); check('no page errors when stopping', not g.errs, g.errs)
            stuck = {'old'}; g = begin(); g.wait_for_selector('#sheet #putIn'); check('AIs without the quick setting still work', len(tried) == 2, tried)

            g = start('choice.pdf'); reply[0] = answer(State='Texas'); tell(g, 'Texas'); g.click('#sheet #putIn'); v = values(save(g, 'c.pdf')); check("a list keeps the PDF's own value", v['state'] in ('TX', ['TX']), v)
            g = start('new.pdf'); g.click('#btnAI'); g.wait_for_timeout(500); n = len(sent); g.click('#sheet #aiFill'); g.wait_for_timeout(1500); check('a PDF with nothing to fill in says so and sends nothing', 'No blanks' in g.inner_text('#toast') and len(sent) == n, g.inner_text('#toast'))
            g = start('blanks.pdf'); reply[0] = answer(Full_name='Raven Ashley', Swimming=True); g.click('#btnAI'); g.click('#sheet #aiFill'); g.wait_for_selector('#sheet #details', timeout=20000); g.fill('#sheet #details', 'Raven, I swim'); g.click('#sheet #go'); g.wait_for_selector('#sheet #putIn'); g.click('#sheet #putIn'); g.wait_for_timeout(300)
            v = values(save(g, 'plain.pdf')); check('a plain form: its blanks become boxes and the AI fills them', v.get('Full name') == 'Raven Ashley' and v.get('Swimming') == '/Yes' and v.get('Chess') != '/Yes', v)
            g = start('form.pdf', width=360, height=760); reply[0] = answer(Full_name='Raven Ashley', State='Texas'); tell(g, 'x'); check('phone: the check list fits the screen', g.evaluate("() => { const s = document.querySelector('#sheet'); return [...s.querySelectorAll('*')].every(e => e.getBoundingClientRect().right <= innerWidth + 1); }"))
            check('a tall box gets the printed words beside its top', 'Still empty: Notes' in g.inner_text('#sheet .fill-empty'), g.inner_text('#sheet .fill-empty'))
            check('phone: button words stay on one line', all(h < 70 for h in g.eval_on_selector_all('#sheet .actions .btn', 'e => e.map(x => x.offsetHeight)')))
            if os.environ.get('SHOTS'): g.screenshot(path=os.environ['SHOTS'] + '/aifill.png')
            check('phone: letters are big enough that iPhones do not zoom', g.evaluate("() => [...document.querySelectorAll('#sheet input[type=text], #sheet textarea')].every(e => parseFloat(getComputedStyle(e).fontSize) >= 16)"))
        except Exception as e:
            import traceback; check('steps run', False, traceback.format_exc()[-400:])
        b.close()
finally: srv.terminate()
print('ALL PASSED' if not fails else f'{len(fails)} FAILED'); sys.exit(1 if fails else 0)
