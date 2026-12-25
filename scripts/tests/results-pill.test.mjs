// The exam's name above the title is ONE pill: a long name is two near equal lines inside it on phones, and one line where there is room.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pillLines } from '../../js/results-app.js';
import { EXAMS } from '../../results-worker/src/util.js';

test('a long name is cut once, between words, into the two most equal lines', () => {
  assert.deepEqual(pillLines('Grade A Teachers Certificate Examination'), ['Grade A Teachers', 'Certificate Examination']);
  assert.deepEqual(pillLines('Certificate of Secondary Education Examination 2026'), ['Certificate of Secondary', 'Education Examination 2026']);
  assert.deepEqual(pillLines('GATCE 2026 examination results'), ['GATCE 2026 examination results']);
  assert.deepEqual(pillLines(''), ['']);
  for (const { name } of Object.values(EXAMS)) for (const t of [name, `${name} 2026`]) { const l = pillLines(t); assert.equal(l.join(' '), t); assert.ok(l.length <= 2); }
});
test('every place that draws the pill uses the same lines, and no pill is drawn for each line', () => {
  for (const f of ['scripts/lib/results-app.mjs', 'results-worker/src/render.js', 'js/results-app.js']) assert.match(fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8'), /pillLines\(/, f);
  assert.doesNotMatch(fs.readFileSync(new URL('../../css/results.css', import.meta.url), 'utf8'), /\.rs-eyebrow-t \{[^}]*box-decoration-break: clone/);
});
