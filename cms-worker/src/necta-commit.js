// The website's side of publishing one NECTA exam: ONE commit on the newest main, limited to a closed list of files, and the same backwards for
// "Take off the site". Asked for by the publisher (necta-publish/) over the service binding, never by the app. Both can be repeated without harm:
// when main already is as it should be, nothing is committed and the head is the answer. Never a forced push: a head that moved means the small
// JSON changes are made again on the new one.
import { gh, ghFetch, HeadMoved, nowMs } from './github.js';
import { audit } from './audit.js';
import { b64, textAddition, message, withDraftTrue } from './publish.js';
import { keySpan } from './guards.js';
import { parseFrontMatter } from '../../scripts/lib/frontmatter.mjs';
import { labelFiles, onlyNew, siteFiles } from '../../scripts/lib/results-checks.mjs';
import { addExam, addSection, CATEGORIES_FILE, EXAMS_FILE, heroRow, labelCard, onlyExam, onlySection } from '../../scripts/lib/results-exams.mjs';
import { fileOf, resultOf } from '../../necta-worker/src/result.js';
import { getRun, labelOf } from '../../necta-worker/src/state.js';

const CONFIG = 'site.config.json', DOC = 'docs/image-sources.md', MANIFEST = 'content/results-manifest.json';
const TRIES = 5;
const utf8 = (b) => new TextDecoder('utf-8', { fatal: true }).decode(b);
const slugOf = (exam) => `necta-${exam.replace('-', '-results-')}`;
const jsonKeys = (exam, label) => ({ '.share-cards.json': [[`post-${slugOf(exam)}`, ...(label ? [labelCard(label.cat)] : [])], 'cards'], '.email-images.json': [[`post:${slugOf(exam)}`], 'images'], [MANIFEST]: [[exam], ''] });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));

// ---------- the small changes ----------

/** Where resultsData.datasets sits in the text of site.config.json. */
function datasetsSpan(text) {
  const outer = keySpan(text, 'resultsData'), inner = outer && keySpan(text.slice(outer.start, outer.end), 'datasets');
  if (!inner) throw new Error('site.config.json has no list of exams');
  return { start: outer.start + inner.start, end: outer.start + inner.end };
}
const datasets = (text) => JSON.parse(text).resultsData.datasets;
export function addDataset(text, exam, entry) {
  if (!/^https:\/\/[a-z.]+\.necta\.go\.tz\/[\w./-]*$/.test(entry?.official ?? '') || Object.keys(entry).join() !== 'official') throw new Error('The entry of the exam is not what it should be');
  if (datasets(text)[exam]) return text;
  const { end } = datasetsSpan(text), close = text.lastIndexOf('\n', end - 1);
  return `${text.slice(0, close).replace(/\s*$/, '')},\n      ${JSON.stringify(exam)}: { "official": ${JSON.stringify(entry.official)} }${text.slice(close)}`;
}
export function dropDataset(text, exam) {
  if (!datasets(text)[exam]) return text;
  const { start, end } = datasetsSpan(text), block = text.slice(start, end), line = new RegExp(`\\n[ \\t]*"${exam}": \\{[^{}\\n]*\\}(,?)(?=\\n)`), m = line.exec(block);
  if (!m) throw new Error('The entry of the exam could not be taken out');
  let next = block.slice(0, m.index) + block.slice(m.index + m[0].length);
  if (!m[1]) next = next.replace(/,(\s*\})$/, '$1'); // it was the last one
  return text.slice(0, start) + next + text.slice(end);
}
/** The lines about this exam's cover, added to the end when they are not there yet. */
export function addCover(doc, made, exam, label = null) {
  const row = new RegExp(`^\\| ${exam.replace('-', ' ')} \\| [\\w -]+ \\| [\\w -]+ \\(\\d{4}-\\d\\d-\\d\\d\\) \\|$`), line = made.split('\n').filter((l) => row.test(l)).pop();
  if (!line) throw new Error('The cover is missing from the list of pictures');
  if (doc.split('\n').includes(line)) return doc;
  return `${doc.replace(/\s*$/, '\n')}\n<!-- cover added by NECTA Results: drawn in code, NECTA logo (owner's exception) -->\n${line}\n${label && !doc.includes(heroRow(label.cat)) ? `\n${heroRow(label.cat)}\n` : ''}`;
}
function dropKey(text, key) {
  const o = JSON.parse(text);
  if (!(key in o)) return text;
  delete o[key];
  return JSON.stringify(o, null, /^\{\r?\n( +)/.exec(text)?.[1].length ?? 1) + (text.endsWith('\n') ? '\n' : '');
}

// ---------- the last look before a commit ----------

/** `before`: the texts of the shared files on the head. Refuses every path and every change that is not this exam's. `label`: the one label this run may add. */
export function guardNecta(exam, additions, before, label = null) {
  const { left } = siteFiles(exam, additions.map((a) => a.path), !!label);
  if (left.length || new Set(additions.map((a) => a.path)).size !== additions.length) throw new Error(`blocked: ${left[0]}`);
  for (const { path, contents } of additions) {
    const bytes = Uint8Array.from(atob(contents), (c) => c.charCodeAt(0)), bad = new Error(`blocked: ${path}`);
    if (!bytes.length || bytes.length > 400e3) throw bad;
    if (path.endsWith('.jpg')) { if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw bad; continue; }
    if (path.endsWith('.webp')) { if (utf8(bytes.slice(0, 4)) !== 'RIFF' || utf8(bytes.slice(8, 12)) !== 'WEBP') throw bad; continue; }
    const text = utf8(bytes);
    if (path === CONFIG) {
      const a = JSON.parse(before[path]), b = JSON.parse(text);
      for (const o of [a, b]) { delete o.resultsData.datasets[exam]; o.resultsData.unavailable = (o.resultsData.unavailable || []).filter((x) => x !== exam); }
      if (!same(a, b)) throw bad;
    } else if (label && path === CATEGORIES_FILE) {
      if (!onlySection(before[path], text, label)) throw bad;
    } else if (label && path === EXAMS_FILE) {
      if (!onlyExam(before[path], text, label)) throw bad;
    } else if (jsonKeys(exam, label)[path]) {
      const [keys, inside] = jsonKeys(exam, label)[path], a = JSON.parse(before[path]), b = JSON.parse(text);
      for (const o of [a, b]) { for (const key of keys) delete (inside ? o[inside] : o)[key]; if (inside) o[inside] = sorted(o[inside]); }
      if (!same(inside ? a : sorted(a), inside ? b : sorted(b))) throw bad;
    } else if (path === DOC) {
      if (!text.startsWith(before[path].replace(/\s*$/, ''))) throw bad;
    } else if (path === `content/posts/${slugOf(exam)}.md`) {
      if (parseFrontMatter(text).data.app === undefined) throw bad;
    } else throw bad;
  }
}

// ---------- the two commits ----------

async function person(env, run) {
  const u = await env.DB.prepare('SELECT id, name, role FROM users WHERE id = ?').bind(run.acted_by ?? run.created_by ?? 0).first();
  return u ?? { id: null, name: 'NECTA Results', role: 'owner' };
}
async function onHead(env, make) {
  const api = gh(env);
  for (let i = 1; ; i++) {
    const head = await api.headOid(), read = async (p) => api.raw(p, head);
    const c = await make(read);
    if (!c) return { oid: head, made: false };
    try { return { oid: await api.commit({ ...c, expectedHeadOid: head }), made: true }; } catch (e) { if (!(e instanceof HeadMoved) || i === TRIES) throw e; }
  }
}
const need = async (read, path) => { const t = await read(path); if (t === null) throw new Error(`${path} is not on the website`); return t; };

/** The post, its pictures and the small shared changes. `{ stop }` = a sentence for the owner: trying again would not help. */
export async function publishCommit(env, { id }) {
  const run = await getRun(env, id), r = run?.state === 'publishing' && run.step === 'post' ? await resultOf(env, run) : null;
  if (!r?.files) throw new Error('This run is not at its commit');
  const { exam } = run, post = `content/posts/${slugOf(exam)}.md`, cat = exam.split('-')[0];
  // the words of a new label come from what the owner sent (necta_labels), never from the prepared files
  const label = run.reads && r.files.some((f) => labelFiles(cat).includes(f)) ? await labelOf(env, cat) : null, shared = jsonKeys(exam, label);
  if (siteFiles(exam, r.files, !!label).left.length || !r.files.includes(post)) throw new Error('The result holds a file that may not be published');
  const made = {};
  for (const f of r.files) { made[f] = await fileOf(env, run, 'files', f); if (!made[f]) throw new Error(`${f} is missing from the result`); }
  const text = utf8(made[post]), title = parseFrontMatter(text).data.title, user = await person(env, run);
  let stop = null;
  const done = await onHead(env, async (read) => {
    const now = await read(post), config = await need(read, CONFIG);
    if (now === text && datasets(config)[exam]) return null; // committed before, and only the note of it was lost
    if (now !== null && now !== text && parseFrontMatter(now).data.draft !== true) { stop = `A post for ${exam.toUpperCase().replace('-', ' ')} is already on the website.`; return null; }
    const before = { [CONFIG]: config }, additions = [];
    for (const f of r.files) {
      if (f === CONFIG) {
        additions.push([f, addDataset(config, exam, datasets(utf8(made[f]))[exam])]);
        const un = JSON.parse(config).resultsData.unavailable || [];
        if (un.includes(exam)) additions[additions.length - 1][1] = additions.at(-1)[1].replace(/"unavailable": \[[^\]]*\]/, `"unavailable": [${un.filter((x) => x !== exam).map((x) => JSON.stringify(x)).join(', ')}]`);
      } else if (f === DOC) { before[f] = await need(read, f); additions.push([f, addCover(before[f], utf8(made[f]), exam, label)]); }
      else if (label && f === CATEGORIES_FILE) { before[f] = await need(read, f); additions.push([f, addSection(before[f], label)]); }
      else if (label && f === EXAMS_FILE) { before[f] = await need(read, f); additions.push([f, addExam(before[f], label)]); }
      else if (shared[f]) { before[f] = await need(read, f); additions.push([f, onlyNew(before[f], utf8(made[f]), ...shared[f])]); }
      else additions.push([f, null]);
    }
    const list = additions.filter(([f, t]) => t === null || t !== before[f]).map(([f, t]) => (t === null ? { path: f, contents: b64(made[f]) } : textAddition(f, t)));
    guardNecta(exam, list, before, label);
    return { ...message('Publish', title, user), additions: list, deletions: [] };
  });
  if (stop) return { stop };
  if (done.made) await audit(env, user.id, 'necta.post_published', `post:${slugOf(exam)}`, { commit: done.oid, run: id });
  return { oid: done.oid };
}

/** The post becomes a draft and the exam leaves the website's list. Its pictures stay for the draft. */
export async function takeOffCommit(env, { id }) {
  const run = await getRun(env, id);
  if (run?.state !== 'taking off' || run.step !== 'off-post') throw new Error('This run is not being taken off');
  const { exam } = run, post = `content/posts/${slugOf(exam)}.md`, user = await person(env, run), ours = await fileOf(env, run, 'files', post);
  const done = await onHead(env, async (read) => {
    const [now, config, manifest] = [await read(post), await need(read, CONFIG), await need(read, MANIFEST)];
    // a run that stopped before its commit has nothing here: a post written by somebody else, and the exam's entries, stay as they are
    if (!run.commit_oid && !(ours && now === utf8(ours))) return null;
    const before = { [CONFIG]: config, [MANIFEST]: manifest }, list = [];
    if (now !== null && parseFrontMatter(now).data.draft !== true) { const t = withDraftTrue(now); if (t === null) throw new Error('The post could not be made a draft'); list.push([post, t]); }
    list.push([CONFIG, dropDataset(config, exam)], [MANIFEST, dropKey(manifest, exam)]);
    const additions = list.filter(([f, t]) => t !== before[f]).map(([f, t]) => textAddition(f, t));
    if (!additions.length) return null;
    guardNecta(exam, additions, before);
    return { ...message('Unpublish', `${exam.toUpperCase().replace('-', ' ')} results`, user), additions, deletions: [] };
  });
  if (done.made) await audit(env, user.id, 'necta.post_taken_off', `post:${slugOf(exam)}`, { commit: done.oid, run: id });
  return { oid: done.oid };
}

/** Is this commit on the website? { stage: 'live' | 'waiting' | 'failed' } */
export async function siteStage(env, { oid }) {
  if (!/^[0-9a-f]{40}$/.test(oid)) throw new Error('bad request');
  const res = await ghFetch(env, `${env.SITE_ORIGIN}/build.json?t=${nowMs()}`, { headers: { 'User-Agent': 'mayobe-cms', 'Cache-Control': 'no-cache' }, cache: 'no-store' });
  const live = res.ok ? (await res.json()).commit : null;
  if (live === oid) return { stage: 'live' };
  const api = gh(env);
  if (/^[0-9a-f]{40}$/.test(live ?? '') && ['ahead', 'identical'].includes((await api.compare(oid, live)).status)) return { stage: 'live' };
  const run = (await api.runsFor(oid)).runs.sort((a, b) => b.id - a.id)[0];
  return { stage: run?.status === 'completed' && !['success', 'cancelled'].includes(run.conclusion) ? 'failed' : 'waiting' };
}
