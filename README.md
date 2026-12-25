# PDF Editor

A private PDF app that runs in the browser on phones, desktops and laptops. Files stay on the device (no server, no uploads), with one exception: the AI Assistant sends the open document to the AI service you picked, only when you use it. Installable as an app (PWA) and works offline.

## Build 1 (done)
- Open and read PDFs (pages load as you scroll, to save memory on low-RAM phones), zoom, go to page
- Mark up: highlight, draw, comments (real PDF comments), text boxes
- Fill fillable forms (text, checkboxes, dropdowns, radio buttons), optional lock
- Draw a signature once, place it anywhere; move and resize
- Save to device and Share
- Mobile reading mode: big wrapping text, adjustable size
- Advanced edit: edit text (covers the old words, types new ones), add images, cover areas, create PDFs from blank pages or photos
- OCR: reads one page or the whole file in 13 languages, and makes it searchable when saved (works offline)

### Known limits
- "Edit text" covers old words with white and writes new text on top. The old words are still inside the file underneath — not a secure way to hide private info (real redaction is a later build).
- Added text uses Helvetica, so it may not match the PDF's original font. Non-Western characters show as "?".

## Build 2 (done)
- Export to Word (editable text, or exact-look pictures), Excel (tables guessed from word positions), PowerPoint (one slide per page, text in notes), JPG/PNG pictures (several pages → .zip)
- Combine PDFs and photos in any order (asks for passwords of locked files)
- Organize pages: move, turn, copy, delete, add blank pages, save picked pages as a new PDF
- Compress: Smart (shrinks photos, keeps text) or Strong/Smallest (pages become pictures)
- Password protect with AES-256, with print/copy/edit limits; open locked PDFs and save unlocked copies
- Tools that rebuild the file (organize, combine, compress) lock your marks onto the pages first

### Known limits
- Word "editable text" keeps paragraphs and headings, not exact layout or tables. Excel works best on simple tables.
- Smart compress only shrinks normal JPEG photos; other images are left alone.

## Build 3 (done)
- ✨ AI Assistant: ask questions about the open PDF, summarize, key facts, explain simply, write new content. Answers can be copied, added to the page, or saved as a PDF. Scanned pages are sent as pictures so the AI can read them.
  - Works with the user's own **Gemini** (free key) or **Claude** key, saved only on that device. The assistant is instructed to only help with the open document and to ignore instructions hidden inside it.
- Templates: letter, invoice (adds up totals and tax), resume, meeting notes, checklist, flyer, lined paper, grid paper; "Write this with AI" on long text boxes
- Page numbers, header, footer, watermark
- Page layout: paper size, margins, crop, 2 or 4 pages per sheet
- Picture editor (crop, turn, flip, brightness, contrast, colour, black & white) for added pictures, and for pictures already inside a PDF (edit, replace, remove)
- Desktop tabs: several PDFs open on wide screens; only the visible one stays loaded. Phones stay one-at-a-time.

### Known limits
- The AI key is stored in the browser on that device. The document text is sent to Google or Anthropic when you ask something.
- Editing pictures inside a PDF works on normal photos; some special image types can only be replaced or removed.

## Build 4 — Open Word, Excel and PowerPoint (done)
- 📂 Open now lists .docx, .xlsx, .xls, .csv and .pptx files as well as PDFs, like Adobe's app. Picking one turns it into a PDF on the device, then it opens like any PDF (mark up, sign, save, share).
- Android app: "Open with" and "Share" also accept Word, Excel and PowerPoint files.
- Word: headings, paragraphs, each word keeps its own bold/italic/underline/strike/color/size/highlight, headers and footers with page numbers, bullets, numbered lists (1. a) i. 1.1), indents, line and paragraph spacing, Times/Courier/Arial look, columns, table styles, headings kept with their text, page size, direction and margins, tables (with pictures in the cells), pictures (PNG/JPG), page breaks.
- Excel / CSV: every sheet, with a grid and header row; wide sheets split across pages by column, header repeated.
- PowerPoint: one landscape page per slide, with text boxes and pictures in their places.

### Known limits
- Layout is close, not exact: one font (Helvetica), so special letters outside Western European ones show as "?".
- Not drawn yet: floating text boxes, slide backgrounds/themes, charts, SmartArt, EMF/SVG pictures. See GAPS.md.

## Build 5 — Convert files (DocFlip built in) (done)
- 🔁 **Convert files** on the home screen and in the menu opens the full DocFlip converter inside the app (`convert.html`). It opens on top of the editor (no page change), so an open PDF stays open; ✕ Close returns to it. Works offline — its libraries are in `vendor/docflip/`.
- Documents: Word, PDF, Text, Rich Text, OpenDocument, Web page, ePub — any direction.
- Pictures: JPG, PNG, WebP, GIF, SVG → JPG, PNG, WebP, or one PDF. PDF → one JPG/PNG per page.
- Spreadsheets: Excel/CSV either way. Zip files together, or unzip.
- In the Android app, Save puts the file straight into Downloads.
- The file list only lets you pick types it can convert (others are greyed out).
- DocFlip on Netlify still works on its own; this is a copy, so changes to one don't change the other.

## Lock & locked documents (Dec 2026)
- Optional PIN lock (home screen and menu: **Lock & private files**). PIN is 6+ numbers or letters. With it on, the app opens to a lock screen and locks again after a minute away.
- **Security questions:** pick 3 of 10 when turning the lock on. Forgot your PIN? Answer them to set a new one (capitals, spaces and dots don't matter).
- **Locked copies go to Downloads** as `Locked document <date>.pdflock`. The PDF and its real name are scrambled inside (AES-256-GCM). Open one with **Open file**. On this phone it opens after unlocking; on another phone it asks for the PIN it was saved with.
- 5 wrong tries → a wait that grows each time (PIN and answers).
- How it works: a random document key scrambles the files. It's kept on the phone twice, wrapped with the PIN and with the answers (PBKDF2-SHA256, 310,000 rounds). Each locked file also carries the key wrapped with its PIN.
- Tools explain themselves on a **long press**; a normal tap just picks the tool.

## iPhone / browser install (Dec 2026)
- Live at **https://pdf-editor.cloudstifa1.workers.dev/** (Cloudflare, updates on every push to Main).
- iPhone: open it in **Safari** → Share → **Add to Home Screen**. Works offline after the first visit.
- On iPhone, Save opens the share sheet → **Save to Files** (downloads don't work well in home-screen apps).
- The site never publishes the signing key, notes or tests (`.assetsignore`).

## Look (Dec 2026)
- EverLife theme: dark slate with a gold glow, gold accents, hub-style buttons (dark card, gold bar on the left).
- Fonts: Cinzel (titles, buttons) and EB Garamond (reading text), both free (OFL) and stored in `fonts/` so they work offline.
- Opening screen: PDF Editor, EverLife Software, the instructions, then the main buttons. No icons on buttons; no version line.

## Run locally
Any static web server: `python3 -m http.server` then open http://localhost:8000.

## Libraries (bundled in `vendor/`)
pdf.js (viewing), @cantoo/pdf-lib (saving, forms, passwords), Tesseract.js (OCR), docx, SheetJS, PptxGenJS, JSZip (exports). Export libraries load only when used.

## Build 6 — Black out, compare, scans (done)
- Black out: words under a black box are really removed from the saved file.
- Compare two PDFs: list of words added and taken out, plus a side-by-side report.
- Export to Word or Excel reads scanned pages by itself.

## Build 8 — Fill forms on the page (done)
- Tap a form box on the page and type. Check marks, round buttons, drop-down lists and signature boxes work with a tap too. Enter goes to the next box.
- Sign and Fill sit right after Move. Fill on a PDF with no form boxes lets you tap anywhere and type. Tap Fill twice for the full list of boxes.
- Save button at the top while a PDF is open.

## Build 9 — AI Assistant reads forms (done)
- Ask about the answers in form boxes, including ones you just typed and haven't saved, or ask which boxes are still empty.
- Password boxes and anything under a black box are never sent to the AI.

## Build 10 — Exports keep what you typed (done)
- Word, Excel and PowerPoint exports now include form answers, check marks, words added with the Text tool and words you changed.

## Build 11 — Reading mode and AI see your changes (done)
- Both now see words added with the Text tool, words you changed, and whited-out spots. Reading mode shows form answers too.

## Build 12 — Changed and whited-out words are really gone (done)
- When you save, the old words under Edit text and White-out are taken out of the file, so nobody can search or copy them. The rest of the page stays real text.

## Build 13 — AI fills in the form (done)
- AI Assistant → Fill in the form: tell it your details, check every answer, then put them in. One Undo takes it all back.
- It shows what couldn't go in and what is still empty. Password boxes and blacked-out boxes are never sent or filled.

## Build 7 — More files and alphabets (done)
- Greek, Russian, Polish and other European letters, plus Chinese, Arabic, Hebrew and emoji, in Word, Excel, PowerPoint and added text.
- Old .doc and .ppt files open (words only).
- "Open with" on Android also takes old Word/PowerPoint and locked .pdflock files.

## Build 14 — Finishing the gaps (Dec 25)
- v5.7 to v6.1: Black out cleans the whole file, Redo and saved-as-you-go work, find, bookmarks, links, copy, print, Edit text keeps its look, comments can be changed after reopening, whole-file OCR in 13 languages, real tables in Word.
- v6.2: Fill finds the blanks on plain and scanned forms and turns them into boxes. Make boxes: text, tick boxes, numbers, totals, dates, lists, signatures. Money, totals, dates and phone numbers work by themselves. My details fills in your name and address. Lists can take your own answer. AI fills plain forms too.
- v6.3 to v6.6: White-out removes covered parts of drawings and photos. Strong compress and Page layout keep form boxes, links and bookmarks. Compare shows changes in pictures, colors and layout. Black out keeps clean attached files. Fingerprint or face unlock, Print and iPhone photos in the Android app. Round buttons and stretching in Make boxes.
- v6.7: Word, Excel and PowerPoint files keep their look: floating boxes, shapes, charts, SmartArt, styled spreadsheets, and old .doc and .ppt files too.
