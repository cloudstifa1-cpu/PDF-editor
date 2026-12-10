"""Lock screen, locked documents (Downloads) and security questions test.
Run from the repo root:  python3 tests/test_vault.py"""
import asyncio, os, subprocess, sys, time
from playwright.async_api import async_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); PORT = 8793
PDF = os.path.join(ROOT, 'tests/fixtures/sample.pdf')

async def main():
    srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(1)
    fails = []
    def check(n, ok, info=''):
        print(('PASS ' if ok else 'FAIL ') + n, info); fails.append(n) if not ok else None
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(); url = f'http://localhost:{PORT}/'
            ctx = await b.new_context(viewport={'width': 380, 'height': 800}, accept_downloads=True)
            pg = await ctx.new_page(); errs = []
            pg.on('pageerror', lambda e: errs.append(str(e)))
            pg.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
            toast = lambda: pg.text_content('#toast')
            await pg.goto(url)
            check('no lock screen until a PIN is set', not await pg.is_visible('#lockScreen'))

            # --- set up: PIN + 3 of 10 questions ---
            await pg.click('#welcome [data-act="vault"]')
            check('10 security questions to choose from', await pg.locator('#q0 option').count() == 10)
            async def fill_setup(pin1, pin2, qs, ans):
                await pg.fill('#pin1', pin1); await pg.fill('#pin2', pin2)
                for i in range(3):
                    await pg.select_option(f'#q{i}', str(qs[i])); await pg.fill(f'#a{i}', ans[i])
                await pg.click('#pinSet'); await pg.wait_for_timeout(300)
            await fill_setup('2468', '2468', [0, 3, 7], ['Rex', 'Ann', 'Mr Cole'])
            check('PIN under 6 is refused', 'at least 6' in await toast())
            await fill_setup('246810', '246810', [0, 0, 7], ['Rex', 'Ann', 'Mr Cole'])
            check('same question twice is refused', 'three different' in await toast())
            await fill_setup('246810', '246810', [0, 3, 7], ['Rex', '', 'Mr Cole'])
            check('blank answer is refused', 'all three' in await toast())
            await fill_setup('246810', '246810', [0, 3, 7], ['Rex', 'Ann Marie', 'Mr. Cole'])
            await pg.wait_for_selector('#vLock')
            check('lock turned on', True)

            # --- locked copy goes to Downloads ---
            await pg.click('#vClose')
            await pg.set_input_files('#filePdf', PDF); await pg.wait_for_selector('.page canvas')
            await pg.click('#btnMenu'); await pg.click('#menu [data-act="vault"]'); await pg.click('#vAdd')
            await pg.fill('#savePin', '111111'); await pg.click('#spGo'); await pg.wait_for_timeout(1500)
            check('wrong PIN will not save a locked copy', 'not right' in await toast() and await pg.is_visible('#savePin'))
            await pg.fill('#savePin', '246810')
            async with pg.expect_download() as dl:
                await pg.click('#spGo')
            d = await dl.value; data = open(await d.path(), 'rb').read()
            check('locked copy saved as a download (.pdflock)', d.suggested_filename.endswith('.pdflock') and 'sample' not in d.suggested_filename, d.suggested_filename)
            check('locked copy is scrambled (no readable PDF or name inside)', data.startswith(b'EVLOCK2\n') and b'%PDF' not in data and b'Hello world' not in data and b'sample' not in data)
            locked = os.path.join(ROOT, 'tests/fixtures/_locked.pdflock'); open(locked, 'wb').write(data)

            try:
                # --- reopen app: lock screen ---
                await pg.goto(url); await pg.wait_for_selector('#lockPin')
                check('lock screen shows when the app opens', True)
                await pg.fill('#lockPin', '000000'); await pg.click('#lockGo')
                await pg.wait_for_function("() => /not right/.test(document.querySelector('#lockMsg').textContent)")
                check('wrong PIN is refused', await pg.is_visible('#lockScreen'))
                await pg.fill('#lockPin', '246810'); await pg.click('#lockGo'); await pg.wait_for_selector('#lockScreen', state='hidden')
                check('right PIN unlocks', True)

                # --- open the locked file with the normal Open ---
                await pg.set_input_files('#filePdf', locked); await pg.wait_for_selector('.page canvas')
                await pg.wait_for_function("() => /sample/.test(document.querySelector('#docName').textContent)")
                check('locked copy opens through Open file, with its real name', True)

                # --- forgot PIN: answer questions ---
                await pg.evaluate("() => import('/js/vault.js').then(m => m.lockNow())"); await pg.wait_for_selector('#lockPin')
                await pg.click('#lockForgot')
                labels = await pg.inner_text('#lockScreen')
                check('reset shows the 3 chosen questions', 'first pet' in labels and "mother's middle" in labels and 'favorite teacher' in labels)
                await pg.fill('#fa0', 'Rex'); await pg.fill('#fa1', 'Wrong'); await pg.fill('#fa2', 'Mr Cole')
                await pg.fill('#np1', '135790'); await pg.fill('#np2', '135790'); await pg.click('#fGo')
                await pg.wait_for_function("() => /not right/.test(document.querySelector('#lockMsg').textContent)")
                check('wrong answer will not reset', await pg.is_visible('#lockScreen'))
                await pg.fill('#fa0', '  REX '); await pg.fill('#fa1', 'ann marie'); await pg.fill('#fa2', 'Mr Cole')
                await pg.click('#fGo'); await pg.wait_for_selector('#lockScreen', state='hidden')
                check('right answers reset the PIN (capitals, spaces, dots ignored)', True)
                await pg.goto(url); await pg.wait_for_selector('#lockPin')
                await pg.fill('#lockPin', '246810'); await pg.click('#lockGo')
                await pg.wait_for_function("() => /not right/.test(document.querySelector('#lockMsg').textContent)")
                await pg.fill('#lockPin', '135790'); await pg.click('#lockGo'); await pg.wait_for_selector('#lockScreen', state='hidden')
                check('old PIN stops working, new PIN works', True)
                await pg.set_input_files('#filePdf', locked); await pg.wait_for_selector('.page canvas')
                await pg.wait_for_function("() => /sample/.test(document.querySelector('#docName').textContent)")
                check('older locked copy still opens on this phone after reset', True)

                # --- another phone: needs the PIN it was saved with ---
                ctx2 = await b.new_context(viewport={'width': 380, 'height': 800}); pg2 = await ctx2.new_page()
                await pg2.goto(url); await pg2.set_input_files('#filePdf', locked)
                await pg2.wait_for_selector('#filePin'); await pg2.fill('#filePin', '999999'); await pg2.click('#fpGo')
                await pg2.wait_for_function("() => /does not open/.test(document.querySelector('#toast').textContent)")
                check('other phone: wrong PIN refused', True)
                await pg2.set_input_files('#filePdf', locked)
                await pg2.wait_for_selector('#filePin'); await pg2.fill('#filePin', '246810'); await pg2.click('#fpGo')
                await pg2.wait_for_selector('.page canvas')
                check('other phone: opens with the PIN it was saved with', 'sample' in await pg2.inner_text('#docName'))
                await ctx2.close()
            finally:
                os.remove(locked)

            # --- too many tries -> wait ---
            await pg.goto(url); await pg.wait_for_selector('#lockPin')
            for _ in range(5):
                await pg.fill('#lockPin', '000000'); await pg.click('#lockGo')
                await pg.wait_for_function("() => /not right|Wait/.test(document.querySelector('#lockMsg').textContent)")
                await pg.evaluate("() => document.querySelector('#lockMsg').textContent = ''")
            await pg.fill('#lockPin', '135790'); await pg.click('#lockGo'); await pg.wait_for_timeout(300)
            check('after 5 wrong tries, even the right PIN must wait', 'Wait' in await pg.text_content('#lockMsg'))
            await pg.evaluate("() => localStorage.removeItem('lock.fails')")
            await pg.fill('#lockPin', '135790'); await pg.click('#lockGo'); await pg.wait_for_selector('#lockScreen', state='hidden')

            # --- change PIN, turn off ---
            await pg.click('#welcome [data-act="vault"]'); await pg.click('#vPin')
            await pg.fill('#pin1', 'abcdef'); await pg.fill('#pin2', 'abcdef'); await pg.click('#pinSet'); await pg.wait_for_selector('#vOff')
            await pg.click('#vLock'); await pg.fill('#lockPin', 'abcdef'); await pg.click('#lockGo'); await pg.wait_for_selector('#lockScreen', state='hidden')
            check('Change PIN works', True)
            await pg.click('#welcome [data-act="vault"]'); await pg.click('#vOff'); await pg.goto(url); await pg.wait_for_timeout(400)
            check('lock can be turned off', not await pg.is_visible('#lockScreen'))
            check('no page errors', not errs, '; '.join(errs)[:300])
            await b.close()
    finally: srv.terminate()
    print('ALL PASSED' if not fails else f'{len(fails)} FAILED'); sys.exit(1 if fails else 0)
asyncio.run(main())
