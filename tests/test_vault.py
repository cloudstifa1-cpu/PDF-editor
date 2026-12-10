"""Lock screen + Private files test. Run from the repo root:  python3 tests/test_vault.py"""
import asyncio, os, subprocess, sys, time
from playwright.async_api import async_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); PORT = 8793

RAW = """() => new Promise(res => { const r = indexedDB.open('pdf-vault', 1);
  r.onsuccess = () => { const q = r.result.transaction('files').objectStore('files').getAll();
    q.onsuccess = () => { const out = q.result.map(x => { const u = new Uint8Array(x.body.data); let s = ''; for (let i = 0; i < Math.min(u.length, 4000); i++) s += String.fromCharCode(u[i]); return s; }); r.result.close(); res([q.result.length, out.join(''), JSON.stringify(q.result.map(x => x.name))]); }; }; })"""

async def main():
    srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(1)
    fails = []
    def check(n, ok, info=''):
        print(('PASS ' if ok else 'FAIL ') + n, info); fails.append(n) if not ok else None
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(); ctx = await b.new_context(viewport={'width': 380, 'height': 800})
            pg = await ctx.new_page(); errs = []
            pg.on('pageerror', lambda e: errs.append(str(e)))
            pg.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
            url = f'http://localhost:{PORT}/'
            await pg.goto(url)
            check('no lock screen until a PIN is set', not await pg.is_visible('#lockScreen'))

            await pg.click('#welcome [data-act="vault"]')
            await pg.fill('#pin1', '2468'); await pg.fill('#pin2', '1357'); await pg.click('#pinSet')
            check('mismatched PINs are refused', 'match' in await pg.text_content('#toast'))
            await pg.fill('#pin1', '12'); await pg.fill('#pin2', '12'); await pg.click('#pinSet'); await pg.wait_for_timeout(300)
            check('too-short PIN is refused', 'at least 4' in await pg.text_content('#toast'))
            await pg.fill('#pin1', '2468'); await pg.fill('#pin2', '2468'); await pg.click('#pinSet')
            await pg.wait_for_selector('#vLock')
            check('PIN set, private files open', True)

            # save an open PDF into private files
            await pg.click('#vClose')
            await pg.set_input_files('#filePdf', os.path.join(ROOT, 'tests/fixtures/sample.pdf')); await pg.wait_for_selector('.page canvas')
            await pg.click('#btnMenu'); await pg.click('#menu [data-act="vault"]')
            await pg.click('#vAdd'); await pg.wait_for_selector('.vrow')
            check('PDF saved to private files', 'sample' in await pg.inner_text('#vList'))
            n, raw, names = await pg.evaluate(RAW)
            check('stored file is scrambled (no readable PDF inside)', n == 1 and '%PDF' not in raw and 'Hello world' not in raw)
            check('stored file name is scrambled too', 'sample' not in names)

            # reopen the app: lock screen first
            await pg.goto(url); await pg.wait_for_selector('#lockScreen', state='visible')
            check('lock screen shows when the app opens', await pg.is_visible('#lockPin'))
            await pg.fill('#lockPin', '0000'); await pg.click('#lockGo')
            await pg.wait_for_function("() => /not right/.test(document.querySelector('#lockMsg').textContent)")
            check('wrong PIN is refused', await pg.is_visible('#lockScreen'))
            await pg.fill('#lockPin', '2468'); await pg.click('#lockGo')
            await pg.wait_for_selector('#lockScreen', state='hidden')
            check('right PIN unlocks', True)

            await pg.click('#welcome [data-act="vault"]'); await pg.click('.vrow [data-v="open"]')
            await pg.wait_for_selector('.page canvas')
            check('private file opens in the editor', 'sample' in await pg.inner_text('#docName'))

            # change PIN: old one stops working, file still opens
            await pg.click('#btnMenu'); await pg.click('#menu [data-act="vault"]'); await pg.click('#vPin')
            await pg.fill('#pin1', '9999'); await pg.fill('#pin2', '9999'); await pg.click('#pinSet'); await pg.wait_for_selector('#vLock')
            await pg.click('#vLock'); await pg.wait_for_selector('#lockScreen', state='visible')
            check('Lock now shows the lock screen', True)
            await pg.fill('#lockPin', '2468'); await pg.click('#lockGo')
            await pg.wait_for_function("() => /not right/.test(document.querySelector('#lockMsg').textContent)")
            await pg.fill('#lockPin', '9999'); await pg.click('#lockGo'); await pg.wait_for_selector('#lockScreen', state='hidden')
            check('changed PIN works, old PIN does not', True)
            await pg.click('#btnMenu'); await pg.click('#menu [data-act="vault"]')
            await pg.wait_for_selector('.vrow')
            check('private file still there after PIN change', await pg.locator('.vrow').count() == 1)

            # can't turn off the lock while private files exist
            await pg.click('#vOff'); await pg.wait_for_timeout(200)
            check('lock stays on while private files exist', 'first' in await pg.text_content('#toast'))
            await pg.click('.vrow [data-v="del"]'); await pg.wait_for_timeout(300)
            await pg.click('#vOff'); await pg.wait_for_timeout(300)
            await pg.goto(url); await pg.wait_for_timeout(400)
            check('lock can be turned off once empty', not await pg.is_visible('#lockScreen'))

            # too many wrong tries -> wait
            await pg.click('#welcome [data-act="vault"]')
            await pg.fill('#pin1', '1111'); await pg.fill('#pin2', '1111'); await pg.click('#pinSet'); await pg.wait_for_selector('#vLock')
            await pg.goto(url); await pg.wait_for_selector('#lockScreen', state='visible')
            for _ in range(5):
                await pg.fill('#lockPin', '0000'); await pg.click('#lockGo')
                await pg.wait_for_function("() => /not right|Wait/.test(document.querySelector('#lockMsg').textContent)"); await pg.evaluate("() => document.querySelector('#lockMsg').textContent = ''")
            await pg.fill('#lockPin', '1111'); await pg.click('#lockGo'); await pg.wait_for_timeout(300)
            check('after 5 wrong tries, even the right PIN must wait', 'Wait' in await pg.text_content('#lockMsg'))

            # forgot PIN: erase and unlock
            await pg.click('#lockForgot'); await pg.wait_for_timeout(300)
            await pg.goto(url); await pg.wait_for_timeout(400)
            check('Forgot PIN erases and removes the lock', not await pg.is_visible('#lockScreen'))

            check('no page errors', not errs, '; '.join(errs)[:300])
            await b.close()
    finally: srv.terminate()
    print('ALL PASSED' if not fails else f'{len(fails)} FAILED'); sys.exit(1 if fails else 0)
asyncio.run(main())
