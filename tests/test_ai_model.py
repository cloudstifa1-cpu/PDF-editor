"""When the chosen AI model is gone, the app finds a working one by itself. The AI service is faked. Run from the repo root:  python3 tests/test_ai_model.py"""
import json, os, re, subprocess, sys, time
from playwright.sync_api import sync_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); PORT = 8808
fails = []
def check(n, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + n, str(info)[:400] if not ok else '')
    if not ok: fails.append(n)
srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(1)
try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        def start(works, provider='gemini', saved=None):
            c = b.new_context(viewport={'width': 360, 'height': 760}); g = c.new_page(); g.set_default_timeout(8000); g.tried = []
            def gem(r):
                u = r.request.url
                if 'streamGenerateContent' not in u: return r.fulfill(json={'models': [{'name': 'models/' + m, 'supportedGenerationMethods': ['generateContent']} for m in ('gemini-2.5-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.5-pro', 'gemini-9.0-flash-preview', 'gemini-3.0-flash')]})
                m = re.search(r'models/([^:]+):', u)[1]; g.tried.append(m)
                if m not in works: return r.fulfill(status=404, json={'error': {'message': 'model is no longer available to new users'}})
                r.fulfill(status=200, content_type='text/event-stream', body='data: ' + json.dumps({'candidates': [{'content': {'parts': [{'text': 'Hello from ' + m}]}}]}) + '\n\n')
            def cla(r):
                if r.request.method == 'GET': return r.fulfill(json={'data': [{'id': m} for m in ('claude-opus-9', 'claude-sonnet-9', 'claude-haiku-9')]})
                m = json.loads(r.request.post_data)['model']; g.tried.append(m)
                if m not in works: return r.fulfill(status=404, json={'error': {'message': 'model not found'}})
                r.fulfill(status=200, content_type='text/event-stream', body='data: ' + json.dumps({'type': 'content_block_delta', 'delta': {'type': 'text_delta', 'text': 'Hello from ' + m}}) + '\n\n')
            g.route('https://generativelanguage.googleapis.com/**', gem); g.route('https://api.anthropic.com/**', cla)
            g.add_init_script(f"localStorage.setItem('ai.provider', '{provider}'); localStorage.setItem('ai.key.{provider}', 'test');" + (f"if (!localStorage.getItem('ai.model.{provider}')) localStorage.setItem('ai.model.{provider}', '{saved}');" if saved else ''))
            g.goto(f'http://localhost:{PORT}/'); g.wait_for_timeout(300); g.set_input_files('#filePdf', os.path.join(ROOT, 'tests/fixtures/new.pdf')); g.wait_for_selector('.page canvas'); return g
        def ask(g):
            g.click('#btnAI'); g.fill('#sheet #q', 'Hi'); g.click('#sheet #send'); g.wait_for_function("() => /Hello from|not available|none of/i.test(document.querySelector('#chat').textContent)"); t = g.inner_text('#chat'); g.click('#sheet #x'); return t
        try:
            g = start({'gemini-3.5-flash'}, saved='gemini-2.5-flash'); t = ask(g); check('a model that is gone is swapped for a working one', 'Hello from gemini-3.5-flash' in t, t)
            check('steady models are tried before test versions', 'gemini-9.0-flash-preview' not in g.tried, g.tried)
            n = len(g.tried); ask(g); check('it remembers the working one', g.tried[n:] == ['gemini-3.5-flash'], g.tried)
            g.click('#btnAI'); check('and shows it', 'gemini-3.5-flash' in g.inner_text('#sheet .ai-model'))
            g = start({'gemini-3.0-flash'}); t = ask(g); check('it keeps looking when the first pick is gone too', 'Hello from gemini-3.0-flash' in t, g.tried)
            g = start(set()); t = ask(g); check('if nothing works it says so', 'not available' in t.lower() and len(g.tried) <= 6, (t, g.tried))
            g = start({'claude-sonnet-9'}, 'claude'); t = ask(g); check('Claude too', 'Hello from claude-sonnet-9' in t, t)

            # nothing hard to read on the settings screen
            g.click('#btnAI'); g.click('#sheet #set'); r = g.evaluate("""() => { const lum = c => { const v = c.match(/[\\d.]+/g).slice(0, 3).map(x => (x /= 255) <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4); return .2126 * v[0] + .7152 * v[1] + .0722 * v[2]; };
              const red = c => { const v = c.match(/[\\d.]+/g).map(Number); return v[0] > v[1] * 1.4 && v[0] > v[2] * 1.4; }, d = getComputedStyle(document.querySelector('#sheet #del')), h = getComputedStyle(document.querySelector('#sheet #key'), '::placeholder');
              return { red: red(d.color), del: (lum(d.color) + .05) / .06, hint: (lum(h.color) + .05) / .06 * (+h.opacity || 1), c: [d.color, h.color] }; }""")
            check('Remove key is not in red letters', not r['red'] and r['del'] > 7, r); check('hint words in boxes are bright', r['hint'] > 7, r)
        except Exception as e:
            import traceback; check('steps run', False, traceback.format_exc()[-400:])
        b.close()
finally: srv.terminate()
print('ALL PASSED' if not fails else f'{len(fails)} FAILED'); sys.exit(1 if fails else 0)
