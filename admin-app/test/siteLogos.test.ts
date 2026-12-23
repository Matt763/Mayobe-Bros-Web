// The logos of the site switcher (src/renderer/shell/siteLogos.ts): one round picture per website the app knows, part of the app.
import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { siteLogo } from '../src/renderer/shell/siteLogos';

describe('siteLogo', () => {
  it('each known website has its own picture, kept in the app', () => {
    expect(siteLogo('mayobe')).toMatch(/mayobe.*\.png$/);
    expect(siteLogo('wildlife')).toMatch(/wildlife.*\.png$/);
    expect(siteLogo('mayobe')).not.toBe(siteLogo('wildlife'));
    for (const f of ['mayobe', 'wildlife']) expect(existsSync(`src/renderer/assets/sites/${f}.png`), f).toBe(true);
  });
  it('a website without a logo has none (its initials show), and odd ids find nothing', () => {
    for (const id of ['site-3', '', 'toString', '__proto__', 'constructor']) expect(siteLogo(id), id).toBeNull();
  });
});
