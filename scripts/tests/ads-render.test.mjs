// What a page prints for the ads manager: the plan of one page (adsPlan) and where the in-text ads go (inTextOffsets, placeInText).
//   node --no-warnings --test scripts/tests/ads-render.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { AMOUNTS, adsDefaults, inTextCount, PLACEMENTS, PAGE_KINDS } from '../lib/ads-config.mjs';
import { AD_LABEL, adsPlan, adNetworks, adsAnywhere, undisclosed, unitSpec, autoSpec, videoSpec, hasOwnVideo, videoAdsOn, topBlocks, inTextOffsets, placeInText, verifyMeta } from '../lib/ads-render.mjs';

import { KEY, HOST, AB, AN, CB, OTHER, OTHER_PAGE, POP, BAR, TAG, fullSetting } from './fixtures/ads-setting.mjs';

/* ------------------------------------------------------------------ the plan of one page */
test('off: no setting, the defaults, master off, a page switch off, an invalid setting, or a page kind without ads print nothing', () => {
  const masterOff = fullSetting(); masterOff.on = false;
  const postOff = fullSetting(); postOff.pages.post = false;
  const invalid = fullSetting(); invalid.units.postTop.phone = { ...AB(320, 50), host: '127.0.0.1' };
  const extra = fullSetting(); extra.html = '<script>';
  for (const [name, s] of [['undefined', undefined], ['null', null], ['text', 'on'], ['defaults', adsDefaults()], ['master off', masterOff], ['page off', postOff], ['invalid', invalid], ['unknown key', extra]]) {
    const plan = adsPlan(s, 'post');
    assert.equal(plan.on, false, name);
    for (const p of Object.keys(PLACEMENTS)) assert.equal(plan.slot(p), '', `${name}: ${p}`);
    assert.equal(plan.inText('<p>a</p>'), '<p>a</p>', name);
    assert.equal(plan.active, false, name);
    assert.deepEqual([plan.used, plan.auto, plan.scriptHosts(), plan.autoAttrs()], [[], [], [], ''], name);
  }
  for (const kind of ['search', 'notfound', 'results-app', 'author', 'status', '', undefined, 'category']) {
    const plan = adsPlan(fullSetting(), kind);
    assert.equal(plan.on, false, String(kind));
    assert.equal(plan.slot('postTop') + plan.slot('listTop') + plan.slot('pageEnd'), '');
    assert.equal(plan.active, false);
  }
});

test('a slot: empty, hidden, labelled, carrying the phone and the desktop unit as plain attribute values', () => {
  const plan = adsPlan(fullSetting(), 'post');
  assert.equal(plan.slot('postTop'), `<div class="ad-slot ad-slot--postTop" data-ads-slot="postTop" data-phone="adsterra:banner:${HOST}:${KEY}/invoke.js:${KEY}:320x50" data-desktop="adsterra:banner:${HOST}:${KEY}/invoke.js:${KEY}:728x90" data-no-listen hidden><span class="ad-slot__label">Advertisements</span><div class="ad-slot__box"></div></div>`);
  assert.equal(AD_LABEL, 'Advertisements', 'the only wording both networks allow next to an ad');
  const side = plan.slot('sideTop');
  assert.match(side, /class="ad-slot ad-slot--sideTop ad-slot--side"/);
  assert.doesNotMatch(side, /data-phone/, 'the phone list of the sidebar is empty in this setting');
  assert.equal(plan.slot('sideMiddle'), '', 'a spot that is not on');
  assert.match(side, /data-desktop="adsterra:banner:[^"]+:160x600"/);
  const last = plan.slot('postEnd');
  assert.match(last, /data-phone="adsterra:native:native\.example\.com:[a-f0-9]{32}\/invoke\.js:[a-f0-9]{32}"/);
  for (const s of [plan.slot('postTop'), side, last]) {
    assert.doesNotMatch(s, /<script|<iframe|src=|href=|style=|\son[a-z]+=/i, 'a slot holds no script, frame, address or handler');
    assert.match(s, / hidden>/);
  }
  assert.deepEqual(plan.used, ['postTop', 'sideTop', 'postEnd', 'postTop'], 'every printed slot is counted');
  assert.equal(plan.active, true);
  assert.equal(plan.slot('postEnd'), '', 'a native banner stands on a page once');
});

test('a placement belongs to one page kind: another kind\'s placement prints nothing', () => {
  const s = fullSetting();
  s.side.desktop = ['top', 'middle', 'low', 'end'];
  for (const n of ['sideMiddle', 'sideLow']) s.units[n] = { phone: null, desktop: AB(300, 250) };
  const kindOf = (name) => PLACEMENTS[name].page;
  for (const kind of PAGE_KINDS) {
    const plan = adsPlan(s, kind);
    for (const name of Object.keys(PLACEMENTS)) assert.equal(plan.slot(name) !== '', kindOf(name) === kind, `${kind}: ${name}`);
  }
});

test('the per-page switches: each one turns exactly its own page kind on', () => {
  for (const on of PAGE_KINDS) {
    const s = fullSetting();
    for (const k of PAGE_KINDS) s.pages[k] = k === on;
    for (const kind of PAGE_KINDS) {
      const plan = adsPlan(s, kind);
      assert.equal(plan.on, kind === on, `${on} on, page ${kind}`);
      const mine = Object.keys(PLACEMENTS).filter((n) => PLACEMENTS[n].page === kind);
      assert.equal(mine.some((n) => plan.slot(n) !== ''), kind === on);
    }
  }
});

test('a placement with no unit prints nothing; a unit for one screen only prints only that attribute', () => {
  const s = fullSetting();
  s.units.postTop = { phone: null, desktop: null };
  s.units.postEnd = { phone: AB(300, 250), desktop: null };
  delete s.units.sideTop;
  const plan = adsPlan(s, 'post');
  assert.equal(plan.slot('postTop'), '');
  assert.equal(plan.slot('sideTop'), '');
  const end = plan.slot('postEnd');
  assert.match(end, /data-phone=/);
  assert.doesNotMatch(end, /data-desktop=/);
  assert.deepEqual(plan.used, ['postEnd']);
});

test('automatic formats: only with the master, the page and their own switch; never on legal or past papers pages', () => {
  const s = fullSetting();
  const post = adsPlan(s, 'post');
  assert.deepEqual(post.auto.map((a) => a.name), ['socialBar', 'popunder', 'autotag']);
  assert.equal(post.autoAttrs(), ` data-auto-socialbar="adsterra:socialbar:bar.example.com:ab/cd/ef/${KEY}.js" data-auto-popunder="adsterra:popunder:pop.example.com:ab/cd/ef/${KEY}.js" data-auto-autotag="adcash:autotag:abc1defg23"`);
  assert.equal(post.active, true, 'a page with an automatic format is an ad page even before a slot is printed');
  assert.equal(post.loadsUnknownScripts, true);
  for (const kind of ['home', 'listing', 'page']) assert.equal(adsPlan(s, kind).auto.length, 3, kind);
  assert.deepEqual(adsPlan(s, 'papers').auto, []);
  const legal = adsPlan(s, 'legal');
  assert.deepEqual(legal.auto, []);
  assert.equal(legal.autoAttrs(), '');
  assert.equal(legal.loadsUnknownScripts, false);
  assert.equal(legal.active, false, 'until its slot is printed');
  assert.notEqual(legal.slot('legalEnd'), '');
  assert.equal(legal.active, true);
  for (const kind of ['search', 'notfound']) assert.deepEqual(adsPlan(s, kind).auto, []);
  s.auto.popunder.on = false;
  s.auto.socialBar = { on: false, tag: BAR };
  assert.deepEqual(adsPlan(s, 'post').auto.map((a) => a.name), ['autotag']);
  s.pages.home = false;
  assert.deepEqual(adsPlan(s, 'home').auto, []);
  s.auto.autotag.on = false;
  const none = adsPlan(s, 'post');
  assert.equal(none.active, false);
  assert.equal(none.loadsUnknownScripts, false);
});

test('script hosts: only those of the units the page printed and of its automatic formats', () => {
  const s = fullSetting();
  s.units.postTop.desktop = AB(728, 90, 'other.example.org');
  const plan = adsPlan(s, 'post');
  assert.deepEqual(plan.scriptHosts(), ['bar.example.com', 'acscdn.com', 'pop.example.com'].sort(), 'no slot yet: the automatic formats only');
  plan.slot('postTop');
  assert.deepEqual(plan.scriptHosts(), ['acscdn.com', 'bar.example.com', 'other.example.org', 'pop.example.com', HOST].sort());
  for (const k of Object.keys(s.auto)) s.auto[k] = { on: false, tag: null };
  const text = adsPlan(s, 'post');
  text.inText(`<p>${'word '.repeat(90)}</p><p>${'word '.repeat(90)}</p><p>${'word '.repeat(90)}</p>`);
  assert.deepEqual(text.scriptHosts(), ['acscdn.com', HOST].sort(), 'the phone unit is Adsterra, the desktop unit Adcash');
  const short = adsPlan(s, 'post');
  short.inText('<p>too short</p>');
  assert.equal(short.active, false, 'an article too short for an in-text ad does not become an ad page because of it');
});

test('the short forms hold only safe characters', () => {
  assert.equal(unitSpec(null), '');
  assert.equal(unitSpec(CB(320, 50)), 'adcash:banner:1234567:320x50');
  assert.equal(autoSpec({ network: 'adcash', format: 'inpagepush', zone: '7654321', maxAds: 3 }), 'adcash:inpagepush:7654321:3');
  assert.equal(autoSpec({ network: 'adcash', format: 'pop', zone: '7654321' }), 'adcash:pop:7654321');
  for (const v of [unitSpec(AB()), unitSpec(AN), unitSpec(CB()), autoSpec(POP), autoSpec(BAR), autoSpec(TAG), unitSpec(OTHER()), autoSpec(OTHER_PAGE)]) assert.match(v, /^[A-Za-z0-9._:/-]+$/);
});

test('which networks the site loads, and whether a policy page names them', () => {
  assert.deepEqual(adNetworks(adsDefaults()), []);
  assert.equal(adsAnywhere(adsDefaults()), false);
  assert.deepEqual(adNetworks(fullSetting()), ['Adsterra', 'Adcash']);
  const s = fullSetting(); s.on = false;
  assert.deepEqual(adNetworks(s), []);
  const onlyLegal = adsDefaults();
  onlyLegal.on = true; onlyLegal.pages.legal = true; onlyLegal.layout = 'manual';
  onlyLegal.auto.autotag = { on: true, tag: TAG };
  assert.deepEqual(adNetworks(onlyLegal), [], 'an automatic format never runs on a legal page, so nothing loads');
  onlyLegal.units.legalEnd.phone = AB();
  assert.deepEqual(adNetworks(onlyLegal), ['Adsterra']);
  const unitsButPagesOff = fullSetting();
  for (const k of PAGE_KINDS) unitsButPagesOff.pages[k] = false;
  assert.equal(adsAnywhere(unitsButPagesOff), false);
  assert.deepEqual(adNetworks({ on: true }), [], 'an invalid setting loads nothing');
  assert.deepEqual(undisclosed(fullSetting(), '<p>We show ads from Adsterra.</p>'), ['Adcash']);
  assert.deepEqual(undisclosed(fullSetting(), '<p>ADSTERRA and adcash</p>'), []);
  assert.deepEqual(undisclosed(fullSetting(), ''), ['Adsterra', 'Adcash']);
  assert.deepEqual(undisclosed(adsDefaults(), ''), []);
});

/* ------------------------------------------------------------------ in-text placement */
const P = (n, end = '.') => `<p>${Array.from({ length: n }, (_, i) => `word${i}`).join(' ')}${end}</p>`;
const AD = '<div class="ad-slot" hidden></div>';
// these rules are the same for every amount; "more" asks for the most places, so it tries them hardest
const count = (html, amount = 'more') => inTextOffsets(html, amount).length;
const put = (html, slot = AD, amount = 'more') => placeInText(html, () => slot, amount);
// what stands right before and right after each inserted ad
const around = (html) => {
  const out = put(html);
  const tags = [...out.matchAll(/<(\/?)([a-z0-9]+)[^>]*>/g)].map((m) => ({ close: m[1] === '/', tag: m[2], cls: /class="ad-slot"/.test(m[0]) }));
  const pairs = [];
  tags.forEach((t, i) => { if (t.cls) pairs.push([tags[i - 1].tag, tags[i + 2] ? tags[i + 2].tag : null]); });
  return pairs;
};

test('how many: by the length of the article', () => {
  for (const [w, n] of [[0, 0], [1, 0], [199, 0], [200, 1], [399, 1], [400, 2], [599, 2], [600, 3], [799, 3], [800, 4], [999, 4], [1000, 5], [1499, 5], [1500, 6], [2000, 7], [2499, 7], [2500, 8], [9000, 8], [100000, 8]]) assert.equal(inTextCount(w, 'more'), n, `${w} words`);
  for (const bad of [NaN, undefined, null, -5, 'many']) assert.equal(inTextCount(bad, 'more'), 0);
});

test('short articles get none; the count follows the words when the paragraphs allow it', () => {
  assert.equal(count(''), 0);
  assert.equal(count(P(50).repeat(3)), 0, '150 words');
  assert.equal(count(P(40).repeat(6)), 1, '240 words');
  assert.equal(count(P(50).repeat(9)), 2, '450 words');
  assert.equal(count(P(50).repeat(13)), 3, '650 words');
  assert.equal(count(P(50).repeat(17)), 4, '850 words');
  assert.equal(count(P(50).repeat(24)), 5, '1,200 words');
  assert.equal(count(P(60).repeat(60)), 8, '3,600 words: never more than eight');
  assert.equal(count(P(120).repeat(200)), 8);
});

test('the first one stands after the 2nd paragraph; the stored text is not changed, only added to', () => {
  const html = `${P(60)}\n${P(60)}\n${P(60)}\n${P(60)}\n${P(60)}`;
  const out = put(html);
  assert.equal(out.replaceAll(`\n${AD}`, ''), html);
  assert.equal(out.indexOf(AD), (P(60) + '\n' + P(60)).length + 1);
  assert.equal(out.split(AD).length - 1, 1);
  assert.equal(put(html, ''), html, 'no slot, nothing inserted');
  assert.equal(put(P(30)), P(30));
});

test('ads are at least two paragraphs and a sensible number of words apart, and spread over the article', () => {
  for (const [words, paras] of [[30, 40], [60, 20], [15, 100], [200, 12], [90, 30], [45, 70]]) {
    const html = Array.from({ length: paras }, () => P(words)).join('\n');
    const out = put(html);
    const parts = out.split(AD);
    assert.ok(parts.length - 1 >= 2, `${words} x ${paras}: several ads`);
    assert.ok(parts.length - 1 <= inTextCount(words * paras, 'more'));
    parts.slice(1, -1).forEach((between) => {
      assert.ok((between.match(/<p>/g) || []).length >= 2, `${words} x ${paras}: two paragraphs between ads`);
      assert.ok(between.replace(/<[^>]*>/g, ' ').trim().split(/\s+/).length >= AMOUNTS.more.text.apart, `${words} x ${paras}: words between ads`);
    });
    assert.ok((parts[0].match(/<p>/g) || []).length >= 2, 'never before the 2nd paragraph');
    assert.ok((parts[parts.length - 1].match(/<p>/g) || []).length >= 1, 'never after the last paragraph');
    // spread: the last ad is in the second half of a long article, not bunched at the top
    if (parts.length - 1 >= 4) assert.ok(out.lastIndexOf(AD) > out.length / 2, `${words} x ${paras}: spread out`);
  }
});

test('never inside, directly before or directly after a list, table, quote, code block, figure, video, PDF card or callout', () => {
  const others = [
    '<ul><li>one</li><li>two</li></ul>', '<ol><li>one</li></ol>', '<blockquote>\n<p>quoted words here</p>\n</blockquote>', '<pre><code class="language-js">const a = 1 &lt; 2;</code></pre>',
    '<div class="table-wrapper" role="region" aria-label="x" tabindex="0"><table class="editor-table"><thead><tr><th>a</th></tr></thead><tbody>\n<tr><td>b</td></tr>\n</tbody></table></div>',
    '<figure><img src="/a.webp" alt="x"><figcaption>caption</figcaption></figure>', '<figure class="video-figure" id="video-1"><video controls playsinline preload="none"><source src="/a.mp4" type="video/mp4"></video></figure>',
    '<figure class="pdf-figure" id="pdf-1" data-pdf-embed><div class="pdf-card"><div class="pdf-body"><p class="pdf-title">Paper</p></div></div></figure>',
    '<div class="callout callout-tip" role="note"><p>Tip text here</p></div>', '<section class="tbl-carousel" id="t1"><div class="tbl-slide"><h4 class="tbl-slide-title">x</h4></div></section>',
    '<hr>', '<p><img src="/a.webp" alt="only a picture"></p>', '<details><summary>More</summary><p>hidden words</p></details>', '<iframe src="https://www.youtube-nocookie.com/embed/x"></iframe>', 'bare text with no tag',
  ];
  for (const o of others) {
    const html = [P(70), P(70), o, P(70), P(70), o, P(70), P(70), P(70), o, P(70), P(70), P(70)].join('\n');
    const pairs = around(html);
    assert.ok(pairs.length >= 1, `an ad still finds a place around ${o.slice(0, 30)}`);
    for (const [before, after] of pairs) {
      assert.equal(before, 'p', `directly after a paragraph, not after ${o.slice(0, 30)}`);
      assert.ok(after === 'p' || /^h[2-6]$/.test(after), `directly before a paragraph or heading, not before ${o.slice(0, 30)} (${after})`);
    }
    const out = put(html);
    assert.ok(out.includes(o), 'the block itself is untouched');
    assert.equal(out.replaceAll(`\n${AD}`, ''), html);
  }
  // the 2nd paragraph is followed by a list: the first ad waits for the next good place
  const html = [P(70), P(70), '<ul><li>x</li></ul>', P(70), P(70), P(70)].join('\n');
  assert.deepEqual(around(html), [['p', 'p']]);
  assert.ok(put(html).indexOf(AD) > html.indexOf('</ul>'));
});

test('never directly after a heading, after a paragraph that ends with a colon, or after the last paragraph', () => {
  const html = [P(80), P(80), '<h2 id="a">Section</h2>', P(80), '<h3 id="b">Sub</h3>', P(80), P(80, ':'), P(80), P(80), '<h2 id="c">Sources</h2>', '<ul><li>a source</li></ul>'].join('\n');
  const out = put(html);
  assert.doesNotMatch(out, /<\/h[1-6]>\s*<div class="ad-slot"/);
  assert.doesNotMatch(out, /:<\/p>\s*<div class="ad-slot"/);
  assert.ok(out.lastIndexOf(AD) < out.lastIndexOf('<p>'), 'a paragraph follows the last ad');
  assert.match(out, /<\/p>\n<div class="ad-slot" hidden><\/div>\n<h2 id="a">/, 'an ad may close a section, before the next heading');
  // nothing but a heading and a list after the 2nd paragraph: no place at all
  assert.equal(count([P(150), P(150), '<h2>End</h2>', '<ul><li>x</li></ul>'].join('')), 0);
  // one long paragraph, or two: no place (never after the last paragraph)
  assert.equal(count(P(900)), 0);
  assert.equal(count(P(450) + P(450)), 0);
  assert.equal(count(P(300) + P(300) + P(300)), 1);
});

test('odd markup: aligned paragraphs count, comments and raw script text are skipped, broken nesting inserts nothing', () => {
  const aligned = `<div style="text-align:center"><p>${'word '.repeat(70)}</p></div>`;
  assert.equal(topBlocks(aligned)[0].kind, 'p');
  assert.equal(topBlocks('<div style="text-align:center"><ul><li>x</li></ul></div>')[0].kind, 'other');
  assert.equal(topBlocks('<div class="box"><p>words here</p></div>')[0].kind, 'other');
  assert.ok(count([aligned, aligned, aligned, aligned].join('\n')) >= 1);
  const blocks = topBlocks('<!-- a <p> in a comment --><p>one two</p>\n<h2 id="x">T</h2><script>if (a < b) { x = "</p>"; }</script><p>three</p><br><img src="a.png">tail');
  assert.deepEqual(blocks.map((b) => [b.tag, b.kind, b.words]), [['p', 'p', 2], ['h2', 'h', 1], ['script', 'other', blocks[2].words], ['p', 'p', 1], ['br', 'other', 0], ['img', 'other', 0], ['#text', 'other', 1]]);
  assert.equal(topBlocks('<p>a <b>b</p></b>'), null);
  assert.equal(topBlocks('<p>never closed'), null);
  assert.equal(topBlocks('</p>'), null);
  const broken = `${P(100)}${P(100)}${P(100)}<div><p>unclosed`;
  assert.deepEqual(inTextOffsets(broken), []);
  assert.equal(put(broken), broken);
  assert.equal(topBlocks('<p title="a > b">x <a href="/x?a=1&amp;b=2">y</a></p>').length, 1, 'a > inside an attribute does not end the tag');
  assert.equal(topBlocks('<svg viewBox="0 0 1 1"><path d="M0 0"/><circle r="1"/></svg>').length, 1);
  for (const v of [null, undefined, 5]) assert.deepEqual(inTextOffsets(v), []);
});

/* ------------------------------------------------------------------ video adverts */
const OWN = '<p>Words.</p>\n<figure class="video-figure" id="video-1">\n<video controls playsinline preload="none" poster="/assets/video/a.webp"><source src="/assets/video/a.mp4" type="video/mp4">Your browser cannot play this video.</video>\n</figure>';
const TUBE = '<figure class="video-figure video-embed" id="video-1" data-video-embed data-provider="youtube" data-embed-id="dQw4w9WgXcQ" data-title="A film"><button class="video-load" type="button">Play</button></figure>';

test('video adverts: only an article with a video of the site\'s own, with the master, the article and the video switch on', () => {
  assert.equal(hasOwnVideo(OWN), true);
  assert.equal(hasOwnVideo(TUBE), false, 'a YouTube video is not a <video>: never an advert before it');
  assert.equal(hasOwnVideo('<video class="hero-video" data-no-plyr muted loop></video>'), false, 'a background film');
  assert.equal(hasOwnVideo('<p>We made a video about it.</p>'), false);
  const plan = adsPlan(fullSetting(), 'post');
  assert.equal(plan.videoActive, false, 'nothing until the page says what it holds');
  assert.deepEqual([plan.videoAttrs(), plan.videoHost()], ['', '']);
  assert.equal(plan.useVideo(TUBE), false);
  assert.equal(plan.videoActive, false);
  assert.equal(plan.useVideo(OWN), true);
  assert.equal(plan.videoActive, true);
  assert.equal(plan.videoAttrs(), ' data-tag="adcash:vast:12594734" data-skip-after="5" data-every-minutes="10" data-per-visit="3" data-min-seconds="60"');
  assert.equal(plan.videoHost(), 'youradexchange.com');

  const off = (change, kind = 'post') => { const s = fullSetting(); change(s); const p = adsPlan(s, kind); p.useVideo(OWN); return p.videoActive; };
  assert.equal(off(() => {}), true);
  assert.equal(off((s) => { s.on = false; }), false, 'the master switch');
  assert.equal(off((s) => { s.pages.post = false; }), false, 'the article switch');
  assert.equal(off((s) => { s.video.on = false; }), false, 'its own switch');
  assert.equal(off((s) => { s.video.tag = null; }), false, 'no tag (and such a setting is not valid at all)');
  assert.equal(off((s) => { s.video.skipAfter = 99; }), false, 'a setting that is not valid prints nothing');
  for (const kind of ['home', 'listing', 'page', 'legal', 'search', '']) assert.equal(off(() => {}, kind), false, `never on "${kind}"`);

  const s = fullSetting();
  s.video = { on: true, tag: { network: 'adcash', format: 'vast', zone: '12594738' }, skipAfter: 0, everyMinutes: 0, perVisit: 1, minSeconds: 0 };
  const p = adsPlan(s, 'post');
  p.useVideo(OWN);
  assert.equal(p.videoAttrs(), ' data-tag="adcash:vast:12594738" data-skip-after="0" data-every-minutes="0" data-per-visit="1" data-min-seconds="0"');
  assert.equal(p.videoHost(), 'youradexchange.com');
  // Adsterra has no VAST adverts: such a tag is not a valid setting, and nothing is printed for it
  assert.equal(videoSpec({ network: 'adsterra', format: 'vast', host: 'www.videosprofitnetwork.com', path: 'watch.xml', key: KEY }), '');
  const old = fullSetting(); old.video.tag = { network: 'adsterra', format: 'vast', host: 'www.videosprofitnetwork.com', path: 'watch.xml', key: KEY };
  const q = adsPlan(old, 'post');
  assert.equal(q.useVideo(OWN), false);
  assert.equal(q.slot('postTop'), '', 'the whole setting is refused');
  assert.equal(videoSpec(null), '');
  assert.equal(videoSpec({ network: 'adcash', format: 'banner', zone: '1' }), '');
});

test('video adverts count as a network the legal pages must name, and videoAdsOn says when the pages must speak of them', () => {
  const only = adsDefaults();
  only.on = true; only.pages.post = true; only.video = { ...only.video, on: true, tag: { network: 'adcash', format: 'vast', zone: '12594734' } };
  assert.deepEqual(adNetworks(only), ['Adcash']);
  assert.equal(adsAnywhere(only), true);
  assert.equal(videoAdsOn(only), true);
  only.pages.post = false;
  assert.deepEqual(adNetworks(only), []);
  assert.equal(videoAdsOn(only), false);
  assert.equal(videoAdsOn(adsDefaults()), false);
  assert.equal(videoAdsOn(null), false);
  const noVideo = fullSetting(); noVideo.video.on = false;
  assert.equal(videoAdsOn(noVideo), false);
});

/* ------------------------------------------------------------------ the automatic layout on a page */
const auto = (change = {}) => { const s = { ...adsDefaults(), on: true, pool: [AB(300, 250), CB(300, 250), AB(320, 50), AB(728, 90)], ...change }; for (const k of PAGE_KINDS) s.pages[k] = true; return s; };

test('automatic: every page kind gets its places from the list of ads, and the two networks share an article', () => {
  const s = auto();
  for (const kind of PAGE_KINDS) {
    const plan = adsPlan(s, kind);
    assert.equal(plan.on, true, kind);
    const names = Object.keys(PLACEMENTS).filter((n) => PLACEMENTS[n].page === kind && !PLACEMENTS[n].side && n !== 'postText');
    for (const n of names) assert.notEqual(plan.slot(n), '', n);
  }
  const post = adsPlan(s, 'post');
  const out = post.inText(P(50).repeat(30)); // 1,500 words
  const nets = [...out.matchAll(/data-phone="(\w+):/g)].map((m) => m[1]);
  assert.equal(nets.length, inTextCount(1500, 'balanced'));
  assert.deepEqual([...new Set(nets)].sort(), ['adcash', 'adsterra']);
  assert.equal(out.replace(/\n<div class="ad-slot[^\n]*?<\/span><div class="ad-slot__box"><\/div><\/div>/g, ''), P(50).repeat(30), 'the article itself is unchanged');
});

test('amounts: fewer or more ads in the same article, always at least the amount\'s words apart', () => {
  const html = Array.from({ length: 60 }, () => P(40)).join('\n'); // 2,400 words
  const n = Object.fromEntries(Object.keys(AMOUNTS).map((a) => [a, count(html, a)]));
  assert.deepEqual(n, { light: 2, balanced: 5, more: 7 });
  for (const [amount, a] of Object.entries(AMOUNTS)) {
    for (const between of put(html, AD, amount).split(AD).slice(1, -1)) assert.ok(between.replace(/<[^>]*>/g, ' ').trim().split(/\s+/).length >= a.text.apart, amount);
  }
});

test('home: as many places between the sections as the amount says', () => {
  const mids = (amount) => { const p = adsPlan(auto({ amount }), 'home'); return [0, 1, 2, 3].filter((i) => p.slot('homeMid', i)).length; };
  assert.deepEqual([mids('light'), mids('balanced'), mids('more')], [1, 2, 3]);
});

test('beside a post: the spots of each screen, in one slot when a spot is on for both', () => {
  const plan = adsPlan(auto({ side: { phone: ['middle', 'end'], desktop: ['top', 'end'] } }), 'post');
  const has = (n) => { const h = plan.slot(n); return [/data-phone=/.test(h), /data-desktop=/.test(h)]; };
  assert.deepEqual([has('sideTop'), has('sideMiddle'), has('sideLow'), has('sideEnd')], [[false, true], [true, false], [false, false], [true, true]]);
});

test('another platform: its scripts\' hosts are named, the wider script rule is asked for, and its name reaches the legal pages', () => {
  const s = auto({ pool: [OTHER()] });
  const plan = adsPlan(s, 'page');
  const html = plan.slot('pageEnd');
  const spec = /data-phone="other:banner:300x250:([A-Za-z0-9_-]+)"/.exec(html)[1];
  assert.deepEqual(JSON.parse(Buffer.from(spec, 'base64url').toString()), OTHER().parts);
  assert.deepEqual(plan.scriptHosts(), ['a.example.net']);
  assert.equal(plan.loadsUnknownScripts, true);
  assert.deepEqual(adNetworks(s), ['ExoClick']);
  const frame = auto({ pool: [{ ...OTHER(), name: 'A-ADS', parts: [{ el: 'iframe', src: 'https://ads.example.net/1?size=300x250', attrs: {} }] }] });
  const p2 = adsPlan(frame, 'page'); p2.slot('pageEnd');
  assert.deepEqual([p2.scriptHosts(), p2.loadsUnknownScripts], [[], false], 'a frame needs no script from anywhere');
  s.auto.other = { on: true, tag: OTHER_PAGE };
  assert.match(adsPlan(s, 'page').autoAttrs(), /^ data-auto-other="other:page::[A-Za-z0-9_-]+"$/);
  assert.deepEqual(adNetworks({ ...s, pool: [OTHER(), AB(300, 250), CB(300, 250)] }), ['Adsterra', 'Adcash', 'ExoClick', 'Monetag']);
});

test('site check lines stand in the head as soon as they are saved, ads on or off; an invalid setting prints none', () => {
  const s = adsDefaults();
  assert.equal(verifyMeta(s), '');
  const with1 = { ...adsDefaults(), verify: [{ name: 'monetag', content: 'a1b2c3d4' }] };
  assert.equal(verifyMeta(with1), '<meta name="monetag" content="a1b2c3d4">');
  assert.equal(verifyMeta({ ...adsDefaults(), verify: [{ name: 'robots', content: 'noindex1' }] }), '');
  assert.equal(verifyMeta(undefined), '');
});

test('in the text: the first ad stands as far down as two ads are apart, and a text without such a place has none', () => {
  const words = (at, html) => html.slice(0, at).replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).length;
  const long = Array.from({ length: 30 }, () => P(50)).join('\n');
  for (const [amount, least] of [['light', 300], ['balanced', 200], ['more', 120]]) {
    const at = inTextOffsets(long, amount);
    assert.ok(words(at[0], long) >= least && words(at[0], long) < least + 60, `${amount}: ${words(at[0], long)}`);
    for (let i = 1; i < at.length; i++) assert.ok(words(at[i], long) - words(at[i - 1], long) >= least, amount);
  }
  const short = [P(40), P(40), P(180)].join('\n');
  assert.equal(inTextOffsets(short, 'balanced').length, 0, 'eighty words is too soon after the ad above the text');
});

test('an ad whose box has an id stands on a page once: the next places take the other ads of the list', () => {
  const boxed = { ...OTHER(300, 250), parts: [{ el: 'script', src: 'https://a.example.net/x.js', attrs: {} }, { el: 'div', attrs: { id: 'one-box' } }] };
  const s = { ...adsDefaults(), on: true, amount: 'more', pool: [boxed, CB(300, 250)] };
  s.pages = Object.fromEntries(PAGE_KINDS.map((k) => [k, true]));
  const plan = adsPlan(s, 'post');
  const html = plan.inText(Array.from({ length: 30 }, () => P(50)).join('\n')) + plan.slot('postEnd') + plan.slot('sideTop') + plan.slot('sideEnd');
  for (const d of ['phone', 'desktop']) {
    const specs = [...html.matchAll(new RegExp(`data-${d}="([^"]+)"`, 'g'))].map((m) => m[1]);
    assert.ok(specs.length > 4, d);
    assert.equal(specs.filter((x) => x.startsWith('other:')).length, 1, `${d}: once`);
    assert.ok(specs.filter((x) => x.startsWith('adcash:')).length >= 4, `${d}: the others are filled`);
  }
  assert.deepEqual(adNetworks(s), ['Adcash', 'ExoClick']);
});

test('a page may be built without automatic formats: its slots stay', () => {
  const s = fullSetting();
  assert.ok(adsPlan(s, 'listing').auto.length > 0);
  const quiet = adsPlan(s, 'listing', { auto: false });
  assert.equal(quiet.auto.length, 0);
  assert.notEqual(quiet.slot('listTop'), '');
});
