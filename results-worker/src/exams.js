// Exams that came after this program was built (scripts/lib/results-exams.mjs). Their entry in the exam list (registry.json, `label`) says what they
// are called and which known exam they are like; here they join the tables the pages are made from. Exams this program knows are never changed.
import { EXAMS, LEVELS, TEACHERS } from './util.js';
import { PROFILES } from '../../js/results-app.js';
import { READS, isCollege, okName } from '../../scripts/lib/results-exams.mjs';

const added = new Map();
/** The known exam an added one is like ('' for every exam this program knows): the page's script needs to be told. */
export const readsLike = (cat) => added.get(cat) || '';
export function learn(cat, label) {
  if (!/^[a-z]{2,8}$/.test(cat) || !label || !READS.includes(label.reads) || !okName(label.name)) return false;
  if (Object.hasOwn(EXAMS, cat) && !added.has(cat)) return false;
  const CAT = cat.toUpperCase();
  added.set(cat, label.reads);
  EXAMS[cat] = { name: label.name, short: CAT, kind: 'secondary' };
  LEVELS[cat] = isCollege(label.reads) ? TEACHERS(CAT) : { plain: CAT, h1: CAT, tail: `NECTA ${CAT}`, lite: null, sw: null };
  PROFILES[cat] = PROFILES[label.reads];
  return true;
}
