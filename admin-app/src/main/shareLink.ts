// "Share app": sends the download link with WhatsApp, Telegram or the person's email app (owner, 2026-12-24). The window says only
// WHICH way, the link and when it closes. This file checks that the link is a download page of this server or website, writes the
// message and builds the address itself, so the window can open no other page this way (wa.me and t.me are NOT on the general list
// of hosts in window.ts). Nothing is sent by the app: the person picks who gets it and presses send there.
// The addresses are the documented ones: wa.me/?text= (WhatsApp, no number: it asks who), t.me/share/url?url=&text= (Telegram), mailto:.
import type { ShareWay } from '../shared/ipc';

const PAGE = /^\/get-app\/[a-z0-9]{10}$/;
/** After one opening, the next within this time is ignored (a double press, or a window gone wrong). */
export const SHARE_GAP_MS = 1000;

/** Where a download page may live: the website, and the CMS server the app talks to. */
export function shareOrigins(cmsUrl: string | null): string[] {
  const origins = ['https://mayobebros.com', 'https://www.mayobebros.com'];
  try {
    if (cmsUrl) origins.push(new URL(cmsUrl).origin);
  } catch {
    /* no valid address: the website only */
  }
  return [...new Set(origins)];
}

const closes = (at: number) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Dar_es_Salaam', weekday: 'short', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);

export function shareAddress(way: ShareWay, link: string, expiresAt: number, origins: readonly string[]): string | null {
  let u: URL;
  try {
    u = new URL(link);
  } catch {
    return null;
  }
  if (!origins.includes(u.origin) || u.username || u.password || u.search || u.hash || !PAGE.test(u.pathname)) return null;
  const intro = 'Mayobe Bros Admin app for Windows and Linux.';
  const rest = [
    `The link works until ${closes(expiresAt)}, Dar es Salaam time.`,
    'To sign in for the first time you need an invitation key from your Administrator.',
    'If Windows says it protected your PC, press More info, then Run anyway.',
  ];
  const whole = [`${intro} Download it here:`, u.href, '', ...rest];
  const e = encodeURIComponent; // spaces as %20: some mail apps show a plus sign as a plus sign
  if (way === 'whatsapp') return `https://wa.me/?text=${e(whole.join('\n'))}`;
  if (way === 'telegram') return `https://t.me/share/url?url=${e(u.href)}&text=${e([intro, '', ...rest].join('\n'))}`;
  if (way === 'email') return `mailto:?subject=${e('Mayobe Bros Admin app')}&body=${e(whole.join('\r\n'))}`;
  return null;
}

export interface ShareDeps {
  openExternal: (url: string) => Promise<void>;
  origins: readonly string[];
  now?: () => number;
}

/** Answers whether the browser or the email app was asked to open. */
export function createShareLink({ openExternal, origins, now = Date.now }: ShareDeps) {
  let last = -Infinity;
  return async (way: ShareWay, link: string, expiresAt: number): Promise<boolean> => {
    const href = shareAddress(way, link, expiresAt, origins);
    if (!href || now() - last < SHARE_GAP_MS) return false;
    last = now();
    try {
      await openExternal(href);
      return true;
    } catch {
      return false; // no browser or no email app on this computer
    }
  };
}
