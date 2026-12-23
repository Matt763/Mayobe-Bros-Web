// What the solutions email shows in a preview or an owner's test send: this build's own data/solutions.json, else the same list counted from
// content/papers-manifest.json (a build that has not written the file yet). Used by scripts/mail-test.mjs and scripts/tools/email-preview.mjs only;
// the Worker always reads the live file.
import fs from 'node:fs';
import { cleanSolutions, solutionsMailPosts } from '../../worker/src/solutions.js';

const read = (p) => { try { return JSON.parse(fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8')); } catch { return null; } };

function fromManifest() {
  const years = Object.entries(read('content/papers-manifest.json')?.years || {}).map(([key, v]) => {
    const [exam, year] = key.split('-');
    const solutions = (v.subjects || []).flatMap((s) => s.papers || []).filter((p) => p.sol).length;
    return { exam, year: Number(year), solutions, path: `/post/educational/examination-past-papers/necta-${exam}-past-papers-${year}/` };
  }).filter((y) => y.solutions);
  return { years };
}

// { posts: [{ exam, year, solutions, url }], from: which file they came from }
export function solutionsSample(origin) {
  const file = read('data/solutions.json');
  const list = file ? cleanSolutions(file) : null;
  if (list?.error) console.error(`data/solutions.json cannot be used (${list.error}); the sample is counted from content/papers-manifest.json. The Worker would refuse this file.`);
  const real = !!list && !list.error;
  return { posts: solutionsMailPosts(real ? list : fromManifest(), origin), from: real ? 'data/solutions.json' : 'content/papers-manifest.json' };
}
