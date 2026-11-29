// No two pages show the same picture (owner's request, 2026-11-29; the audit found 13 pairs of posts with one identical cover, 24 posts with no picture, labels, sections and pages
// sharing a file). Run:   node --no-warnings --test scripts/tests/pictures.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const sha = (rel) => crypto.createHash('sha1').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex');
const fm = (t) => /^---\n([\s\S]*?)\n---/.exec(t)[1];
const get = (f, k) => ((new RegExp(`^${k}:\\s*(.*)$`, 'm').exec(f)) || [])[1]?.trim() || '';
const posts = fs.readdirSync(path.join(ROOT, 'content/posts')).filter((f) => f.endsWith('.md')).map((f) => ({ slug: f.replace(/\.md$/, ''), f: fm(fs.readFileSync(path.join(ROOT, 'content/posts', f), 'utf8')) })).filter((p) => !/^draft:\s*true/m.test(p.f));

test('every published post has its own picture, and no two posts share one (identical bytes)', () => {
  const none = posts.filter((p) => !get(p.f, 'image')).map((p) => p.slug);
  assert.deepEqual(none, [], 'posts without image: they would show their category photo');
  const by = new Map();
  for (const p of posts) { const img = get(p.f, 'image'); assert.ok(fs.existsSync(path.join(ROOT, img)), `${p.slug}: ${img} exists`); const h = sha(img); (by.get(h) || by.set(h, []).get(h)).push(p.slug); }
  const dup = [...by.values()].filter((v) => v.length > 1);
  assert.deepEqual(dup, [], 'posts with the same picture');
});

test('every post picture has a literal alt text', () => {
  for (const p of posts) {
    assert.ok(get(p.f, 'imageAlt').length >= 20, `${p.slug}: imageAlt`);
    assert.ok(get(p.f, 'imageAlt').length <= 400, `${p.slug}: imageAlt not too long`);
  }
});

test('categories, labels, sections and page heroes do not share a picture file with each other', () => {
  const cats = JSON.parse(fs.readFileSync(path.join(ROOT, 'content/categories.json'), 'utf8'));
  const list = Array.isArray(cats) ? cats : cats.categories;
  const ent = [];
  for (const c of list) { ent.push([`category ${c.slug}`, c.image]); for (const l of c.labels) { if (l.image) ent.push([`label ${c.slug}/${l.slug}`, l.image]); for (const s of l.sections || []) if (s.image) ent.push([`section ${l.slug}/${s.slug}`, s.image]); } }
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'site.config.json'), 'utf8'));
  for (const [k, v] of Object.entries(cfg.pageHeroes || {})) ent.push([`page ${k}`, v]);
  const by = new Map();
  for (const [n, img] of ent) {
    const big = img.replace(/-\d+\.webp$/, '-2560.webp');
    const file = fs.existsSync(path.join(ROOT, big)) ? big : img;
    assert.ok(fs.existsSync(path.join(ROOT, file)), `${n}: ${img} exists`);
    const h = sha(file); (by.get(h) || by.set(h, []).get(h)).push(n);
  }
  const dup = [...by.values()].filter((v) => v.length > 1);
  assert.deepEqual(dup, [], 'entities showing the same file');
});
