// "Share app" (screens/ShareApp.svelte): what the server answers about the download page (cms-worker/src/app-share.js), and the
// words of the screen. Pure, so the tests run in Node.
export type Counts = { windows: number; linux: number; total: number };
export type Share = { active: boolean; url: string | null; expiresAt: number | null; by: string | null; link: Counts; all: Counts };

// checked by hand: zod in the page tries eval, which the app's content rules refuse
const LINK = /^https?:\/\/[^\s/]+\/get-app\/[a-z0-9]{10}$/;
const whole = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
function counts(v: unknown): Counts | null {
  const { windows, linux, total } = obj(v);
  return whole(windows) && whole(linux) && whole(total) ? { windows, linux, total } : null;
}

export function asShare(data: unknown): Share | null {
  const { active, url, expiresAt, by, link, all } = obj(data);
  const a = counts(link);
  const b = counts(all);
  if (typeof active !== 'boolean' || !a || !b) return null;
  if (!(url === null || (typeof url === 'string' && url.length <= 300 && LINK.test(url)))) return null;
  if (!(expiresAt === null || whole(expiresAt)) || !(by === null || (typeof by === 'string' && by.length <= 200))) return null;
  if (active && (url === null || expiresAt === null)) return null;
  return { active, url, expiresAt, by, link: a, all: b };
}

export function timeLeft(expiresAt: number, now: number): string {
  const min = Math.floor((expiresAt - now) / 60_000);
  if (min < 1) return 'less than a minute';
  const h = Math.floor(min / 60);
  const m = min % 60;
  return [h ? `${h} h` : '', m ? `${m} min` : ''].filter(Boolean).join(' ');
}

export function countsText(c: Counts): string {
  if (!c.total) return 'No downloads yet';
  return `${c.total} ${c.total === 1 ? 'download' : 'downloads'}: ${c.windows} Windows, ${c.linux} Linux`;
}

export const SHARE_TEXT = Object.freeze({
  title: 'Share app',
  subtitle: 'Give your staff the admin app for Windows or Linux.',
  offTitle: 'The download page is switched off',
  offText: 'Share app opens it for 24 hours on a new private link. Send that link to your staff.',
  openButton: 'Share app',
  onTitle: 'The download page is open',
  linkLabel: 'Link to send',
  copy: 'Copy link',
  copied: 'Link copied.',
  copyFailed: 'Could not copy. Select the link and copy it.',
  sendWith: 'Send the link with',
  stop: 'Turn off now',
  stopTitle: 'Turn off the download page?',
  stopText: 'The link stops working at once, for everyone who has it.',
  downloads: 'Downloads',
  thisLink: 'Latest link',
  allLinks: 'All links',
  about: 'A download is counted when someone presses a button on the page, once for each browser. It does not show whether the install finished.',
  invite: 'New staff also need an invitation key before they can sign in.',
  notYet: 'Sharing is not available yet. The server needs its update.',
  forbidden: 'Only the owner and an Administrator can share the app.',
  slow: 'Too many tries. Try again in a few minutes.',
  failed: 'Could not reach the server. Try again.',
});

/** The buttons beside the link, and what the screen says after a press. */
export const WAYS = [
  { way: 'whatsapp', label: 'WhatsApp', opened: 'WhatsApp opens in your browser. Pick who gets the link there.', failed: 'Could not open WhatsApp. Copy the link and send it yourself.' },
  { way: 'telegram', label: 'Telegram', opened: 'Telegram opens in your browser. Pick who gets the link there.', failed: 'Could not open Telegram. Copy the link and send it yourself.' },
  { way: 'email', label: 'Email', opened: 'Your email app opens with the message written.', failed: 'Could not open an email app. Copy the link and send it yourself.' },
] as const;

export function shareMessage(r: { status: number; error: string }): string {
  if (r.status === 404) return SHARE_TEXT.notYet;
  if (r.status === 403) return SHARE_TEXT.forbidden;
  if (r.status === 429) return SHARE_TEXT.slow;
  return SHARE_TEXT.failed;
}
