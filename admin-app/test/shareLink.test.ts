import { describe, it, expect, vi } from 'vitest';
import { shareAddress, shareOrigins, createShareLink } from '../src/main/shareLink';
import { SHARE_WAYS } from '../src/shared/ipc';

const ORIGINS = shareOrigins('https://mayobe-cms.example.workers.dev');
const LINK = 'https://mayobebros.com/get-app/abcdefghjk';
const UNTIL = Date.UTC(2026, 11, 25, 17, 2); // 20:02 in Dar es Salaam
const text = (href: string | null, key: string) => new URL(href!).searchParams.get(key)!;

describe('sending the download link', () => {
  it('WhatsApp: its own address, with the message and no number, so the person picks who gets it', () => {
    const u = new URL(shareAddress('whatsapp', LINK, UNTIL, ORIGINS)!);
    expect(u.origin + u.pathname).toBe('https://wa.me/');
    expect([...u.searchParams.keys()]).toEqual(['text']);
    expect(u.searchParams.get('text')).toContain(LINK);
  });
  it('Telegram: the link in its own field, once', () => {
    const u = new URL(shareAddress('telegram', LINK, UNTIL, ORIGINS)!);
    expect(u.origin + u.pathname).toBe('https://t.me/share/url');
    expect(u.searchParams.get('url')).toBe(LINK);
    expect(u.searchParams.get('text')).not.toContain(LINK);
  });
  it('email: a subject and a body for nobody yet, spaces and new lines written so every mail app reads them', () => {
    const href = shareAddress('email', LINK, UNTIL, ORIGINS)!;
    expect(href.startsWith('mailto:?subject=')).toBe(true);
    expect(href).not.toMatch(/[+\s]/);
    expect(href).toContain('%0D%0A');
    expect(text(href, 'subject')).toBe('Mayobe Bros Admin app');
    expect(text(href, 'body')).toContain(LINK);
  });
  it('the message says when the link closes, the invitation key and the Windows question, in the app’s words', () => {
    for (const [way, key] of [['whatsapp', 'text'], ['telegram', 'text'], ['email', 'body']] as const) {
      const t = text(shareAddress(way, LINK, UNTIL, ORIGINS), key);
      expect(t, way).toContain('Fri 25 December at 20:02');
      expect(t, way).toContain('invitation key from your Administrator');
      expect(t, way).toContain('More info, then Run anyway');
      expect(t, way).not.toMatch(/\bcode\b|sorry|please|!/i);
    }
  });
  it('only a real download link of this server or website leaves the app', () => {
    for (const ok of [LINK, 'https://www.mayobebros.com/get-app/abcdefghjk', 'https://mayobe-cms.example.workers.dev/get-app/abcdefghjk']) expect(shareAddress('whatsapp', ok, UNTIL, ORIGINS), ok).not.toBeNull();
    for (const bad of [
      'https://evil.test/get-app/abcdefghjk', 'https://mayobebros.com.evil.test/get-app/abcdefghjk', 'http://mayobebros.com/get-app/abcdefghjk', 'https://a:b@mayobebros.com/get-app/abcdefghjk',
      'https://mayobebros.com:8443/get-app/abcdefghjk', 'https://mayobebros.com/get-app/abcdefghjk?x=1', 'https://mayobebros.com/get-app/abcdefghjk#x', 'https://mayobebros.com/get-app/abc', 'https://mayobebros.com/', 'javascript:alert(1)', 'not a link', '',
    ]) for (const way of SHARE_WAYS) expect(shareAddress(way, bad, UNTIL, ORIGINS), `${way} ${bad}`).toBeNull();
    expect(shareAddress('sms' as never, LINK, UNTIL, ORIGINS)).toBeNull();
    expect(shareOrigins(null)).toEqual(['https://mayobebros.com', 'https://www.mayobebros.com']);
  });
  it('one press opens one window: a second within a second is ignored, and a system without such an app answers false', async () => {
    let now = 10_000;
    const open = vi.fn(async (_u: string) => {});
    const send = createShareLink({ openExternal: open, origins: ORIGINS, now: () => now });
    expect(await send('whatsapp', LINK, UNTIL)).toBe(true);
    now += 500;
    expect(await send('telegram', LINK, UNTIL)).toBe(false);
    expect(open).toHaveBeenCalledTimes(1);
    now += 1000;
    expect(await send('telegram', LINK, UNTIL)).toBe(true);
    now += 2000;
    expect(await send('email', 'https://evil.test/get-app/abcdefghjk', UNTIL)).toBe(false);
    expect(open).toHaveBeenCalledTimes(2);
    open.mockRejectedValueOnce(new Error('no mail app'));
    expect(await send('email', LINK, UNTIL)).toBe(false);
  });
});
