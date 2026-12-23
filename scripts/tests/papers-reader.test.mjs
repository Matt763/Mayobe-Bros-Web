// The reader's view patch (js/pdf-view.js) and the rules of the reader that go with it (js/papers-reader.js, css/papers-reader.css).
//   node --no-warnings --test scripts/tests/papers-reader.test.mjs
// No browser needed. The behaviour itself (the canvas has no watermark, Download is byte-identical to the published file, Print draws the
// published file, every broken patch falls back, the switch, a phone) was driven in Chromium: see the session report.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAGIC, HEADER, VIEW_DIR, VIEW_EXT, patchUrl, stemOf, mask, crc32, pack, applyPatch } from '../../js/pdf-view.js';
import { downloadName, docFileName } from '../../js/papers-reader.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const JS = read('js/papers-reader.js'), CSS = read('css/papers-reader.css'), VIEW = read('js/pdf-view.js');
const code = JS.replace(/\/\*[\s\S]*?\*\//g, '');
const method = (name, from = code) => { // text of one class method, from "  name(" to the next method at the same indent
  const m = new RegExp(`\\n  (async )?${name}\\(`).exec(from); assert.ok(m, `method ${name} exists`);
  const i = m.index;
  const rest = from.slice(i + 1), j = rest.slice(2).search(/\n  (async )?[a-zA-Z]+\([^)]*\) \{/);
  return j < 0 ? rest : rest.slice(0, j + 2);
};

const STEM = '35df418b0760b114';
const enc = (s) => new TextEncoder().encode(s);
const BASE = enc('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\nstartxref\n9\n%%EOF\n');
const UPDATE = enc('\n2 0 obj\n<< /Length 1 >>\nstream\nQ\nendstream\nendobj\ntrailer\n<< /Root 1 0 R /Prev 9 >>\nstartxref\n77\n%%EOF\n');
const patch = (update = UPDATE, base = BASE, stem = STEM) => pack(update, base.length, stem);

/* ---------------- the patch format ---------------- */
test('format constants: magic MBV1, 12-byte header, /view/<hash>.mbv', () => {
  assert.equal(MAGIC, 'MBV1');
  assert.equal(HEADER, 12);
  assert.equal(VIEW_DIR, '/view/');
  assert.equal(VIEW_EXT, '.mbv');
  assert.equal(patchUrl(STEM), `/view/${STEM}.mbv`);
  const p = patch();
  assert.equal(new TextDecoder().decode(p.subarray(0, 4)), 'MBV1');
  const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
  assert.equal(dv.getUint32(4, false), BASE.length, 'base length, big endian');
  assert.equal(dv.getUint32(8, false), crc32(UPDATE), 'CRC-32 of the update, big endian');
  assert.equal(p.length, HEADER + UPDATE.length);
});

test('crc32 is the IEEE one; mask is its own inverse and depends on the stem', () => {
  assert.equal(crc32(enc('123456789')), 0xcbf43926);
  assert.equal(crc32(new Uint8Array()), 0);
  const data = enc('some payload with every kind of byte \u0000ÿ');
  assert.deepEqual(mask(mask(data, STEM), STEM), data);
  assert.notDeepEqual(mask(data, STEM), data);
  assert.notDeepEqual(mask(data, STEM), mask(data, '0000000000000000'));
  assert.deepEqual(mask(data, STEM), mask(data, STEM), 'deterministic');
});

test('stemOf: the 16-hex name of a /pdf or /view address, else nothing', () => {
  assert.equal(stemOf(`/pdf/${STEM}.pdf`), STEM);
  assert.equal(stemOf(`https://mayobebros.com/view/${STEM}.mbv?x=1#y`), STEM);
  assert.equal(stemOf(`/pdf/${STEM.toUpperCase()}.pdf`), STEM, 'case does not matter');
  for (const bad of ['', '/pdf/abc.pdf', `/pdf/${STEM}0.pdf`, `/pdf/${STEM}.txt`, `/pdf/${STEM.replace('3', 'g')}.pdf`, `/x${STEM}.pdf`, null, undefined]) assert.equal(stemOf(bad), '', String(bad));
});

test('applyPatch: base + update, byte for byte, and the base is left alone', () => {
  const base = BASE.slice(), out = applyPatch(base, patch(), STEM);
  assert.ok(out instanceof Uint8Array);
  assert.equal(out.length, BASE.length + UPDATE.length);
  assert.deepEqual(out.subarray(0, BASE.length), BASE, 'the published bytes come first, unchanged');
  assert.deepEqual(out.subarray(BASE.length), UPDATE, 'then the update');
  assert.deepEqual(base, BASE, 'the input is not modified (the reader keeps it for Download and Print)');
  assert.notEqual(out.buffer, base.buffer, 'a new buffer: pdf.js takes ownership of it');
});

test('applyPatch works on a view into a larger buffer (a fetch body can arrive that way)', () => {
  const p = patch(), big = new Uint8Array(p.length + 20); big.set(p, 7);
  assert.deepEqual(applyPatch(BASE, big.subarray(7, 7 + p.length), STEM), applyPatch(BASE, p, STEM));
});

test('applyPatch refuses everything that is not exactly this patch for this file (the reader then shows the published file)', () => {
  const good = patch(), flip = (i) => { const c = good.slice(); c[i] ^= 0x01; return c; };
  assert.ok(applyPatch(BASE, good, STEM), 'sanity: the good one works');
  const refused = {
    'wrong magic': flip(0),
    'old magic (MBV0)': (() => { const c = good.slice(); c[3] = 0x30; return c; })(),
    'wrong base length': flip(7),
    'damaged CRC field': flip(11),
    'damaged payload (CRC)': flip(HEADER + 5),
    'damaged last byte': flip(good.length - 1),
    'truncated': good.subarray(0, good.length - 3),
    'header only': good.subarray(0, HEADER),
    'shorter than the header': good.subarray(0, 8),
    'empty': new Uint8Array(),
    'text': enc('<html>404 not found</html>'),
    'a PDF instead of a patch': BASE,
    'trailing bytes after the patch': (() => { const c = new Uint8Array(good.length + 1); c.set(good); c[good.length] = 10; return c; })(),
  };
  for (const [name, bad] of Object.entries(refused)) assert.equal(applyPatch(BASE, bad, STEM), null, name);
  // a patch built for another file name, or for a base of another length
  assert.equal(applyPatch(BASE, good, '0123456789abcdef'), null, 'another stem unmasks to noise');
  assert.equal(applyPatch(enc('%PDF-1.4\nsomething else entirely\n%%EOF\n'), good, STEM), null, 'another base length');
  // the update must be a complete revision
  assert.equal(applyPatch(BASE, patch(enc('no end marker')), STEM), null, 'update without %%EOF');
  assert.equal(applyPatch(enc('not a pdf at all, but the right length for the patch'), pack(UPDATE, 'not a pdf at all, but the right length for the patch'.length, STEM), STEM), null, 'base without %PDF-');
});

test('applyPatch never throws on odd input', () => {
  for (const [b, p, s] of [[null, null, null], [BASE, null, STEM], [null, patch(), STEM], ['x', 'y', STEM], [BASE, patch(), ''], [BASE, patch(), 'ZZZZZZZZZZZZZZZZ'], [BASE, patch(), STEM.toUpperCase()], [BASE.buffer, patch(), STEM], [BASE, [1, 2, 3], STEM]]) {
    assert.doesNotThrow(() => applyPatch(b, p, s));
    assert.equal(applyPatch(b, p, s), null);
  }
});

/* ---------------- against the owner's reference and real trial files, when they are on this machine ---------------- */
const REF = '/run/media/mclean/New Volume/MY WEBSITE PROJECTS/Mayobe Results Website/public/assets/js/pdf-view.js';
test('same format as the owner\'s pdf-view.js: the reference packs what this applies, and the reverse', { skip: !fs.existsSync(REF) }, async () => {
  const ref = await import(REF);
  assert.equal(ref.MAGIC, MAGIC); assert.equal(ref.HEADER, HEADER); assert.equal(ref.VIEW_DIR, VIEW_DIR);
  assert.deepEqual(ref.pack(UPDATE, BASE.length, STEM), pack(UPDATE, BASE.length, STEM), 'byte-identical patch');
  assert.deepEqual(applyPatch(BASE, ref.pack(UPDATE, BASE.length, STEM), STEM), ref.applyPatch(BASE, pack(UPDATE, BASE.length, STEM), STEM));
  assert.equal(ref.stemOf(`/pdf/${STEM}.pdf`), stemOf(`/pdf/${STEM}.pdf`));
});
const TRIAL = '/home/mclean/papers-site/trial';
const trial = fs.existsSync(path.join(TRIAL, 'view')) ? fs.readdirSync(path.join(TRIAL, 'view')).filter((f) => /^[0-9a-f]{16}\.mbv$/.test(f)) : [];
test('real stamped papers: the patch of each trial file applies to its published PDF and to nothing else', { skip: !trial.length }, () => {
  for (const f of trial) {
    const stem = f.slice(0, 16);
    const pdf = new Uint8Array(fs.readFileSync(path.join(TRIAL, 'pdf', `${stem}.pdf`))), pat = new Uint8Array(fs.readFileSync(path.join(TRIAL, 'view', f)));
    const out = applyPatch(pdf, pat, stem);
    assert.ok(out, `${stem} applies`);
    assert.equal(out.length, pdf.length + pat.length - HEADER);
    assert.deepEqual(out.subarray(0, pdf.length), pdf);
    assert.equal(new TextDecoder().decode(out.subarray(out.length - 6)), '%%EOF\n');
    for (const other of trial) if (other !== f) assert.equal(applyPatch(pdf, new Uint8Array(fs.readFileSync(path.join(TRIAL, 'view', other))), stem), null, `${other} does not fit ${stem}`);
  }
});

/* ---------------- the file name of a download ---------------- */
test('downloadName: plain ASCII from the subtitle and the title, a label only when it says something, never a path', () => {
  assert.equal(downloadName('NECTA CSEE 2019', 'Additional Mathematics', ''), 'NECTA CSEE 2019 Additional Mathematics.pdf');
  assert.equal(downloadName('NECTA CSEE 2019', 'Physics', 'Paper 2'), 'NECTA CSEE 2019 Physics - Paper 2.pdf');
  assert.equal(downloadName('NECTA PSLE 2004', 'Uraia na Maadili / Civic', 'Practical 3A'), 'NECTA PSLE 2004 Uraia na Maadili Civic - Practical 3A.pdf');
  assert.equal(downloadName('', 'Kiswahili', ''), 'Kiswahili.pdf');
  assert.equal(downloadName('', '', ''), 'document.pdf');
  assert.equal(downloadName('NECTA', 'Sé ñandú ‘quoted’ “x”', ''), 'NECTA Se nandu quoted x.pdf', 'accents folded, curly quotes dropped');
  for (const bad of ['../../etc/passwd', 'a\\b:c*d?e"f<g>h|i', '\u0000\u001f tab\tname', '...', '   ']) {
    const n = downloadName('NECTA', bad, '');
    assert.match(n, /^[A-Za-z0-9 ._()&,'+-]+\.pdf$/, n);
    assert.ok(!/\.\.|[\\/]/.test(n), n);
    assert.ok(!/^[\s.-]/.test(n), n);
  }
  assert.ok(downloadName('x'.repeat(300), 'y', '').length <= 124, 'at most 120 characters and the extension');
});

/* ---------------- the three files: wording and structure ---------------- */
test('docFileName: a solution says so at the end of its name, a paper keeps the name it always had', () => {
  const name = (label, labels) => docFileName('NECTA CSEE 2023', 'Physics', label, labels);
  // one paper and its solution
  assert.equal(name('Paper', ['Paper', 'Solution']), 'NECTA CSEE 2023 Physics.pdf', 'no pointless "- Paper"');
  assert.equal(name('Solution', ['Paper', 'Solution']), 'NECTA CSEE 2023 Physics-solution.pdf');
  assert.equal(name('Solution', ['Solution']), 'NECTA CSEE 2023 Physics-solution.pdf', 'a solution alone');
  // several papers, some with a solution
  const many = ['Paper 1', 'Paper 1 solution', 'Paper 2', 'Practical 2A: 3hr Advanced Instructions solution'];
  assert.equal(name('Paper 1', many), 'NECTA CSEE 2023 Physics - Paper 1.pdf');
  assert.equal(name('Paper 1 solution', many), 'NECTA CSEE 2023 Physics-paper-1-solution.pdf');
  assert.equal(name(many[3], many), 'NECTA CSEE 2023 Physics-practical-2a-3hr-advanced-instructions-solution.pdf');
  // pages without a solution: exactly as before
  assert.equal(name('Paper', ['Paper']), 'NECTA CSEE 2023 Physics.pdf');
  assert.equal(name('Paper 2', ['Paper 1', 'Paper 2']), downloadName('NECTA CSEE 2023', 'Physics', 'Paper 2'));
  assert.equal(name('Paper', ['Paper', 'Paper 2']), downloadName('NECTA CSEE 2023', 'Physics', 'Paper'));
  assert.equal(name('', ['']), 'NECTA CSEE 2023 Physics.pdf');
  // the end is never cut off, and a label can never make a path
  for (const [title, label] of [['x'.repeat(300), 'Solution'], ['x'.repeat(300), `${'Practical '.repeat(30)}solution`], ['Physics', '../../etc solution']]) {
    const n = docFileName('NECTA', title, label, [label]);
    assert.match(n, /-solution\.pdf$/); assert.ok(n.length <= 124, n); assert.doesNotMatch(n, /[\\/]|\.\./);
  }
});

test('solutions are ours and are only called solutions: no other word for them, and no other source named, in the three files', () => {
  for (const [name, text] of [['js/papers-reader.js', JS], ['css/papers-reader.css', CSS], ['js/pdf-view.js', VIEW]]) {
    assert.doesNotMatch(text, /original|\bscan|tetea|maktaba|marking scheme|official|necta(?:'s|’s)? solution/i, name);
  }
  assert.doesNotMatch(CSS, /ppr__kind|ppr__chip--/, 'the old switch and chip variants are gone');
});

test('the switch is a plain list of labels, shown only when there is more than one document; a single one shows its label as a chip', () => {
  const build = method('build');
  assert.match(build, /this\.docs\.length > 1\s*\? this\.docSwitch = h\('div', \{ class: 'ppr__docs'/);
  assert.match(build, /'data-act': 'doc'/);
  assert.match(build, /d\.label \|\| `Document \$\{i \+ 1\}`/, 'a button is named by the document\'s label');
  assert.match(build, /this\.label \? h\('span', \{ class: 'ppr__chip' \}, this\.label\)/, 'one paper: its label in the title bar');
  assert.match(code, /case 'doc': return this\.switchTo\(\+t\.dataset\.i\)/);
  assert.match(method('switchTo'), /this\.patchHref = d\.patchHref/, 'the next paper brings its own patch');
  assert.match(method('resetDoc'), /this\.publishedBytes = null/, 'the published bytes of the paper just left are dropped');
  for (const sel of ['.ppr__docs', '.ppr__doc ', '.ppr__doc[aria-pressed="true"]', '.ppr__chip']) assert.ok(CSS.includes(sel), sel);
  assert.match(CSS, /\.ppr__docs \{[^}]*overflow-x: auto/, 'labels that do not fit slide sideways instead of pushing the tools');
  assert.match(CSS, /\.ppr__doc::after \{ content: ""; position: absolute; inset: -9px -2px; \}/, 'a tap area of 44 px or more');
  // up to ten labels: a row of its own on a wide screen when they do not fit beside the title, and an end that holds more fades out
  assert.match(method('fitDocs'), /toggle\('has-docrow', !this\.chromeNarrow\(\) &&/);
  assert.match(method('measureChrome'), /this\.fitDocs\(\)/, 'measured again on every resize');
  assert.match(CSS, /@media \(min-width: 1024px\) \{\s*\.ppr\.has-docrow/);
  assert.match(CSS, /\.ppr__docs\.more-left\.more-right \{[^}]*mask-image/);
});

test('the words fit a solution as well as a paper', () => {
  const said = code.replace(/^\s*\/\/.*$/gm, '').match(/'[^'\n]*'|`[^`\n]*`/g).join('\n');
  assert.doesNotMatch(said, /\b(the|this|which|next|previous) papers?\b/i);
  assert.match(code, /'aria-label': 'Which document'/);
  assert.match(method('load'), /this\.docs\.length > 1 && this\.label \? `\$\{this\.title\}, \$\{this\.label\}`/, 'after a switch the announcement says which one opened');
});

test('a switch goes back to the place each document was left at, in memory only', () => {
  assert.match(method('resetDoc'), /^\s*resetDoc\(\) \{\s*this\.keepPlace\(\);/, 'kept before the pages go');
  assert.match(method('keepPlace'), /this\.places\.set\(this\.shown,/, 'under the document on screen, not the one just pressed');
  const load = method('load');
  assert.match(load, /const place = this\.places\.get\(at\)/);
  assert.ok(load.indexOf('this.fit(true)') < load.indexOf('this.toPlace(place)'), 'after the pages have their size');
  assert.match(load, /this\.mode === 'custom'\) this\.setZoom\(this\.zoom,/, 'a zoom the reader chose is applied to the next document, or its pages would have no size');
  assert.match(load, /const first = this\.pages\[this\.current - 1\];/, 'the fade ends when the page that is on screen is drawn');
  assert.doesNotMatch(method('toPlace'), /behavior|scrollIntoView/);
  assert.match(method('toPlace'), /this\.jumpUntil = /, 'the bars stay');
});

test('a document chosen while another is still opening wins: the one before never builds its pages, never shows an error', () => {
  const load = method('load');
  assert.match(load, /if \(stale\(\)\) return;[^\n]*\n\s*this\.pages = all\.map/);
  assert.match(load, /catch \(err\) \{ if \(!stale\(\)\) this\.fail\(err\); return; \}/);
  assert.match(method('switchTo'), /this\.loadAc\?\.abort\(\);[\s\S]*this\.docIndex = i;/, 'stale from the press on, before the reader points at the next file');
  assert.match(load, /if \(stale\(\)\) \{ task\.destroy\(\)/, 'the document that is not wanted any more is freed');
  assert.doesNotMatch(code, /\bdoc\.destroy\(/, 'pdf.js documents have no destroy(): it threw');
  assert.match(load, /this\.doc = doc; this\.shown = at;/);
  assert.match(method('fileName'), /this\.docs\[this\.shown\]\.label/, 'the name goes with the bytes that are here, never with the button just pressed');
  assert.match(method('download'), /const name = this\.fileName\(\);\s*let bytes/, 'decided before anything is waited for');
});

test('the patch: only /view/<the pdf\'s own name>.mbv on this origin; fetched with the pdf, 8 s at most; applied in memory', () => {
  const safe = code.slice(code.indexOf('function safePatch'), code.indexOf('function safePatch') + 520);
  assert.match(safe, /u\.origin !== location\.origin/, 'same origin only (not even a trusted host)');
  assert.match(safe, /u\.pathname === patchUrl\(stem\)/, 'the path must be /view/<stem>.mbv for the stem of the pdf');
  assert.match(code, /PATCH_TIMEOUT_MS = 8000/);
  assert.match(code, /import \{ applyPatch, stemOf, patchUrl \} from '\.\/pdf-view\.js'/);
  const load = method('load');
  assert.match(load, /fetchBytes\(this\.href, lac\.signal, onProgress\), fetchPatch\(this\.patchHref, lac\.signal\)/, 'the whole pdf (with progress) and the patch, together');
  assert.match(load, /applyPatch\(base, patch, this\.stem\)/);
  assert.match(load, /if \(data\) published = base;/, 'the published bytes are kept apart from what pdf.js is given');
  assert.match(load, /source = \{ data: data \|\| base \}/, 'no usable patch: the published bytes are what is shown');
  assert.match(load, /pdf\.js could not open the patched file; showing it as published/, 'pdf.js refusing the patched bytes falls back');
  assert.match(load, /this\.publishedBytes = published/);
  assert.equal((code.match(/\bfetch\(/g) || []).length, 1, 'one network read in the file (fetchBytes), used for the pdf and for the patch');
  assert.equal((code.match(/console\.warn\('\[papers-reader\] (no usable view patch|pdf\.js could not open)/g) || []).length, 2, 'a console warning, no card, for both fall-backs');
  assert.ok(!/setState\('error'[^)]*patch/i.test(load), 'a patch problem never reaches the error card');
});

test('Download and Print use the PUBLISHED bytes, never the copy the reader shows', () => {
  const dl = method('download');
  assert.match(dl, /this\.publishedBytes \|\| await this\.doc\.getData\(\)/, 'kept bytes, or (no patch) the open document\'s own copy of the file');
  assert.doesNotMatch(dl, /this\.href|\bfetch\(|applyPatch/, 'nothing is fetched or patched for a download');
  assert.match(dl, /new Blob\(\[bytes\], \{ type: 'application\/pdf' \}\)/);
  assert.match(dl, /const name = this\.fileName\(\);/);
  assert.match(dl, /download: name\b/);
  assert.match(method('fileName'), /docFileName\(this\.subtitle, this\.title,/);
  assert.match(code, /k === 's'\) \{[^}]*this\.download\(\)/, 'Ctrl/Cmd+S');
  assert.match(code, /case 'download': return this\.download\(\)/);
  const pr = method('startPrint');
  assert.match(pr, /if \(this\.publishedBytes\) \{/, 'a second document only when a patch was applied');
  assert.match(pr, /this\.lib\.getDocument\(\{ data: this\.publishedBytes\.slice\(\), \.\.\.this\.docOptions\(this\.lib, this\.password\) \}\)/, 'made from a COPY of the published bytes (pdf.js takes ownership of what it gets)');
  assert.match(pr, /let source = this\.doc;/, 'no patch: the open document already is the published file, no second copy');
  assert.match(pr, /job\.task\?\.destroy\(\)/, 'destroyed when the pages are drawn (and again in the finally)');
  assert.match(pr, /renderForPrint\(await source\.getPage\(nums\[i\]\)\)/, 'the sheet is drawn from that document, not from this.pages');
  assert.doesNotMatch(method('renderForPrint'), /this\.pages/);
  assert.match(code, /toDataURL\('image\/jpeg'/, 'pictures of the sheet stay data: addresses');
  assert.match(code, /\(this\.phone \? 110 : 150\) \/ 72/, '150 dpi, 110 on phones');
  assert.match(method('close'), /this\.printing\.task\?\.destroy\(\)/, 'closing the reader destroys a print document that is still being made');
});

test('nothing in the page points at a PDF: no <a href> to one, no blob in the DOM but the download\'s own link, no frame, no new window', () => {
  assert.doesNotMatch(JS, /<a\s[^>]*href/i, 'no anchor markup');
  assert.doesNotMatch(code, /h\('a', \{ href: (?!url,)/, 'the only created anchor carries the download\'s temporary address');
  assert.equal((code.match(/h\('a',/g) || []).length, 1, 'one anchor in the whole file: the download link, removed at once');
  assert.match(method('download'), /this\.root\.append\(a\); a\.click\(\); a\.remove\(\);/);
  assert.equal((code.match(/createObjectURL/g) || []).length, 1);
  assert.doesNotMatch(code, /createElement\('(iframe|embed|object)'\)|h\('(iframe|embed|object)'|window\.open\(|location\.(assign|href\s*=)|\.src = .*href/, 'no frame, no new window, no navigation to the file');
  assert.doesNotMatch(code, /\.href\b[^;]*\bsetAttribute\('href'|data-href|rel: 'noopener'/);
});

test('nothing else changed: one stored setting, one history entry, no inline style attribute, no eval, motion rules kept', () => {
  assert.match(JS, /PREF_KEY = 'mayobebros-reader'/);
  assert.equal((code.match(/localStorage\.setItem/g) || []).length, 1);
  assert.equal((code.match(/history\.pushState/g) || []).length, 1);
  assert.ok(!/sessionStorage|document\.cookie|indexedDB|beforeunload|replaceState/.test(code));
  assert.ok(!/setAttribute\(\s*['"]style|[{,]\s*style\s*:/.test(code), 'no style attribute is written');
  assert.ok(!/\beval\(|new Function\(|innerHTML\s*=\s*[^'`]/.test(code.replace(/t\.innerHTML = `<svg[^`]*`/, '')), 'no eval, no innerHTML from data');
  assert.match(CSS, /prefers-reduced-motion: reduce/);
  assert.match(CSS, /\.ppr__btn \{[^}]*width: 44px; height: 44px/, 'the buttons are 44 px');
  for (const m of CSS.matchAll(/@keyframes\s+([\w-]+)/g)) assert.match(m[1], /^ppr-/);
  assert.ok(!/(^|[^-\w])pdfr/.test(JS + CSS), 'no leftover prefix from the other project');
});

test('the old call shape { kind, url } still opens (its kind becomes the label); a doc needs a .pdf address', () => {
  const open = code.slice(code.indexOf('export function openReader'), code.indexOf('/* ---------------- the reader'));
  assert.match(open, /const kind = String\(d\.kind \|\| ''\)/);
  assert.match(open, /String\(d\.label \|\| \(kind && kind\[0\]\.toUpperCase\(\) \+ kind\.slice\(1\)\) \|\| ''\)/);
  assert.match(open, /patchHref: safePatch\(d\.patchUrl, stem\)/);
  assert.match(open, /only \.pdf URLs on this site/);
});
