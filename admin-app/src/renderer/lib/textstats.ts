// The editor's stats strip (spec 5.9): words counted exactly as the build's lint counts them (scripts/lib/validate.mjs
// bodyFacts: the Markdown made into HTML, then plain text), sentences and the reading grade as scripts/lib/lint.mjs
// readability() splits and scores them, paragraphs (the text's <p> blocks), reading time at 200 words a minute, and
// "N of M checks passed" against the build's total (lib/checks.ts CHECK_TOTAL).
import { bodyFacts } from '@site/validate.mjs';
import { readability, sentencesOf } from '@site/lint.mjs';
import { CHECK_TOTAL, RULES, ruleOf, type CheckResult } from './checks';

export interface TextStats {
  words: number;
  sentences: number;
  paragraphs: number;
  minutes: number;
}

export const WORDS_PER_MINUTE = 200;

function facts(body: string): { text: string; html: string; words: number } {
  if (!body.trim()) return { text: '', html: '', words: 0 };
  const f = bodyFacts(body, false) as { text: string; html: string; words: number };
  return { text: f.text, html: f.html, words: f.words };
}

export function textStats(body: string): TextStats {
  const f = facts(body);
  // readability()'s own split (lint.mjs sentencesOf)
  const sentences = f.text ? (sentencesOf(f.text) as string[]).length : 0;
  const paragraphs = (f.html.match(/<p>[\s\S]*?<\/p>/g) ?? []).filter((p) => p.replace(/<[^>]+>/g, '').trim()).length;
  return { words: f.words, sentences, paragraphs, minutes: Math.max(1, Math.ceil(f.words / WORDS_PER_MINUTE)) };
}

/** The build's reading grade (Flesch-Kincaid, lint.mjs readability), or null for an empty text. */
export function readingGrade(body: string): number | null {
  const f = facts(body);
  if (!f.words) return null;
  const r = readability(f.text) as { grade: number };
  return r.grade;
}

/** Rules, not messages: each failed rule (lib/checks.ts RULES) counts once however many messages it gave. A rule
 * outside the ordinary count (results and past-papers posts) or a message no rule knows adds a check of its own. */
export function checksPassed(r: CheckResult): { passed: number; total: number } {
  const failed = new Set([...r.errors, ...r.warnings].map(ruleOf));
  const counted = new Set(RULES.filter((x) => x.counted !== false).map((x) => x.id));
  const extra = [...failed].filter((id) => !counted.has(id)).length;
  const total = CHECK_TOTAL + extra;
  return { passed: Math.max(0, total - failed.size), total };
}
