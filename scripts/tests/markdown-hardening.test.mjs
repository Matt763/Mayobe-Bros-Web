// Hardening of the shared Markdown code (scripts/lib/markdown.mjs, scripts/lib/validate.mjs, scripts/lib/lint.mjs):
// 1. hostile text must never take long (the editor runs this code on every settled keystroke, the Quality report over every post, the deploy build over all);
// 2. raw HTML in a post can never carry a script address, an event handler, a style or a form control.
import test from 'node:test';
import assert from 'node:assert/strict';
import { markdown, plainText, addHeadingIds } from '../lib/markdown.mjs';
import { lintable } from '../lib/validate.mjs';
import { lintPost } from '../lib/lint.mjs';

/* ------------------------------------------------------------------ timing */
const N = 50000;
const rep = (s) => s.repeat(Math.ceil(N / s.length)).slice(0, N);
const growingBackticks = () => { let s = ''; for (let k = 1; s.length < N; k++) s += '`'.repeat(k) + 'a '; return s.slice(0, N); };
const nestedList = () => { let s = ''; for (let i = 0; s.length < N; i++) s += `${' '.repeat(i * 2)}- x\n`; return s.slice(0, N); };
const HOSTILE = {
  'backtick runs of growing length': growingBackticks(),
  'one long backtick run after text': `a${'`'.repeat(N)}`,
  'alternating backtick and letter': rep('`a'),
  'unterminated code spans': rep('``a`'),
  'mixed backtick runs': rep('`` ` ``` '),
  'nested emphasis': rep('*_*_'),
  'stars and spaces': rep('*a '),
  'underscores and spaces': rep('_a '),
  'triple stars': rep('***a '),
  'open links': rep('[a]('),
  'open images': rep('![a](b '),
  'image starts only': rep('!['),
  '50,000 [': '['.repeat(N),
  'nested brackets': rep('[a[b'),
  '50,000 *': '*'.repeat(N),
  '50,000 _': '_'.repeat(N),
  '50,000 <': '<'.repeat(N),
  'open raw tags': rep('<a '),
  'open raw tags with a quote': rep('<a title="'),
  'raw tags that never end': rep('<h2'),
  '50,000 &': '&'.repeat(N),
  'bare web addresses': rep(' https://a.b('),
  'long table row': `a|b\n-|-\n${rep('|a')}`,
  'many table rows': `|a|b|\n|-|-|\n${rep('|x|y|\n')}`,
  'table separator then spaces': `a|b\n-${' '.repeat(N)}x`,
  'heading then spaces': `# a${' '.repeat(N)}x`,
  'deep list nesting': nestedList(),
  'list inside list on one line': `${rep('- ')}x`,
  'deep blockquote nesting': `${'>'.repeat(N)} x`,
  'many quote lines': rep('> > > x\n'),
  'many fences': rep('```\n'),
  'many carousels': rep(':::carousel[x]\n#### a\n'),
  'many video lines': rep('::video[a](b)\n'),
  'spaces before a line end': `a${' '.repeat(N)}b`,
  'strike': rep('~~a '),
  'open html blocks': rep('<h2>x\n\n'),
};

// Milliseconds of CPU one call takes. A slow first run is repeated four times and the best one counts: the whole suite runs in parallel on a busy machine, and
// the cost being guarded is a growth in the text length (seconds to minutes), which every repeat shows.
const once = (fn) => {
  const t = process.cpuUsage(); // CPU time of this process, so a busy machine that delays the test does not count
  fn();
  const d = process.cpuUsage(t);
  return (d.user + d.system) / 1000;
};
const ms = (fn) => {
  const first = once(fn);
  return first < 150 ? first : Math.min(first, once(fn), once(fn), once(fn), once(fn));
};

test('hostile 50 KB bodies each finish in under 150 ms (Markdown, then the editor pipeline)', () => {
  assert.ok(Object.keys(HOSTILE).length >= 25);
  for (const [name, body] of Object.entries(HOSTILE)) {
    assert.equal(body.length <= N + 40, true, name);
    let took = ms(() => markdown(body));
    assert.ok(took < 150, `markdown() on "${name}" took ${Math.round(took)} ms`);
    took = ms(() => lintPost(lintable({}, body), body));
    assert.ok(took < 150, `lintable + lintPost on "${name}" took ${Math.round(took)} ms`);
  }
});

test('plainText and addHeadingIds are linear on html that never closes a tag', () => {
  for (const body of ['<'.repeat(N), rep('<script '), rep('<h2 '), rep('<h2>x '), rep('<H2>x</H2 '), rep('<style ')]) {
    let took = ms(() => plainText(body));
    assert.ok(took < 150, `plainText took ${Math.round(took)} ms on ${body.slice(0, 12)}`);
    took = ms(() => addHeadingIds(body));
    assert.ok(took < 150, `addHeadingIds took ${Math.round(took)} ms on ${body.slice(0, 12)}`);
  }
});

test('lint regexes are linear on raw html that never closes a tag', () => {
  for (const html of [rep('<a '), rep('<img '), rep('<h2 '), rep('<p>x '), rep('<button class="video-load" ')]) {
    const took = ms(() => lintPost({ title: 't', excerpt: '', tags: [], html, toc: [], text: 'word '.repeat(50), words: 50 }, ''));
    assert.ok(took < 150, `lintPost took ${Math.round(took)} ms on ${html.slice(0, 12)}`);
  }
});

test('nesting deeper than any real post is shown as text instead of overflowing the stack', () => {
  assert.doesNotThrow(() => markdown(`${'>'.repeat(N)} x`));
  assert.doesNotThrow(() => markdown(`${'- '.repeat(5000)}x`));
  assert.match(markdown('> > > a'), /<blockquote>\n<blockquote>\n<blockquote>\n<p>a<\/p>/);
  assert.match(markdown('- a\n  - b\n    - c'), /<li>a\n<ul>\n<li>b\n<ul>\n<li>c<\/li>/);
});

/* -------------------------------------------------------------- code spans */
// A plain, slow reference of the rule: a run of N backticks opens a code span that ends at the next run of exactly N backticks; no such run: literal.
function referenceCode(s) {
  const runs = [];
  for (let i = 0; i < s.length;) {
    if (s[i] !== '`') { i++; continue; }
    let j = i;
    while (s[j] === '`') j++;
    runs.push([i, j - i]);
    i = j;
  }
  let out = '';
  let pos = 0;
  for (let r = 0; r < runs.length; r++) {
    const [st, len] = runs[r];
    const c = runs.findIndex((x, k) => k > r && x[1] === len);
    if (c < 0) continue;
    out += `${s.slice(pos, st)}<code>${s.slice(st + len, runs[c][0]).trim()}</code>`;
    pos = runs[c][0] + len;
    r = c;
  }
  return out + s.slice(pos);
}

test('code spans: the run length decides where a span ends', () => {
  assert.equal(markdown('use `a` and ``b ` c`` here'), '<p>use <code>a</code> and <code>b ` c</code> here</p>');
  assert.equal(markdown('x ```a``b``` y'), '<p>x <code>a``b</code> y</p>');
  assert.equal(markdown('a ` b'), '<p>a ` b</p>');
  assert.equal(markdown('`` a'), '<p>`` a</p>');
  assert.equal(markdown('`a<b>&c`'), '<p><code>a&lt;b&gt;&amp;c</code></p>');
  assert.equal(markdown('`*not em*` and *em*'), '<p><code>*not em*</code> and <em>em</em></p>');
  assert.equal(markdown('`[a](javascript:x)`'), '<p><code>[a](javascript:x)</code></p>');
});

test('code spans: the scanner agrees with the slow reference on 4,000 random texts', () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const alphabet = ['`', '`', '`', 'a', 'b', ' '];
  for (let k = 0; k < 4000; k++) {
    let s = 'q';
    for (let i = rnd(14); i >= 0; i--) s += alphabet[rnd(alphabet.length)];
    s += 'z';
    const html = markdown(s);
    const want = referenceCode(s).replace(/&/g, '&amp;').replace(/<(?!\/?code>)/g, '&lt;');
    assert.equal(html, `<p>${want}</p>`, JSON.stringify(s));
  }
});

/* ------------------------------------------- line patterns rewritten as code */
// The old patterns, kept here only as the reference the new code is compared with (they were quadratic or worse on long lines).
const OLD_HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const OLD_SLIDE = /^\s{0,3}####\s+(.+?)\s*#*\s*$/;
const OLD_SEP = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const fuzz = (alphabet, count, max, fn) => {
  let seed = 11;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let k = 0; k < count; k++) {
    let s = '';
    for (let i = rnd(max); i >= 0; i--) s += alphabet[rnd(alphabet.length)];
    fn(s);
  }
};

test('headings and carousel slide titles are read as before', () => {
  fuzz(['#', '#', ' ', ' ', 'a', 'b c', '\u2028'], 6000, 12, (line) => {
    const m = OLD_HEADING.exec(line);
    const want = m ? `<h${m[1].length}>${m[2]}</h${m[1].length}>` : null;
    const got = markdown(line);
    if (m && !/\u2028/.test(line)) assert.ok(got === want || got.startsWith(want), JSON.stringify([line, got, want]));
    if (!m) assert.doesNotMatch(got, /^<h[1-6]>/, JSON.stringify([line, got]));
  });
  assert.equal(markdown('## Hi there ##'), '<h2>Hi there</h2>');
  assert.equal(markdown('### C# basics #'), '<h3>C# basics</h3>');
  assert.equal(markdown('#######  seven'), '<p>#######  seven</p>');
  const carousel = (title) => markdown(`:::carousel[x]\n#### ${title}\n| a |\n|---|\n| 1 |\n:::`);
  fuzz(['#', ' ', 'a'], 3000, 8, (t) => {
    const line = `#### ${t}`;
    const m = OLD_SLIDE.exec(line);
    const html = carousel(t);
    assert.equal(/data-title="/.test(html) && /class="tbl-slide"/.test(html), !!m, JSON.stringify(line));
    if (m) assert.ok(html.includes(`data-title="${m[1]}"`), JSON.stringify([line, m[1]]));
  });
});

test('table separator lines are read as before', () => {
  fuzz(['|', '-', ':', ' ', ' ', 'x'], 8000, 10, (sep) => {
    const html = markdown(`a|b\n${sep}\n1|2`);
    assert.equal(html.startsWith('<div class="table-wrapper"'), OLD_SEP.test(sep) && sep.trim() !== '' , JSON.stringify(sep));
  });
});

/* ----------------------------------------------------------- raw HTML rules */
const BLOCKED = new Set(['script', 'iframe', 'object', 'embed', 'base', 'meta', 'link', 'form', 'svg', 'math', 'style', 'button', 'input', 'textarea', 'select', 'option', 'optgroup', 'video', 'audio', 'source', 'track', 'portal', 'frame', 'frameset', 'applet', 'dialog']);
const URL_ATTRS = new Set(['href', 'src', 'action', 'formaction', 'xlink:href', 'poster', 'data', 'background', 'cite', 'longdesc', 'ping', 'manifest', 'codebase', 'lowsrc', 'dynsrc']);
const decode = (v) => {
  let s = v;
  for (let i = 0; i < 3; i++) {
    s = s.replace(/&#x([0-9a-f]+);?/gi, (_m, h) => String.fromCodePoint(parseInt(h, 16)))
      .replace(/&#(\d+);?/g, (_m, d) => String.fromCodePoint(Number(d)))
      .replace(/&colon;?/gi, ':').replace(/&tab;?/gi, '\t').replace(/&newline;?/gi, '\n');
  }
  return s.replace(/[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u2028\u2029\ufeff]/g, '');
};
// Looks at every tag of the output the way a browser would (this reader is independent of the code under test) and fails on anything dangerous.
function assertSafe(out, label = out) {
  for (const m of out.matchAll(/<([A-Za-z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/g)) {
    const name = m[1].toLowerCase();
    assert.ok(!BLOCKED.has(name), `${label}: blocked tag <${name}> in ${out}`);
    for (const a of m[2].matchAll(/[\s/]+([^\s=/>]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]*))?/g)) {
      const an = a[1].toLowerCase();
      const av = (a[2] || '').replace(/^["']|["']$/g, '');
      assert.ok(!/^on/.test(an), `${label}: handler ${an} in ${out}`);
      assert.ok(an !== 'style' && an !== 'srcdoc', `${label}: ${an} in ${out}`);
      if (URL_ATTRS.has(an)) assert.ok(!/^(?:javascript|vbscript|data):/i.test(decode(av)), `${label}: ${an}=${av} in ${out}`);
      if (an === 'srcset') for (const c of av.split(',')) assert.ok(!/^(?:javascript|vbscript|data):/i.test(decode(c.trim().split(/\s+/)[0] || '')), `${label}: srcset in ${out}`);
    }
  }
}

const PAYLOADS = [
  '<a href="javascript:alert(1)">k</a>',
  "<a href='javascript:alert(1)'>k</a>",
  '<a href=javascript:alert(1)>k</a>',
  '<a href=" JaVa\tScRiPt:alert(1)">k</a>',
  '<a href="java\nscript:alert(1)">k</a>',
  '<a href="java&#x73;cript:alert(1)">k</a>',
  '<a href="java&#115;cript:alert(1)">k</a>',
  '<a href="java&Tab;script:alert(1)">k</a>',
  '<a href="java&NewLine;script:alert(1)">k</a>',
  '<a href="javascript&colon;alert(1)">k</a>',
  '<a href="javascript&#58;alert(1)">k</a>',
  '<a href="javascript&#x3a alert(1)">k</a>',
  '<a href=&#x6A;avascript:alert(1)>k</a>',
  '<a href="&#0000106avascript:alert(1)">k</a>',
  '<a href="\u0001javascript:alert(1)">k</a>',
  '<a href="java\u0000script:alert(1)">k</a>',
  '<a href="/ok" href="javascript:alert(1)">k</a>',
  '<a href="javascript:alert(1)" href="/ok">k</a>',
  '<a title="x>" href="javascript:alert(1)">k</a>',
  '<a href="javascript:alert(1)>k</a>',
  '<a/href="javascript:alert(1)">k</a>',
  '<a xlink:href="javascript:alert(1)">k</a>',
  '<a href="vbscript:msgbox(1)">k</a>',
  '<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">k</a>',
  '<a href="DATA:text/html,x">k</a>',
  '<img src="javascript:alert(1)">',
  '<img src="data:image/svg+xml,<svg onload=alert(1)>">',
  '<img src="/a.png" srcset="javascript:alert(1) 1x, /a.png 2x">',
  '<img srcset="/a.png 1x, data:image/png;base64,AAAA 2x">',
  '<img src=x poster="javascript:alert(1)">',
  '<div data="javascript:alert(1)">x</div>',
  '<div background="javascript:alert(1)">x</div>',
  '<button formaction="javascript:alert(1)">x</button>',
  '<input formaction="javascript:alert(1)" type=submit>',
  '<input autofocus onfocus=alert(1)>',
  '<textarea autofocus>x</textarea>',
  '<select><option>1</option></select>',
  '<video src="https://evil.example/v.mp4" poster="https://evil.example/p.png"></video>',
  '<audio src=x onerror=alert(1)></audio>',
  '<video><source src="javascript:alert(1)"><track src=x></video>',
  '<portal src="https://evil.example"></portal>',
  '<frameset><frame src="https://evil.example"></frameset>',
  '<applet code=x></applet>',
  '<dialog open>x</dialog>',
  '<div style="background:url(https://evil.example/b)">x</div>',
  '<b STYLE="x:expression(alert(1))">x</b>',
  '<div srcdoc="<script>alert(1)</script>">x</div>',
  '<img src=x onerror=alert(1)>',
  '<img/src=x/onerror=alert(1)>',
  '<img src=x onerror = \'alert(1)\'>',
  '<img src="x"onerror=alert(1)>',
  '<IMG SRC=x ONERROR=alert(1)>',
  '<a\tONCLICK=alert(1)>k</a>',
  '<a\nonclick="alert(1)">k</a>',
  '<a onclick=alert(1)//>k</a>',
  '<div onmouseover="alert(1)" class=a>x</div>',
  '<details open ontoggle=alert(1)>x</details>',
  '</a onclick=alert(1)>',
  '<!-- --><img src=x onerror=alert(1)>',
  '<svg onload=alert(1)>',
  '<math href="javascript:alert(1)">x</math>',
  '<iframe src="javascript:alert(1)"></iframe>',
  '<object data="javascript:alert(1)"></object>',
  '<form action="javascript:alert(1)"><button>x</button></form>',
  '<meta http-equiv=refresh content="0;url=javascript:alert(1)">',
];

test('raw HTML payloads are neutralised, inline and as a block', () => {
  for (const p of PAYLOADS) {
    assertSafe(markdown(`Text ${p} more`), `inline ${JSON.stringify(p)}`);
    assertSafe(markdown(p), `alone ${JSON.stringify(p)}`);
    assertSafe(markdown(`<div>\n${p}\n</div>`), `block ${JSON.stringify(p)}`);
    assertSafe(markdown(`<p>\n${p}\n</p>`), `block ${JSON.stringify(p)}`);
    assertSafe(markdown(`| a |\n|---|\n| ${p.replace(/\|/g, '')} |`), `table ${JSON.stringify(p)}`);
    assertSafe(markdown(`- item ${p}`), `list ${JSON.stringify(p)}`);
    assertSafe(markdown(`## head ${p}`), `heading ${JSON.stringify(p)}`);
    const cap = /<figcaption>([\s\S]*?)<\/figcaption>/.exec(markdown(`::video[Caption ${p}](assets/video/a.mp4)`));
    assertSafe(cap ? cap[1] : '', `video caption ${JSON.stringify(p)}`);
  }
});

test('script addresses in raw attributes become "#"; handlers, style and srcdoc go', () => {
  assert.equal(markdown('<a href="javascript:alert(1)">k</a>'), '<p><a href="#">k</a></p>');
  assert.equal(markdown('<a href=" JaVa\tScRiPt:alert(1)">k</a>'), '<p><a href="#">k</a></p>');
  assert.equal(markdown('<a href="java&#x73;cript:alert(1)">k</a>'), '<p><a href="#">k</a></p>');
  assert.equal(markdown('<a href=javascript:alert(1)>k</a>'), '<p><a href="#">k</a></p>');
  assert.equal(markdown('<a href="data:text/html,x" class="a">k</a>'), '<p><a href="#" class="a">k</a></p>');
  assert.equal(markdown('<img src=x onerror=alert(1)>'), '<img src="x">');
  assert.equal(markdown('<div style="color:red" class="n">x</div>'), '<div class="n">x</div>');
  assert.equal(markdown('<div class="n" srcdoc="hi">x</div>'), '<div class="n">x</div>');
  assert.match(markdown('<div class="n" srcdoc="<b>">x</div>'), /^&lt;div class="n" srcdoc="<b>">x<\/div>$/); // a "<" inside a tag: the tag is shown as text
  assert.equal(markdown('<img srcset="/a.png 1x, javascript:alert(1) 2x" src="/a.png">'), '<img src="/a.png">');
  assert.equal(markdown('<button type=button>x</button>'), '&lt;button type=button>x&lt;/button>');
  assert.match(markdown('a <input autofocus> b'), /&lt;input/);
  assert.match(markdown('<video src="https://evil.example/v.mp4"></video>'), /^&lt;video/);
  assert.match(markdown('x <!-- c --> y'), /&lt;!-- c --&gt; y/);
});

test('harmless raw HTML is left exactly as written', () => {
  const same = [
    '<p>Press <kbd>Ctrl</kbd> and <b>B</b>.</p>',
    'one<br>two<br/>three',
    '<a href="/about/" class="x">a</a>',
    '<a href="https://example.com/?a=1&amp;b=2" rel="noopener">a</a>',
    '<a href="mailto:a@example.com">m</a> <a href="tel:+255700000000">t</a> <a href="#top">top</a>',
    '<img src="/assets/posts/a.webp" alt="A picture" width="10" height="5" loading="lazy">',
    '<span lang="sw">karibu</span> <abbr title="Ordinary level">O-Level</abbr>',
    '<div class="note">\n<p>hi</p>\n</div>',
    '<table>\n<tr><td colspan=2>x</td></tr>\n</table>',
    '<details>\n<summary>More</summary>\n<p>text</p>\n</details>',
    '<figure>\n<img src="/a.png" alt="alt text here">\n<figcaption>c</figcaption>\n</figure>',
  ];
  for (const s of same) {
    const out = markdown(s);
    assert.ok(out === s || out === `<p>${s}</p>`, `changed: ${JSON.stringify(s)} -> ${JSON.stringify(out)}`);
  }
});

test('Markdown links and pictures still clean their addresses, and generated markup keeps its own tags', () => {
  assert.equal(markdown('[k](javascript:alert(1))'), '<p><a href="#">k</a></p>');
  assert.match(markdown('::video[Cap](assets/video/a.mp4){poster=assets/posts/a.webp}'), /<video controls[^>]*poster="\/assets\/posts\/a\.webp"[^>]*><source src="\/assets\/video\/a\.mp4"/);
  assert.match(markdown('::youtube[Cap](https://youtu.be/dQw4w9WgXcQ)'), /<button class="video-load" type="button"/);
  assert.match(markdown('a|b|c\n:-|-:|:-:\n1|2|3'), /<th style="text-align:left">a<\/th>/);
});

// The tags of a page as a browser reads them: quotes respected. Returns every attribute name.
function attrNames(html) {
  const names = [];
  for (let i = 0; (i = html.indexOf('<', i)) >= 0;) {
    if (!/[a-z]/i.test(html[i + 1] || '')) { i++; continue; }
    while (i < html.length && !/[ \t\n\f\r/>]/.test(html[i])) i++;
    while (i < html.length && html[i] !== '>') {
      if (/[ \t\n\f\r/]/.test(html[i])) { i++; continue; }
      const st = i++;
      while (i < html.length && !/[ \t\n\f\r/>=]/.test(html[i])) i++;
      names.push(html.slice(st, i).toLowerCase());
      while (/[ \t\n\f\r]/.test(html[i] || '')) i++;
      if (html[i] !== '=') continue;
      i++;
      while (/[ \t\n\f\r]/.test(html[i] || '')) i++;
      const q = html[i];
      if (q === '"' || q === "'") { const e = html.indexOf(q, i + 1); i = e < 0 ? html.length : e + 1; } else while (i < html.length && !/[ \t\n\f\r>]/.test(html[i])) i++;
    }
  }
  return names;
}

test('text inside a quoted value that looks like a handler never frees a real one', () => {
  const parts = [' onx=', ' ona=b', " onx='", '"', "'", ' onclick=alert(1) ', ' class="', " class='", 'x', ' title="', '/', '\u00a0', '\u000b', '\ufeff', '\u2028', ' foo', ' ="', '>', '`', '\u0000', '\u00000\u0000', '](/x "'];
  const list = [`<b title=" ona=b" class=" onclick=alert(1) ">t</b>`, `<img alt=" ona=b" title=" onerror=alert(1) " src="x">`, `![a ona=b](x " onerror=alert(1) ")`, `[a](/x " ona=b' onclick=alert(1) ")`,
    `<b title=" ona\u00a0onclick=alert(1) x">t</b>`, `<b\u00a0x onclick=alert(1)>t</b>`, `![a](/x "<b class=' onerror=alert(1) '>")`, `[a](/x "<b class=' onclick=alert(1) '>")`, `[a](/x "\`' onclick=1 \`")`, `![<b title=" onerror=alert(1) ">](/x)`];
  let n = 7;
  const next = () => (n = (n * 48271) % 2147483647);
  for (let k = 0; k < 2500; k++) { let t = '<b title="'; for (let j = 0; j < 6; j++) t += parts[next() % parts.length]; list.push(`${t}">t</b>`, `![${t}">](/x "${t}")`, `[t](/x "${t}") t`); }
  for (const p of list) for (const src of [p, `text ${p}`, `<div>\n${p}\n</div>`]) {
    const out = markdown(src);
    assert.deepEqual(attrNames(out).filter((x) => x.startsWith('on')), [], `${JSON.stringify(src)} => ${out}`);
  }
  assert.equal(markdown('<b title="switch on=1 now">t</b>'), '<p><b title="switch on=1 now">t</b></p>');
});

test('a list line led by an unusual space ends (it once ran for ever)', () => {
  for (const sp of ['\u00a0', '\u000b', '\ufeff', '\u2028', '\f']) assert.match(markdown(`${sp} 1. one\n${sp} 2. two`), /one[\s\S]*two/);
});

test('a code span or an <https://...> inside a raw tag cannot open its quotes', () => {
  for (const t of ['<a title="<https://x/href=javascript:alert(1)//>">k</a>', '<a title="<https://x/onclick=alert(1)//>" y>k</a>', "<a title='`' href=javascript:alert(1) x='`'>k</a>"]) for (const src of [t, `text ${t}`, `| a |\n|---|\n| ${t} |`]) {
    const out = markdown(src);
    assert.doesNotMatch(out, /<[^<>]*href=["']?\s*javascript:/i, `${src} => ${out}`);
    assert.deepEqual(attrNames(out).filter((x) => x.startsWith('on')), [], out);
  }
  assert.equal(markdown('<b title="a `b` c">k</b>'), '<p><b title="a `b` c">k</b></p>');
});

test('a script address hidden behind long numeric references becomes "#"', () => {
  for (const x of ['&#00000106;avascript', '&#x000006a;avascript', '&#0000000000106avascript', '&#X00000006A;avascript', 'java&#00000009;script', 'javascript&#00000058;x', 'java&Tab;script', 'java&NewLine;script']) {
    const u = `${x}${x.includes('58') ? '' : ':alert(1)'}`;
    for (const src of [`[t](${u})`, `![t](${u})`, `<a href="${u}">t</a>`, `<a href=${u}>t</a>`]) assert.match(markdown(src), /(?:href|src)="#"/, `${src} => ${markdown(src)}`);
  }
  assert.equal(markdown('[t](/a?b=1&c=2)'), '<p><a href="/a?b=1&amp;c=2">t</a></p>');
});
