// The website chosen last on this computer (src/main/siteChoice.ts): only a hint, and anything odd in the file is no choice.
import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSiteChoice, writeSiteChoice } from '../src/main/siteChoice';

const dir = mkdtempSync(join(tmpdir(), 'site-choice-'));
const file = (n: string) => join(dir, n);

describe('the remembered website', () => {
  it('is written and read back', () => {
    writeSiteChoice(file('a.json'), 'wildlife');
    expect(JSON.parse(readFileSync(file('a.json'), 'utf8'))).toEqual({ site: 'wildlife' });
    expect(readSiteChoice(file('a.json'))).toBe('wildlife');
  });
  it('no file, a broken file or an odd id is no choice', () => {
    expect(readSiteChoice(file('none.json'))).toBe(null);
    for (const [i, text] of ['', '{', 'null', '[]', '{"site":7}', '{"site":"../x"}', '{"site":"A"}', `{"site":"${'a'.repeat(41)}"}`].entries()) {
      writeFileSync(file(`b${i}.json`), text);
      expect(readSiteChoice(file(`b${i}.json`)), text).toBe(null);
    }
  });
  it('nothing is written for no site or an odd id, and a folder that is not there does not throw', () => {
    writeSiteChoice(file('c.json'), null);
    writeSiteChoice(file('c.json'), '../x');
    expect(existsSync(file('c.json'))).toBe(false);
    expect(() => writeSiteChoice(join(dir, 'missing', 'd.json'), 'wildlife')).not.toThrow();
  });
});
