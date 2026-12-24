// Stats: the pure counting rules every later part imports (Dar es Salaam days, paths, referrers, UTM, channels, bots, screens, terms, events).
//   node --no-warnings --test scripts/tests/stats-rules.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  eatDay, eatHour, cleanPath, refHost, utm, channel, screenClass, uaFamily, isBotUa, cleanTerm, EVENTS, eventKey, REMOVED_TERM,
} from '../../worker/src/stats.js';
import { BOT_PATTERN, looksLikeBot, browserClass } from '../../worker/src/reads.js';

const SITE = 'mayobebros.com';

test('eatDay and eatHour: Dar es Salaam days start at 21:00 UTC', () => {
  assert.equal(eatDay(Date.UTC(2027, 0, 30, 20, 59, 59)), '2027-01-30');
  assert.equal(eatDay(Date.UTC(2027, 0, 30, 21, 0, 0)), '2027-01-31');
  assert.equal(eatHour(Date.UTC(2027, 0, 30, 21, 0, 0)), 0);
  assert.equal(eatHour(Date.UTC(2027, 0, 30, 20, 59, 59)), 23);
  // 23:59:59 and 00:00:00 EAT
  assert.equal(eatDay(Date.UTC(2027, 0, 31, 20, 59, 59)), '2027-01-31');
  assert.equal(eatHour(Date.UTC(2027, 0, 31, 20, 59, 59)), 23);
  assert.equal(eatDay(Date.UTC(2027, 0, 31, 21, 0, 0)), '2027-02-01');
  // year end, leap day
  assert.equal(eatDay(Date.UTC(2026, 11, 31, 21, 0, 0)), '2027-01-01');
  assert.equal(eatDay(Date.UTC(2028, 1, 28, 21, 30, 0)), '2028-02-29');
  // midday UTC is 15:00 in Dar es Salaam
  assert.equal(eatHour(Date.UTC(2027, 5, 1, 12, 0, 0)), 15);
  for (let h = 0; h < 24; h++) {
    const v = eatHour(Date.UTC(2027, 5, 1, h, 30, 0));
    assert.ok(Number.isInteger(v) && v >= 0 && v <= 23);
  }
});

test('cleanPath keeps the pathname only', () => {
  assert.equal(cleanPath('/post/x/?cand=S0101-0001#top'), '/post/x/');
  assert.equal(cleanPath('/post/x/#top'), '/post/x/');
  assert.equal(cleanPath('/'), '/');
  assert.equal(cleanPath('/results/csee/s0107/2025/'), '/results/csee/s0107/2025/');
  assert.equal(cleanPath('https://evil/'), null);
  assert.equal(cleanPath('//evil.com/x'), null);
  assert.equal(cleanPath('post/x/'), null);
  assert.equal(cleanPath(''), null);
  assert.equal(cleanPath('/' + 'a'.repeat(200)), null);
  assert.equal(cleanPath('/' + 'a'.repeat(199)), '/' + 'a'.repeat(199));
});

test('cleanPath: hostile input', () => {
  const bad = [
    null, undefined, 42, {}, [], '/%', '/%E0%A4%A', '/%zz', '/a b', '/a\u0000b', '/a\nb', '/a%0Ab', '/a%00', '/a\tb',
    'javascript:alert(1)', 'data:text/html,x', '\\\\evil', '/\\evil', '/a'.repeat(5000), '/' + 'é'.repeat(300),
    '?q=1', '#top',
  ];
  for (const raw of bad) assert.equal(cleanPath(raw), null, `cleanPath(${JSON.stringify(raw)?.slice(0, 40)})`);
  // Unicode that decodes cleanly is allowed, still pathname only
  assert.equal(cleanPath('/tag/caf%C3%A9/?x=1'), '/tag/caf%C3%A9/');
});

test('refHost', () => {
  assert.equal(refHost('https://www.google.co.tz/search?q=a', SITE), 'www.google.co.tz');
  assert.equal(refHost('', SITE), '');
  assert.equal(refHost(undefined, SITE), '');
  assert.equal(refHost('https://www.mayobebros.com/x', SITE), '(self)');
  assert.equal(refHost('https://mayobebros.com/post/a/?q=1', SITE), '(self)');
  assert.equal(refHost('https://MayobeBros.COM/', SITE), '(self)');
  assert.equal(refHost('android-app://com.whatsapp/', SITE), '(app) com.whatsapp');
  assert.equal(refHost('android-app://com.google.android.gm', SITE), '(app) com.google.android.gm');
  assert.equal(refHost('https://L.Facebook.com:443/l.php?u=x#y', SITE), 'l.facebook.com');
  assert.equal(refHost('http://user:pw@example.org/a', SITE), 'example.org');
});

test('refHost: hostile input', () => {
  const empty = [
    'javascript:alert(1)', 'data:text/html;base64,PHNjcmlwdD4=', 'file:///etc/passwd', 'ftp://x.org/', 'not a url', '%%%',
    'https://', 'android-app://', 'android-app://com.whats app/', 'android-app://' + 'a'.repeat(200), 'https://exa\u0000mple.com/',
    'https://' + 'a'.repeat(5000) + '.com/', null, 42, {},
  ];
  for (const raw of empty) assert.equal(refHost(raw, SITE), '', `refHost(${JSON.stringify(raw)?.slice(0, 40)})`);
  // unicode hosts come back as their ASCII (punycode) form
  assert.match(refHost('https://bücher.example/', SITE), /^xn--/);
});

test('utm', () => {
  assert.equal(utm('WhatsApp'), 'whatsapp');
  assert.equal(utm(' blog_move '), 'blog_move');
  assert.equal(utm(''), '');
  assert.equal(utm(undefined), '');
  assert.equal(utm(42), '');
  assert.equal(utm('a'.repeat(40)), 'a'.repeat(40));
  assert.equal(utm('a'.repeat(41)), 'other');
  for (const v of ['<script>', 'a b', 'ümlaut', 'x?y=1', 'x#y', 'a\u0000', 'javascript:alert(1)', 'x'.repeat(10000)]) assert.equal(utm(v), 'other', v.slice(0, 30));
});

test('channel', () => {
  const ch = (ref, utmSource = '', utmMedium = '') => channel({ ref: refHost(ref, SITE), utmSource: utm(utmSource), utmMedium: utm(utmMedium) });
  assert.equal(ch('https://www.google.co.tz/search?q=a'), 'search');
  assert.equal(channel({ ref: '', utmSource: 'whatsapp' }), 'whatsapp');
  assert.equal(ch('https://mbagamc.blogspot.com/2020/01/x.html'), 'oldblog');
  assert.equal(ch('https://mbagamc.blogspot.co.tz/'), 'oldblog');
  assert.equal(ch('https://www.mayobebros.com/x'), 'internal');
  assert.equal(ch(''), 'direct');
  assert.equal(ch('https://www.bing.com/'), 'search');
  assert.equal(ch('https://duckduckgo.com/'), 'search');
  assert.equal(ch('https://yandex.ru/'), 'search');
  assert.equal(ch('https://search.yahoo.com/'), 'search');
  assert.equal(ch('https://www.ecosia.org/'), 'search');
  assert.equal(ch('https://www.baidu.com/'), 'search');
  assert.equal(ch('https://google.evil.com/'), 'referral');
  assert.equal(ch('https://notgoogle.com/'), 'referral');
  assert.equal(ch('android-app://com.whatsapp/'), 'whatsapp');
  assert.equal(ch('android-app://com.google.android.gm/'), 'email');
  assert.equal(ch('android-app://com.example.reader/'), 'referral');
  assert.equal(ch('https://example.org/'), 'referral');
  // UTM source wins over the referrer
  assert.equal(ch('https://www.google.com/', 'fb'), 'facebook');
  assert.equal(ch('', 'facebook'), 'facebook');
  assert.equal(ch('', 'IG'), 'instagram');
  assert.equal(ch('', 'instagram'), 'instagram');
  assert.equal(ch('https://www.google.com/', 'oldblog'), 'oldblog');
  assert.equal(ch('', 'newsletter'), 'email');
  assert.equal(ch('', 'email'), 'email');
  // social referrers
  assert.equal(ch('https://l.facebook.com/l.php'), 'facebook');
  assert.equal(ch('https://www.instagram.com/'), 'instagram');
  assert.equal(ch('https://t.co/abc'), 'x');
  assert.equal(ch('https://www.youtube.com/'), 'youtube');
  assert.equal(ch('https://www.tiktok.com/'), 'tiktok');
  assert.equal(ch('https://www.linkedin.com/'), 'linkedin');
  // unknown utm source falls through to the referrer
  assert.equal(ch('', 'other'), 'direct');
  const all = new Set(['search', 'whatsapp', 'facebook', 'instagram', 'x', 'youtube', 'tiktok', 'linkedin', 'oldblog', 'email', 'referral', 'internal', 'direct']);
  for (const v of [undefined, null, {}, { ref: 42 }, { ref: '(app)' }]) assert.ok(all.has(channel(v)));
});

test('screenClass', () => {
  assert.equal(screenClass(390), 'phone');
  assert.equal(screenClass(639), 'phone');
  assert.equal(screenClass(640), 'tablet');
  assert.equal(screenClass(1023), 'tablet');
  assert.equal(screenClass(1024), 'laptop');
  assert.equal(screenClass(1439), 'laptop');
  assert.equal(screenClass(1440), 'wide');
  assert.equal(screenClass(2560), 'wide');
  for (const v of ['x', '', null, undefined, NaN, Infinity, -5, 0, {}, [], 1e9, '390px']) assert.equal(screenClass(v), 'unknown', String(v));
});

test('uaFamily matches the existing browserClass', () => {
  const uas = [
    'Mozilla/5.0 (Linux; Android 14; SM-A155F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0',
    'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0',
    '', null,
  ];
  for (const ua of uas) {
    const f = uaFamily(ua);
    assert.equal(`${f.os}-${f.browser}`, browserClass(ua));
  }
  assert.deepEqual(uaFamily(uas[0]), { os: 'android', browser: 'chrome' });
  assert.deepEqual(uaFamily(uas[2]), { os: 'windows', browser: 'edge' });
});

const BOTS = [
  'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/126.0.0.0 Safari/537.36',
  'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)',
  'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
  'WhatsApp/2.23.20.0 A',
  'curl/8.5.0',
  'python-requests/2.31.0',
  'Mozilla/5.0 (Linux; Android 11; moto g power (2022)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36 Chrome-Lighthouse',
  '',
];
const PEOPLE = [
  'Mozilla/5.0 (Linux; Android 14; SM-A155F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  'Opera/9.80 (Android; Opera Mini/36.2.2254/119.132; U; id) Presto/2.12.423 Version/12.16',
  'Mozilla/5.0 (Linux; Android 13; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/23.0 Chrome/115.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0',
];

test('isBotUa: bots, link previews and scripts are not people', () => {
  for (const ua of BOTS) assert.equal(isBotUa(ua), true, ua);
  for (const ua of PEOPLE) assert.equal(isBotUa(ua), false, ua);
  for (const ua of ['Prerender (+https://github.com/prerender/prerender)', 'Mozilla/5.0 (compatible; Google-InspectionTool/1.0;)', 'GTmetrix Mozilla/5.0 (X11; Linux x86_64)',
    'Pingdom.com_bot_version_1.4_(http://www.pingdom.com/)', 'Mozilla/5.0+(compatible; UptimeRobot/2.0; http://www.uptimerobot.com/)',
    'Mozilla/5.0 (Linux; Android 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Mobile Safari/537.36 (compatible; Bytespider; spider-feedback@bytedance.com)',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)',
    'CCBot/2.0 (https://commoncrawl.org/faq/)', 'Mozilla/5.0 (compatible; Amazonbot/0.1; +https://developer.amazon.com/support/amazonbot)',
    null, undefined, 42, 'short ua']) assert.equal(isBotUa(ua), true, String(ua));
});

test('reads.js: the bot pattern is exported and looksLikeBot is unchanged', () => {
  assert.ok(BOT_PATTERN instanceof RegExp);
  for (const ua of BOTS.slice(0, 2)) assert.equal(looksLikeBot(ua), BOT_PATTERN.test(ua));
  assert.equal(looksLikeBot('Mozilla/5.0 (compatible; Googlebot/2.1)'), true);
  assert.equal(looksLikeBot(PEOPLE[0]), false);
});

test('cleanTerm', () => {
  assert.equal(cleanTerm('  NECTA   Results '), 'necta results');
  assert.equal(cleanTerm('S0101/0045/2025'), REMOVED_TERM);
  assert.equal(REMOVED_TERM, '(number or address removed)');
  assert.equal(cleanTerm('me@x.com'), REMOVED_TERM);
  assert.equal(cleanTerm('0712345678'), REMOVED_TERM);
  assert.equal(cleanTerm('0712-345-678'), REMOVED_TERM);
  assert.equal(cleanTerm('+255 712 345 678'), REMOVED_TERM);
  assert.equal(cleanTerm('csee 2025'), 'csee 2025');
  assert.equal(cleanTerm('necta?'), 'necta', 'trailing punctuation does not make a new term');
  assert.equal(cleanTerm('What is NECTA ?! '), 'what is necta');
  assert.equal(cleanTerm('results, 2025.'), 'results, 2025', 'only the end is trimmed');
  assert.equal(cleanTerm('?!.'), null);
  assert.equal(cleanTerm('a?'), null, 'still at least 2 characters after trimming');
  assert.equal(cleanTerm('matokeo 2024 2025'), REMOVED_TERM); // 8 digits in total: hidden on purpose
  assert.equal(cleanTerm('Ｎｅｃｔａ'), 'necta'); // NFKC folds full-width letters
  assert.equal(cleanTerm('a'), null);
  assert.equal(cleanTerm('ab'), 'ab');
  assert.equal(cleanTerm('a'.repeat(60)), 'a'.repeat(60));
  assert.equal(cleanTerm('a'.repeat(61)), null);
  assert.equal(cleanTerm('   '), null);
  assert.equal(cleanTerm('pcb\u0000\u0007 jobs\n\r\t'), 'pcb jobs');
  assert.equal(cleanTerm('kazi\u200b za\u202eabc'), 'kazi zaabc');
});

test('cleanTerm: hostile input', () => {
  for (const raw of [null, undefined, 42, {}, [], 'x'.repeat(100000), '\u0000\u0000', '\u200b\u200b']) assert.equal(cleanTerm(raw), null, String(raw).slice(0, 20));
  const out = cleanTerm('<script>alert(1)</script>');
  assert.equal(out, '<script>alert(1)</script>'); // stored as text; escaping is the screen's job
});

test('EVENTS and eventKey', () => {
  assert.deepEqual(EVENTS, ['pdf_open', 'results_centre', 'results_cand', 'search', 'search_none', 'alive']);
  assert.ok(Object.isFrozen(EVENTS));
  assert.equal(eventKey('results_centre', 'csee-2025'), 'csee-2025');
  assert.equal(eventKey('results_cand', 'PSLE-2024'), 'psle-2024');
  assert.equal(eventKey('results_centre', 'csee-2125'), null);
  assert.equal(eventKey('results_centre', 'c-2025'), null);
  assert.equal(eventKey('results_cand', 'S0101-0001'), null);
  assert.equal(eventKey('results_cand', 'csee-2025-s0101'), null);
  assert.equal(eventKey('pdf_open', '../x'), null);
  assert.equal(eventKey('pdf_open', '0123456789abcdef'), '0123456789abcdef');
  assert.equal(eventKey('pdf_open', '0123456789ABCDEF'), '0123456789abcdef');
  assert.equal(eventKey('pdf_open', '0123456789abcde'), null);
  assert.equal(eventKey('pdf_open', 'assets/pdf/gta6-cheats.pdf'), 'assets/pdf/gta6-cheats.pdf');
  assert.equal(eventKey('pdf_open', '/assets/pdf/gta6-cheats.pdf'), 'assets/pdf/gta6-cheats.pdf');
  for (const raw of ['assets/pdf/../x.pdf', 'assets/pdf/a/b.pdf', 'assets/pdf/.pdf', 'assets/pdf/x.pdf?x=1', 'assets/pdf/x.pdf#p=2', 'https://evil/assets/pdf/x.pdf',
    'assets/pdf/x.PDF.exe', 'assets/pdf/x y.pdf', 'javascript:alert(1)', 'data:application/pdf,x', '', null, 42]) assert.equal(eventKey('pdf_open', raw), null, String(raw));
  assert.equal(eventKey('search', '  NECTA   Results '), 'necta results');
  assert.equal(eventKey('search_none', 'me@x.com'), REMOVED_TERM);
  assert.equal(eventKey('unknown', 'x'), null);
  assert.equal(eventKey('__proto__', 'x'), null);
  assert.equal(eventKey('toString', 'csee-2025'), null);
});

test('no URL cleaner ever returns a query string or a fragment', () => {
  const inputs = [
    '/post/x/?cand=S0101-0001#top', '/a?b', '/a#b', '/?', '/#', '/a%3Fb', '/a%23b', 'https://www.google.com/search?q=x#frag',
    'https://example.org/?utm_source=x', 'android-app://com.whatsapp/?x=1#y', 'https://x.org#y', 'https://x.org?y',
  ];
  for (const raw of inputs) {
    for (const out of [cleanPath(raw), refHost(raw, SITE), utm(raw), eventKey('pdf_open', raw), eventKey('results_centre', raw)]) {
      if (out === null) continue;
      assert.ok(!/[?#]/.test(out), `${raw} -> ${out}`);
    }
  }
  // An encoded ? or # in a path stays encoded (it is part of the path, not a query)
  assert.equal(cleanPath('/a%3Fb'), '/a%3Fb');
});

test('cleaners are fast on huge input', () => {
  const big = 'a'.repeat(200000);
  const t0 = performance.now();
  for (let i = 0; i < 50; i++) { cleanPath('/' + big); refHost('https://' + big, SITE); utm(big); cleanTerm(big); isBotUa(big); eventKey('search', big); }
  assert.ok(performance.now() - t0 < 500, 'cleaners took too long on huge input');
});

test('fix round 1: split and non-ASCII digits are redacted, short numbers stay', () => {
  for (const raw of ['12 34 5', '07 12-34.56.78', '1 2 3 4 5', 'S 0101 / 0045', '0712 345 678', '\u0660\u0667\u0661\u0662\u0663', 'namba \u0966\u0967\u0968\u0969\u096a',
    '\uff11\uff12\uff13\uff14\uff15', 'csee 2023 2024', 's0101-0045', 'a1b2c3d4e5']) assert.equal(cleanTerm(raw), REMOVED_TERM, raw);
  assert.equal(cleanTerm('form 4 results'), 'form 4 results');
  assert.equal(cleanTerm('csee 2024'), 'csee 2024');
  assert.equal(cleanTerm('pcb 12 34'), 'pcb 12 34');
  assert.equal(cleanTerm('ab@'), REMOVED_TERM);
  assert.equal(eventKey('search', '1 2 3 4 5'), REMOVED_TERM);
});

test('fix round 1: bidi and format characters are refused in paths', () => {
  for (const raw of ['/post/\u202ex/', '/post/%E2%80%AEx/', '/a\u200bb', '/a%E2%80%8Bb', '/a\u2066b', '/a%E2%81%A6b', '/a\u2028b', '/a%E2%80%A8b', '/a%C2%85b', '/a\ufeffb', '/a%EF%BB%BFb'])
    assert.equal(cleanPath(raw), null, raw);
  assert.equal(cleanPath('/tag/caf%C3%A9/'), '/tag/caf%C3%A9/');
});

test('fix round 1: eatDay and eatHour throw a TypeError on bad times', () => {
  for (const v of [NaN, Infinity, -Infinity, '1700000000000', null, undefined, {}, 8.64e15]) {
    assert.throws(() => eatDay(v), (e) => e instanceof TypeError && e.message.startsWith('stats: bad time'), String(v));
    assert.throws(() => eatHour(v), (e) => e instanceof TypeError && e.message.startsWith('stats: bad time'), String(v));
  }
  assert.equal(eatDay(0), '1970-01-01');
  assert.equal(eatHour(0), 3);
});
