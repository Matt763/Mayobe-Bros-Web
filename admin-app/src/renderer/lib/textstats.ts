// The editor's stats strip (spec 5.9): words counted exactly as the build's lint counts them (scripts/lib/validate.mjs
// bodyFacts: the Markdown made into HTML, then plain text), sentences and the reading grade as scripts/lib/lint.mjs
// readability() splits and scores them, paragraphs (the text's <p> blocks), reading time at 200 words a minute, and
// "N of M checks passed" against the build's total (lib/checks.ts CHECK_TOTAL).
import { bodyFacts } from '@site/validate.mjs';
import { readability } from '@site/lint.mjs';
import { CHECK_TOTAL, type CheckResult } from './checks';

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
  // readability()'s own split: a sentence ends at . ! or ? and holds a letter
  const sentences = f.text ? f.text.split(/(?<=[.!?])\s+/).filter((s) => /[a-z]/i.test(s)).length : 0;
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

/** Every error and warning is one failed check (one rule that names several pictures counts once). */
export function checksPassed(r: CheckResult): { passed: number; total: number } {
  const rules = new Set([...r.errors, ...r.warnings].map((m) => m.replace(/^(image with missing\/short alt text|alt text is long).*$/, '$1')));
  return { passed: Math.max(0, CHECK_TOTAL - rules.size), total: CHECK_TOTAL };
}
