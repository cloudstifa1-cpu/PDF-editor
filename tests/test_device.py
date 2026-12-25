"""Fingerprint or face unlock (browser passkey and Android app), printing from the Android app, iPhone photos in the Android app. The phone parts are faked.  python3 tests/test_device.py"""
import base64, io, os, subprocess, sys, time
from PIL import Image
from playwright.sync_api import sync_playwright
from pypdf import PdfReader
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); PORT = 8816; PDF = os.path.join(ROOT, 'tests/fixtures/sample.pdf'); fails = []
def check(n, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + n, str(info)[:400] if not ok else '')
    if not ok: fails.append(n)
b = io.BytesIO(); Image.new('RGB', (60, 40), (200, 30, 30)).save(b, 'JPEG'); JPG = base64.b64encode(b.getvalue()).decode()
FAKE = """window.calls = []; window.finger = 'ok'; window.AndroidBridge = { getIncoming: () => '', saveFile: (n, t, d) => { window.saved = [n, t, d]; return 'Saved to Downloads: ' + n; }, fingerReady: () => true,
  fingerSeal: d => { calls.push('seal'); setTimeout(() => finger === 'ok' ? onFinger(true, 'SEALED' + d) : onFinger(false, finger), 20); }, fingerOpen: d => { calls.push('open'); setTimeout(() => finger === 'ok' ? onFinger(true, d.slice(6)) : onFinger(false, finger), 20); },
  printFile: (n, d) => { window.printed = [n, d]; return ''; }, photoToJpeg: d => { calls.push('photo'); return '%s'; } };""" % JPG
srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(1)
try:
    with sync_playwright() as p:
        br = p.chromium.launch(); errs = []
        def start(fake=None):
            c = br.new_context(viewport={'width': 390, 'height': 800}, accept_downloads=True); g = c.new_page(); g.set_default_timeout(15000); g.on('pageerror', lambda e: errs.append(str(e))); g.on('dialog', lambda d: d.accept())
            if fake: g.add_init_script(fake)
            return g
        def go(g): g.goto(f'http://localhost:{PORT}/'); g.wait_for_timeout(500)
        def lock(g):
            g.click('#welcome [data-act="vault"]'); g.fill('#pin1', '246810'); g.fill('#pin2', '246810')
            for i, a in enumerate(('Rex', 'Tulsa', 'Lincoln')): g.fill(f'#a{i}', a)
            g.click('#pinSet'); g.wait_for_selector('#vLock')

        # browser: a passkey on this device
        g = start(); cdp = g.context.new_cdp_session(g); cdp.send('WebAuthn.enable'); auth = cdp.send('WebAuthn.addVirtualAuthenticator', {'options': {'protocol': 'ctap2', 'ctap2Version': 'ctap2_1', 'transport': 'internal', 'hasResidentKey': True, 'hasUserVerification': True, 'isUserVerified': True, 'hasPrf': True, 'automaticPresenceSimulation': True}})['authenticatorId']
        go(g); lock(g); g.wait_for_selector('#vFinger:not([hidden])'); check('browser: it is offered when the device has it', 'Unlock with fingerprint' in g.inner_text('#vFinger') or 'unlock with fingerprint' in g.inner_text('#vFinger').lower()); g.click('#vFinger'); g.wait_for_function("document.querySelector('#vFinger').textContent.startsWith('Turn off')")
        m = g.evaluate("localStorage.getItem('lock.v2')"); check('browser: only a sealed key is kept', '"fp"' in m and '"data"' in m, m)
        g.click('#vLock'); g.click('#lockFinger'); g.wait_for_selector('#lockScreen', state='hidden'); check('browser: finger opens the lock', g.evaluate("async () => (await import('./js/vault.js')).isUnlocked()"))
        g.reload(); g.wait_for_timeout(500); check('browser: it is offered on the lock screen after a restart', g.is_visible('#lockFinger')); cdp.send('WebAuthn.setUserVerified', {'authenticatorId': auth, 'isUserVerified': False}); g.click('#lockFinger'); g.wait_for_function("document.querySelector('#lockMsg').textContent.length > 5", timeout=70000)
        check('browser: a wrong finger does not open it, and says so', g.is_visible('#lockScreen') and not g.evaluate("async () => (await import('./js/vault.js')).isUnlocked()"), g.inner_text('#lockMsg')); g.fill('#lockPin', '246810'); g.click('#lockGo'); g.wait_for_selector('#lockScreen', state='hidden'); check('browser: the PIN still works', True)
        g.click('#welcome [data-act="vault"]'); g.click('#vFinger'); g.wait_for_function("document.querySelector('#vFinger').textContent.startsWith('Unlock')"); check('browser: it can be turned off', '"fp"' not in g.evaluate("localStorage.getItem('lock.v2')"))
        g = start(); go(g); lock(g); g.wait_for_timeout(400); check('a device without it never shows it', not g.is_visible('#vFinger'))

        # Android app
        g = start(FAKE); go(g); lock(g); g.wait_for_selector('#vFinger:not([hidden])'); g.click('#vFinger'); g.wait_for_function("document.querySelector('#vFinger').textContent.startsWith('Turn off')"); g.click('#vLock'); g.click('#lockFinger'); g.wait_for_selector('#lockScreen', state='hidden'); check('app: finger opens the lock', g.evaluate('calls') == ['seal', 'open'], g.evaluate('calls'))
        g.click('#welcome [data-act="vault"]'); g.click('#vLock'); g.evaluate("window.finger = 'cancel'"); g.click('#lockFinger'); g.wait_for_timeout(200); check('app: backing out keeps it locked', g.is_visible('#lockScreen') and 'not used' in g.inner_text('#lockMsg'), g.inner_text('#lockMsg'))
        g.evaluate("window.finger = 'gone'"); g.click('#lockFinger'); g.wait_for_timeout(300); check('app: after new fingers are added to the phone, only the PIN works', not g.is_visible('#lockFinger') and 'PIN' in g.inner_text('#lockMsg') and '"fp"' not in g.evaluate("localStorage.getItem('lock.v2')"), g.inner_text('#lockMsg'))
        g = start(FAKE); go(g); g.set_input_files('#filePdf', PDF); g.wait_for_selector('.page canvas'); g.wait_for_timeout(300); g.evaluate("async () => (await import('./js/app.js')).addAnnots([{ type: 'text', page: 1, x: 80, y: 80, size: 14, color: '#000000', text: 'PRINTEDWORD' }])")
        g.click('#btnMenu'); g.click('#menu [data-act="print"]'); g.wait_for_function('window.printed'); n, d = g.evaluate('printed'); check('app: Print hands the finished PDF, changes included, to the phone', n.endswith('.pdf') and 'PRINTEDWORD' in ''.join(q.extract_text() for q in PdfReader(io.BytesIO(base64.b64decode(d))).pages), n)
        r = g.evaluate("async () => { const { loadImageFile } = await import('./js/ui.js'); const f = n => new File([new Uint8Array([1, 2, 3])], n); const a = await loadImageFile(f('IMG_1.HEIC')); let bad = false; try { await loadImageFile(f('x.png')); } catch { bad = true; } return [a.w, a.h, bad, calls.filter(c => c === 'photo').length]; }"); check('app: iPhone photos are read by the phone, other files are left alone', r == [60, 40, True, 1], r)
        check('no page errors', not errs, errs); br.close()
except Exception:
    import traceback; check('steps run', False, traceback.format_exc()[-700:])
finally: srv.terminate()
print('ALL PASSED' if not fails else f'{len(fails)} FAILED'); sys.exit(1 if fails else 0)
