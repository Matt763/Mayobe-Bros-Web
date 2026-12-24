// No user-visible "code" or "codes" (owner's decision 2026-12-09): the names are email OTP, authenticator OTP, backup
// OTPs and invitation key. Scanned: every .svelte file's text, the visible attributes (aria-label, placeholder, title,
// label, alt) and every sentence-like string in its script and expressions; the wording modules; the server's emails.
// Identifiers (ids, error ids, keys: strings without a space) and CSS are not scanned. "QR code" names the picture
// (audit section 16: it stays).
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OTP_LEAD } from '../src/renderer/lib/otp';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const RENDERER = join(ROOT, 'src/renderer');
const WORD = /\bcodes?\b/i;
const ALLOWED = /\bQR code\b/g;

function walk(dir: string, ext: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p, ext));
    else if (p.endsWith(ext)) out.push(p);
  }
  return out;
}

/** The string literals of a piece of JavaScript or TypeScript, comments skipped. */
export function jsStrings(src: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (c === '/' && n === '/') {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (c === '/' && n === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end < 0 ? src.length : end + 2;
    } else if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      let s = '';
      while (j < src.length && src[j] !== c) {
        if (src[j] === '\\') {
          s += src[j + 1] ?? '';
          j += 2;
          continue;
        }
        if (c !== '`' && src[j] === '\n') break; // not a string after all (a regex or a stray quote)
        if (c === '`' && src[j] === '$' && src[j + 1] === '{') {
          // a placeholder is code, not text: skipped up to its closing brace
          let depth = 0;
          for (j += 1; j < src.length; j++) {
            if (src[j] === '{') depth++;
            else if (src[j] === '}' && --depth === 0) break;
          }
          s += ' ';
          j++;
          continue;
        }
        s += src[j];
        j++;
      }
      out.push(s);
      i = j + 1;
    } else {
      i++;
    }
  }
  return out;
}

const sentence = (s: string) => /\s/.test(s.trim()) || /^[A-Z][a-z]/.test(s);

/** The texts a person can read in one .svelte file. */
export function svelteTexts(src: string): string[] {
  const texts: string[] = [];
  const scripts = [...src.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  for (const s of scripts) texts.push(...jsStrings(s).filter(sentence));
  let t = src.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, ' ').replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, ' ').replace(/<!--[\s\S]*?-->/g, ' ');
  // expressions (innermost first): their sentence-like strings are visible text, the rest is code
  for (let k = 0; k < 10 && /\{[^{}]*\}/.test(t); k++) {
    t = t.replace(/\{[^{}]*\}/g, (m) => {
      texts.push(...jsStrings(m).filter(sentence));
      return ' ';
    });
  }
  for (const m of t.matchAll(/\s(?:aria-label|placeholder|title|label|alt)="([^"]*)"/g)) texts.push(m[1]);
  for (const m of t.matchAll(/>([^<>]+)</g)) if (m[1].trim()) texts.push(m[1].trim());
  return texts;
}

function hits(file: string, texts: string[]): string[] {
  return texts.filter((s) => WORD.test(s.replace(ALLOWED, ''))).map((s) => `${relative(ROOT, file)}: ${s}`);
}

describe('wording: no user-visible "code"', () => {
  it('the scanner finds a visible "code" and skips identifiers', () => {
    const sample = `<script>const a = 'cs-code'; const b = 'Send a new code';</script>
<h1 id="cs-code">Enter your codes</h1><input aria-label="Code" id="x-code" /><p>{ok ? 'The code is wrong.' : idOf('code')}</p>
<img alt="QR code for the app" /><style>.code { color: red; }</style>`;
    const found = svelteTexts(sample).filter((s) => WORD.test(s.replace(ALLOWED, '')));
    expect(found.sort()).toEqual(['Code', 'Enter your codes', 'Send a new code', 'The code is wrong.']);
  });

  it('no .svelte screen shows the word', () => {
    const found = walk(RENDERER, '.svelte').flatMap((f) => hits(f, svelteTexts(readFileSync(f, 'utf8'))));
    expect(found).toEqual([]);
  });

  it('no message in any renderer module uses it', () => {
    const found = walk(RENDERER, '.ts').flatMap((f) => hits(f, jsStrings(readFileSync(f, 'utf8')).filter(sentence)));
    expect(found).toEqual([]);
  });

  it('no email of the server uses it', () => {
    for (const name of ['mail.js', 'mail-layout.js']) {
      const f = join(ROOT, 'site/cms-worker/src', name);
      expect(hits(f, jsStrings(readFileSync(f, 'utf8')).filter(sentence))).toEqual([]);
    }
  });
});

// Owner's rule (2026-12-09): the first time a screen names an OTP it says "one-time password (OTP)". A screen is a
// .svelte file; a heading may stay short ("Email OTP") when the lead under it, tied to it, spells it out.
const OTP_WORD = /\bOTPs?\b/;
const SPELLED = /one-time passwords? \(OTPs?\)/;

describe('wording: "one-time password (OTP)" at first mention', () => {
  it('every screen that names an OTP spells it out once', () => {
    const missing = walk(RENDERER, '.svelte').filter((f) => {
      const texts = svelteTexts(readFileSync(f, 'utf8'));
      return texts.some((t) => OTP_WORD.test(t)) && !texts.some((t) => SPELLED.test(t));
    });
    expect(missing.map((f) => relative(ROOT, f))).toEqual([]);
  });

  it('every lead of the OTP step spells it out (the heading above it is tied to it)', () => {
    for (const [k, t] of Object.entries(OTP_LEAD)) if (k !== 'emailNext') expect(t, k).toMatch(SPELLED);
    const src = readFileSync(join(RENDERER, 'screens/OtpStep.svelte'), 'utf8');
    expect(src).toMatch(/<h1 id="otp-title"[^>]*aria-describedby="otp-lead"/);
    expect(src.match(/<p class="lead"[^>]*>/g)!.every((p) => p.includes('id="otp-lead"'))).toBe(true);
  });

  it('the setup and account headings are tied to the lead that spells it out', () => {
    for (const f of ['screens/setup/RecoveryStep.svelte', 'screens/setup/PhoneStep.svelte']) {
      const src = readFileSync(join(RENDERER, f), 'utf8');
      expect(src, f).toMatch(/<h2 id="step-title"[^>]*aria-describedby="step-lead"/);
      expect(src, f).toMatch(/<p class="lead" id="step-lead">[^<]*one-time password/);
    }
  });
});

describe('wording: no apology, plea or exclamation mark on any screen', () => {
  const BAD = /\bsorry\b|\bplease\b|[a-z0-9.)]!(?=\s|$)/i; // a word's "!", not Markdown "![", CSS "!important" or "(?!"
  it('the scanner finds them in markup, attributes and script sentences', () => {
    const sample = `<script>const a = !ok; const m = 'Please try again';</script><p>{x ? 'Done!' : y}</p><p>Sorry about that</p>`;
    expect(svelteTexts(sample).filter((t) => BAD.test(t)).sort()).toEqual(['Done!', 'Please try again', 'Sorry about that']);
  });
  it('none in .svelte text or renderer messages', () => {
    const svelte = walk(RENDERER, '.svelte').flatMap((f) => svelteTexts(readFileSync(f, 'utf8')).filter((t) => BAD.test(t)).map((t) => `${relative(ROOT, f)}: ${t}`));
    const ts = walk(RENDERER, '.ts').flatMap((f) => jsStrings(readFileSync(f, 'utf8')).filter(sentence).filter((t) => BAD.test(t)).map((t) => `${relative(ROOT, f)}: ${t}`));
    expect([...svelte, ...ts]).toEqual([]);
  });
});
