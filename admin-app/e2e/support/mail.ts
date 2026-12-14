// Reads the dev server's outbox (cms-worker/dev.mjs: <devdir>/outbox.jsonl, one JSON line {to, subject, text, at}).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from '@playwright/test';

type Mail = { to: string; subject: string; text: string; at: number };
// the code line of a sign-in email: "K7P 3M" (the code alphabet has no 0, O, 1, I or L)
const CODE_LINE = /^ *([23456789A-HJKMNP-Z]{3}) ([23456789A-HJKMNP-Z]{2}) *$/m;

export const outboxOf = (devDir = join(process.env.E2E_DIR!, 'cms')) => join(devDir, 'outbox.jsonl');

/** The sign-in code emails sent to `to`, oldest first. */
export function codeMails(to: string, file = outboxOf()): { code: string; at: number }[] {
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const out: { code: string; at: number }[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const m = JSON.parse(line) as Mail;
    const c = m.to === to ? CODE_LINE.exec(m.text) : null;
    if (c) out.push({ code: c[1] + c[2], at: m.at });
  }
  return out;
}

/** The temporary passwords emailed to `to`, oldest first (a test only: the 12 characters on a line of their own). */
export function tempMails(to: string, file = outboxOf()): string[] {
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const m = JSON.parse(line) as Mail;
    if (m.to !== to || !/temporary password/i.test(m.subject)) continue;
    const t = /^ *(\S{12}) *$/m.exec(m.text);
    if (t) out.push(t[1]);
  }
  return out;
}

/** Waits for a code email newer than the first `seen` ones and answers its code. */
export async function nextCode(to: string, seen: number, file = outboxOf()): Promise<string> {
  await expect.poll(() => codeMails(to, file).length, { timeout: 15_000 }).toBeGreaterThan(seen);
  return codeMails(to, file).at(-1)!.code;
}
