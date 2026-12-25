# PDF Editor — rules and map for Claude

Read this first in any new chat. Update "Done" and "Next" at the end of every work session.
Raven works from an Android phone (2 GB RAM, Android 12) by voice and doesn't write code. Claude writes, tests, pushes.

## What it is
PDF Editor: A private PDF app that runs in the browser on phones, desktops and laptops. Files stay on the device (no server, no uploads), except when the AI Assistant is used: then the document goes to the AI service the person picked. Installable as an app (PWA) and works offline.

## Rules
- Add features, never remove existing ones (unless Raven says so).
- Every feature gets tests.
- Edit only the parts that need changing; don't reread whole files.
- Text bright and high contrast.
- Built-in AI assistant in every app.
- Avoid passwords; no paid services without warning Raven first with the cost.
- This repo is public on purpose. Don't make it private.

## Website (iPhone testers)
Cloudflare Workers project `pdf-editor` → https://pdf-editor.cloudstifa1.workers.dev/ (auto-deploys from `Main`). `wrangler.jsonc` + `.assetsignore` keep the signing key, notes and tests off the site. iPhone: Safari → Share → Add to Home Screen. Test: `tests/test_iphone.py` (WebKit). If WebKit crashes at once, run it with `GALLIUM_DRIVER=softpipe`.

## How builds work
Push to `Main` (capital M; the lowercase `main` branch is an old copy) → GitHub Actions runs the tests and builds the APK, then puts it on the **"latest" release** (Releases → latest → download the APK on the phone).
Run `python3 .github/basic_checks.py` before pushing.

## More detail
- `README.md` (features and status)
- `GAPS.md` (what Adobe Acrobat has that this app doesn't yet)

## Done
- Builds 1–3 (see README).
- Build 4: Open Word/Excel/PowerPoint/CSV → PDF (`js/office.js`, test `tests/test_office.py`). Android Open with / Share accept them too.
- Build 5: Convert files = DocFlip copied in as `convert.html` (libs in `vendor/docflip/`, test `tests/test_convert.py`). Saves through AndroidBridge in the APK.
- Look: EverLife theme (dark + cerulean blue `#3fb0e0`, was gold until Dec 22; highlighter/pen inks and note pins stay yellow, Cinzel/EB Garamond in `fonts/`, hub-style buttons), test `tests/test_theme.py`. Keep text bright (tests check 7:1).
- Lock & locked documents: `js/vault.js` (random doc key wrapped by PIN and by 3 security answers; locked copies saved to Downloads as `.pdflock`, magic `EVLOCK2`), test `tests/test_vault.py`. Raven wants files in Downloads, not kept inside the app.
- Interface tidy (Dec 22, v4.1.0): ⋮ menu grouped (File/Edit/Pages/Convert/Lock, two across), page counter in the top bar under the file name (`#docBox`), blue arrows on the tool bar (`toolArrows` in `js/app.js`), test `tests/test_interface.py`. New menu items go in the matching `.menu-group`.
- Word import v4.2.0: every run keeps its own style (`runsOf`/`richLines`/`drawLine`), styles.xml, headers/footers per section with page numbers (`headersFooters`), in `js/office.js`; fixture `rich.docx`. v4.3.0: real list numbers and indents (`wordNumbers`, `startOf`), fixture `lists.docx`. v4.4.0: pictures in table cells (`picsOf`, `cellParas`), fixture `tablepics.docx`. v4.5.0: page size and margins per section (`paperOf`, `hf.use`), fixture `paper.docx`. v4.6.0: line and paragraph spacing (`spOf`, `lineH`), fixture `spacing.docx`. v4.7.0: font families (`family`), columns (`w.hard`/`w.newPage`, `level`), keep-with-next and lone lines, inner tables and table styles (`layTable`, `tableLook`), fixture `layout.docx`.
- v4.8.0: Black out tool (`js/redact.js`: page rebuilt as a picture + safe invisible text, old objects deleted; every text reader must go through `openItems`/`openWords`), Compare two PDFs (`js/compare.js`), scans read automatically for Word/Excel export (`readScan`). Test `tests/test_redact_compare.py`.
- v4.9.0: other alphabets (`js/letters.js`: real Noto fonts for Greek/Cyrillic/European in `vendor/letters/`, canvas pictures for the rest; draw text with `L.text`, measure with `L.ruler`, call `finish()`), old .doc/.ppt words (`js/oldoffice.js`), "Open with" for .doc/.ppt/.pdflock (Android manifest, web `file_handlers`), HEIC where the device can read it.
- v5.0.0: Black out a word everywhere (`findWord`), edit a whole paragraph with re-wrapping (`paragraphAt`, `fitText` in `js/app.js`).
- v5.1.0: type in form boxes on the page (`js/fields.js`: an answer is a mark `{type:'field'}` in `S.annots`, one per box name; `applyAnswers` writes it into the real box in `buildPdf`), Sign and Fill right after Move, Save in the top bar (`#btnSave`), honest AI wording on the opening screen. Test `tests/test_fill.py`, fixture `form.pdf`.
- v5.2.0: AI Assistant reads form answers (`answersForAI` in `js/fields.js`, fresh for every question; page words are cached in `S.aiDoc` until a black box changes). Never sent: password boxes, blacked-out boxes/words, blacked-out parts of scanned pages (`cover` in `pageImage`); `hiddenSpots` finds them all, and earlier chat isn't resent after a black-out. Organize/Combine rebuild the form with `adoptForm`. Test `tests/test_ai_forms.py` (fake AI service), fixture `aiform.pdf`.
- v5.3.0: Word/Excel/PowerPoint exports include form answers, Text tool words and changed words (`js/pagewords.js` `wordsNow`, answers from `shownAnswers` in `js/fields.js`; passwords and black boxes stay out). Test `tests/test_export_answers.py`.
- v5.4.0: Reading mode and the AI Assistant use `wordsNow` too, so they see Text tool words, changed words and form answers (scans: `scanWords`, `typedOn`, `coversOn`). `S.aiDoc` is dropped when any of those marks change (`S.aiMarks`). Tests in `tests/test_ai_forms.py`.
- v5.5.0: words under White-out and Edit text covers are removed from the saved file (`js/takeout.js` `takeOut`, first step of `buildPdf`: rewrites the page's text instructions; pictures and fonts it can't measure → `asPicture`; a second pass with pdf.js double-checks). Edit text covers carry `words: true`. Test `tests/test_takeout.py`, fixture `covered.pdf`.
- v5.6.0: AI fills in form boxes: AI Assistant → "Fill in the form" (`openFill`/`checkFill` in `js/ai.js`, `boxesToFill` in `js/fields.js` checks each suggestion). Nothing goes in until "Put in form"; one Undo (`setAnswer(...list)`). Test `tests/test_ai_fill.py`.
- v5.6.1: when the chosen AI model is retired (404), `findModel` in `js/ai.js` tries the others and remembers the one that works. No red letters on buttons, bright hint words. Test `tests/test_ai_model.py`.
- v5.6.2: AI waits have a limit (`fetchFor`, code `SLOW`): form filling asks for low thinking, after 45 s it moves to a flash-lite model, shows seconds and a Stop button (`busy(text, onStop)`). Raven tried AI form filling on the phone with a real Gemini key: it worked. Tests in `tests/test_ai_fill.py`.
- v5.7.0: Black out cleans the whole file (`js/scrub.js`: bookmarks, comments, links, answers; attached files are left out; warns when the words still show elsewhere). Unchanged files save byte for byte. Asks before breaking a signature or owner limits (`mayChange`). Test `tests/test_scrub.py`.
- v5.8.0: Organize works inside the same file, Combine merges bookmarks/files/links (`js/doctree.js`). Undo steps are marks or a whole file (`fileState`, pass `{ prev }` to `loadBytes` in any tool that rebuilds the file), Redo, keyboard shortcuts, unsaved work kept in IndexedDB until saved or closed (`js/autosave.js`; never private or locked files). Test `tests/test_keep.py`.
- v5.9.0: Find a word, Bookmarks, tapping links (web address shown first), Copy text tool (`js/find.js`), Print (`js/print.js`; in the APK it points to Share for now). Test `tests/test_read.py`.
- v6.0.0: Edit text keeps color, bold, slant and background, and uses the page's own font when it has the letters (`js/textstyle.js`). Highlights and drawings are saved as real PDF comments; marks already in a file can be read, moved, changed and deleted (`js/marks.js`: `gone`/`said` entries in `S.annots` point at pdf.js ids). `buildPdf(S, { flat: true })` paints them for tools that can't carry comments. Test `tests/test_marks.py`.
- v6.1.0: OCR for the whole file and 13 languages (`js/ocr.js`, files in `vendor/ocr/lang`, one engine kept for 20 s), invisible words in any alphabet (`js/ghost.js`), real tables in Word export (`blocksOf` in `js/convert.js`). Test `tests/test_ocr.py`.
- v6.2.0: Make boxes tool (`js/boxes.js`: `rebuild` changes the file, one Undo), blanks found on plain and scanned pages by looking at the page picture (`js/blanks.js`), totals/money/dates (`js/formulas.js`: PDF scripts are never run, only recognized; `look` on an answer = how it shows, `value` = what's stored), My details (`js/details.js`, localStorage `my.details`), type-in lists, AI fills plain forms. Test `tests/test_boxes.py`, fixtures `blanks`, `blankscan`, `calc`.
- v6.3.0: White-out takes covered parts out of drawings and photos too (`js/wipe.js`, called from `strip` in `js/takeout.js`; page-as-picture only for photo kinds it cannot rewrite). Strong compress (`asPicture`) and Page layout (`resize`, `sheets`) change the pages in place, so form boxes, links, comments and bookmarks keep working. Test `tests/test_keepform.py`, fixture `drawn.pdf`.
- v6.4.0: Compare also shows changes in pictures, lines, colors, letter size and style, paper size and moved words (`js/looks.js`). Black out looks inside attached files and keeps the clean ones (`filesWorthKeeping` in `js/scrub.js`; anything it cannot read fully stays out). Tests in `tests/test_redact_compare.py` and `tests/test_scrub.py`, fixtures `looks_old`, `looks_new`.
- v6.5.0: Fingerprint or face unlock (`js/finger.js`: passkey "prf" in browsers, `fingerSeal`/`fingerOpen` in `MainActivity.java`; the sealed key is `fp` in `lock.v2`), Print from the APK (`printFile`), HEIC photos read by the phone in the APK (`photoToJpeg`, `readable` in `js/ui.js`). Phone parts are only tested with a fake bridge. Java can be compile-checked without the SDK against Robolectric `android-all` from Maven Central. Test `tests/test_device.py`.
- v6.6.0: Round buttons (`pick` in `js/boxes.js`), round marks found on forms (`rounds` in `js/blanks.js`), drag the bottom right corner to stretch a box. Fixture `rounds.pdf`.
- v6.7.0: Office files keep their look: `js/drawml.js` (shapes, groups, pictures, tables, SmartArt; `Pen` draws from the top left), `js/charts.js`, `js/slides.js` (.pptx with layout and master), `js/sheets.js` (.xlsx styles, merges, charts, page breaks), floating boxes and watermarks in Word (`drawFloats`, `boxText`, `w.zones` in `js/office.js`), old files rewritten as new ones (`js/oldword.js`, `js/oldslides.js`). Fonts with Calibri/Cambria/Georgia widths in `vendor/letters` (Carlito, Caladea, Gelasio; `lettersFor`). Test `tests/test_office_look.py`. Compare with LibreOffice when changing it.
- One Open button (top bar). Tool hints only on long press.
- Signing: release APKs use the PRIVATE EverLife key (`everlife-pdf-editor.p12`, alias `everlife-pdf-editor`, cert SHA-256 E4:23:37:7C…BA:72). Never in the repo. Env: PDF_KEYSTORE, PDF_KEYSTORE_PASSWORD; CI secret PDF_KEYSTORE_B64. Raven keeps the backup. From v4.0 on; phones with 3.x must uninstall once. Old sideload key = debug only.
- GitHub Actions blocked by a GitHub billing problem (Dec 2026): build the APK locally with `gradle --init-script` pointing at Google's Maven Central mirror (`maven-central.storage-download.googleapis.com/maven2`) + `google()`.

## Next
- Pick from GAPS.md. Top item: fingerprint/face unlock (needs Raven to test on a phone). E-signing, syncing and the App Store need a server or a paid account: ask Raven first.
- Never search inside `vendor/` (OCR + PDF libraries, several MB each). Use `grep --exclude-dir=vendor`.
