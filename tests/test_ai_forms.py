"""The AI Assistant reads form answers, and never gets hidden ones. The AI service is faked. Run from the repo root:  python3 tests/test_ai_forms.py"""
import json, os, re, subprocess, sys, time
from playwright.sync_api import sync_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); PORT = 8804
fails, sent = [], []
def check(n, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + n, info if not ok else '')
    if not ok: fails.append(n)

def fake_gemini(r):
    sent.append(json.loads(r.request.post_data))
    r.fulfill(status=200, content_type='text/event-stream', body='data: ' + json.dumps({'candidates': [{'content': {'parts': [{'text': 'Reply number %d' % len(sent)}]}}]}) + '\n\n')
def fake_claude(r):
    sent.append(json.loads(r.request.post_data))
    r.fulfill(status=200, content_type='text/event-stream', body='data: ' + json.dumps({'type': 'content_block_delta', 'delta': {'type': 'text_delta', 'text': 'Reply number %d' % len(sent)}}) + '\n\n')

def ask(g):
    """Asks something and returns the document words that were sent."""
    n = len(sent); g.click('#btnAI'); g.fill('#sheet #q', 'What does it say?'); g.click('#sheet #send')
    g.wait_for_function('n => document.querySelector("#chat").textContent.includes("Reply number " + n)', arg=n + 1)
    g.click('#sheet #x'); g.wait_for_timeout(150); b = sent[-1]
    first = b['contents'][0]['parts'] if 'contents' in b else b['messages'][0]['content']
    return '\n'.join(p.get('text', '') for p in first)
def spot(g, x, y):
    b = g.locator('.page').first.bounding_box(); k = b['width'] / 612; return b['x'] + x * k, b['y'] + y * k
def fill(g, x, y, text):
    g.mouse.click(*spot(g, x, y)); g.fill('.field-input', text); g.locator('.field-input').blur(); g.wait_for_timeout(100)
def black(g, x0, y0, x1, y1):
    g.click('.tool[data-tool="redact"]'); g.mouse.move(*spot(g, x0, y0)); g.mouse.down(); g.mouse.move(*spot(g, x1, y1)); g.mouse.up(); g.click('.tool[data-tool="hand"]')
def line(t, label): return next((l for l in t.split('\n') if l.startswith('- ' + label)), '')

srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(1)
try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        def start(f, provider='gemini'):
            c = b.new_context(viewport={'width': 1280, 'height': 1500}); g = c.new_page(); g.set_default_timeout(6000)
            g.route('https://generativelanguage.googleapis.com/**', fake_gemini); g.route('https://api.anthropic.com/**', fake_claude)
            g.add_init_script(f"localStorage.setItem('ai.provider', '{provider}'); localStorage.setItem('ai.key.{provider}', 'test')")
            g.goto(f'http://localhost:{PORT}/'); g.wait_for_timeout(300)
            g.set_input_files('#filePdf', os.path.join(ROOT, 'tests/fixtures', f)); g.wait_for_selector('.page canvas'); g.wait_for_timeout(500); return g
        try:
            g = start('aiform.pdf'); t = ask(g)
            check('answers already in the file are read', '555-0100' in t and 'Biscuit' in t, t)
            check('a box with no real name gets the words beside it', '555-0100' in line(t, 'Home phone'), t)
            check('a box with its own description uses it', 'Biscuit' in line(t, 'Name of your pet'), t)
            check('locked boxes are read too', 'CASE-77' in line(t, 'Case number'), t)
            check('empty choices say so', 'nothing picked' in line(t, 'Cat / Dog') and 'not checked' in line(t, 'I want a reminder'), t)
            check('password boxes are never sent', 'HUSHHUSH' not in json.dumps(sent), t)
            fill(g, 300, 82, '555-9999'); g.mouse.click(*spot(g, 307, 283)); g.mouse.click(*spot(g, 207, 323)); fill(g, 300, 162, 'NEWSECRET'); t = ask(g)
            check('answers just typed are read, without saving first', '555-9999' in line(t, 'Home phone') and '555-0100' not in t, t)
            check('picked and checked boxes are read', 'Dog' in line(t, 'Cat / Dog').split(':')[-1] and line(t, 'I want a reminder').endswith(': checked'), t)
            check('a password just typed is not sent', 'NEWSECRET' not in json.dumps(sent))
            g.click('#btnUndo'); g.click('#btnUndo'); t = ask(g)
            check('Undo is noticed', 'not checked' in line(t, 'I want a reminder'), t)
            fill(g, 300, 242, 'MYBANK'); black(g, 190, 228, 410, 256); t = ask(g)
            check('blacked-out answers are never sent', 'MYBANK' not in json.dumps(sent) and 'OLDBANK' not in t, t)
            black(g, 45, 190, 140, 212); t = ask(g)
            check('words blacked out after the first question are not sent again', 'Case number' not in t, t)
            g = start('aiform.pdf'); g.click('#btnAI'); check('the AI screen says form answers are sent', 'form' in g.inner_text('#sheet .ai-sent'))

            g = start('form.pdf', 'claude'); fill(g, 250, 62, 'Raven Ashley'); t = ask(g)
            check('Claude gets the answers too', 'Raven Ashley' in t and 'Old Name' not in t, t)
            check('a box shown on two pages is listed once', t.count('Raven Ashley') == 1, t)
            check('lists say what is picked', 'State: (empty)' in t, t)
            black(g, 140, 48, 410, 76); t = ask(g)
            check('blacked out on one page means hidden on every page', 'Raven Ashley' not in t, t)

            # a scanned page goes as a picture: the black box has to be painted into it
            import base64, io
            from PIL import Image, ImageDraw
            im = Image.new('RGB', (612, 792), 'white'); ImageDraw.Draw(im).rectangle((100, 100, 300, 200), fill=(0, 0, 255)); im.save('/tmp/ai_scan.pdf')
            g = start('/tmp/ai_scan.pdf'); vw, vh = map(float, g.locator('.page svg.overlay').get_attribute('viewBox').split()[2:]); q = 612 / vw
            def blue():
                ask(g); d = next(x['inline_data']['data'] for x in sent[-1]['contents'][0]['parts'] if 'inline_data' in x)
                pic = Image.open(io.BytesIO(base64.b64decode(d))).convert('RGB'); return sum(1 for r, gr, bl in zip(*[iter(pic.tobytes())] * 3) if bl > 150 and r < 100)
            before = blue(); black(g, 90, 90, 310, 210); after = blue()
            check('black boxes are painted into pictures of scanned pages', before > 1000 and after == 0, f'{before} {after}')

            # pages sent as pictures: every copy of a hidden answer is covered
            pic_of = lambda n: Image.open(io.BytesIO(base64.b64decode([x['inline_data']['data'] for x in sent[-1]['contents'][0]['parts'] if 'inline_data' in x][n]))).convert('L')
            def dark(n, y):   # share of dark dots inside a box 200 x 20 at x=100
                im = pic_of(n); k = im.width / 612; c = im.crop((int(102 * k), int((y + 2) * k), int(298 * k), int((y + 18) * k))); return sum(v < 60 for v in c.tobytes()) / (c.width * c.height)
            g = start('hidden.pdf'); ask(g)
            check('a locked password box is covered in the picture', dark(0, 92) > .95, dark(0, 92))
            check('ordinary boxes stay readable in the picture', dark(1, 292) < .5, dark(1, 292))
            black(g, 90, 185, 310, 220); ask(g)
            check('a shared answer blacked out on page 1 is covered on page 2', dark(1, 292) > .95, dark(1, 292))
            g.evaluate('''async () => { const { S } = await import('/js/app.js'); S.aiDoc = null;
              S.ocr[1] = [{ text: 'Garden', x: 100, y: 20, w: 60, h: 12 }, { text: 'PWLOCKED', x: 102, y: 95, w: 80, h: 12 }];
              S.ocr[2] = [{ text: 'Fence', x: 100, y: 20, w: 60, h: 12 }, { text: 'ACCTSHARED', x: 102, y: 295, w: 80, h: 12 }]; }''')
            t = ask(g); check('words read from a scan leave out hidden answers', 'Garden' in t and 'Fence' in t and 'PWLOCKED' not in t and 'ACCTSHARED' not in t, t)

            g = start('choice.pdf'); t = ask(g); check('the box description is used', 'Diagnosis of John Zebra' in t)
            check('earlier questions are remembered', len(sent[-1]['contents']) == 3 and (ask(g), len(sent[-1]['contents']) == 5)[1])
            black(g, 45, 50, 160, 75); t = ask(g)
            check('a box description does not give away blacked-out words', 'Zebra' not in t and 'flu' in t, t)
            check('old AI replies are not sent again after a black-out', len(sent[-1]['contents']) == 3, len(sent[-1]['contents']))
            g.click('#btnAI'); g.wait_for_timeout(300); check('but they still show on the screen', g.locator('#chat .ai-msg').count() >= 6)

            g = start('new.pdf'); check('a PDF without boxes gets no answers part', 'form boxes' not in ask(g))
        except Exception as e: check('steps run', False, str(e)[:500])
        b.close()
finally: srv.terminate()
print('ALL PASSED' if not fails else f'{len(fails)} FAILED'); sys.exit(1 if fails else 0)
