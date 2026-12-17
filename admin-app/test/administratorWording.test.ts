import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

// Owner's wording rule (2026-12-14): text that tells a person who to contact says "Administrator", never "the CEO".
// Role labels (Sidebar, TopBar, "CEO DASHBOARD") name a role and stay.
function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|svelte)$/.test(n)) out.push(p);
  }
  return out;
}

describe('no "ask/contact the CEO" in shipped text', () => {
  it('has no such phrase in the renderer or main sources', () => {
    const bad = /(ask|contact|tell|email|message|see|from|gave|give|told)\s+(the\s+)?CEO\b(?!')/i;
    const hits: string[] = [];
    for (const f of walk(join(__dirname, '..', 'src'))) {
      for (const [i, line] of readFileSync(f, 'utf8').split('\n').entries()) {
        const t = line.trim();
        if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) continue;
        if (bad.test(line)) hits.push(`${f}:${i + 1}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it('the two known sentences say Administrator', () => {
    const forms = readFileSync(join(__dirname, '..', 'src/renderer/lib/forms.ts'), 'utf8');
    const signin = readFileSync(join(__dirname, '..', 'src/renderer/screens/SignIn.svelte'), 'utf8');
    expect(forms).toContain('Ask the Administrator to reset it.');
    expect(signin).toContain('the Administrator gave you');
  });
});
