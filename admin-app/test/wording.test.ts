// No user-visible "code" or "codes" (owner's decision 2026-12-09): the names are email OTP, authenticator OTP, backup
// OTPs and invitation key. Scanned: every .svelte file's text, the visible attributes (aria-label, placeholder, title,
// label, alt) and every sentence-like string in its script and expressions; the wording modules; the server's emails.
// Identifiers (ids, error ids, keys: strings without a space) and CSS are not scanned. "QR code" names the picture
// (audit section 16: it stays).
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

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

  it('no message in the wording modules uses it', () => {
    const files = ['lib/forms.ts', 'lib/otp.ts', 'lib/team.ts', 'lib/stores.ts'].map((f) => join(RENDERER, f));
    const found = files.flatMap((f) => hits(f, jsStrings(readFileSync(f, 'utf8')).filter(sentence)));
    expect(found).toEqual([]);
  });

  it('no email of the server uses it', () => {
    const f = join(ROOT, '../cms-worker/src/mail.js');
    expect(hits(f, jsStrings(readFileSync(f, 'utf8')).filter(sentence))).toEqual([]);
  });
});
