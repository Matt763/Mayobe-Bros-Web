// Reading a prepared result from the private bucket (runs/<id>/out/<job>/): the bundles are never read whole, only their index and the one file.
import { readIndex, indexEnd } from '../../scripts/lib/bundle.mjs';

const memo = new Map(); // the index of a bundle never changes under its name
export async function indexOf(env, key) {
  if (memo.has(key)) return memo.get(key);
  const first = await env.WORK.get(key, { range: { offset: 0, length: 4 } });
  if (!first) return null;
  const end = indexEnd(new Uint8Array(await first.arrayBuffer()));
  const head = await env.WORK.get(key, { range: { offset: 0, length: end } });
  const index = new Map(readIndex(new Uint8Array(await head.arrayBuffer())).map((e) => [e.name, e]));
  if (memo.size >= 6) memo.delete(memo.keys().next().value);
  memo.set(key, index);
  return index;
}
/** A file's bytes from the bundles <name>-0.bin, <name>-1.bin …, or null. */
export async function fileOf(env, run, bundle, name) {
  for (let n = 0; n < 200; n++) {
    const key = `runs/${run.id}/out/${run.result}/${bundle}-${n}.bin`, index = await indexOf(env, key);
    if (!index) return null;
    const e = index.get(name);
    if (!e) continue;
    if (!e.length) return new Uint8Array(0);
    const o = await env.WORK.get(key, { range: { offset: e.start, length: e.length } });
    return o ? new Uint8Array(await o.arrayBuffer()) : null;
  }
  return null;
}
export async function resultOf(env, run) {
  if (!run?.result) return null;
  const o = await env.WORK.get(`runs/${run.id}/out/${run.result}/result.json`);
  return o ? JSON.parse(await o.text()) : null;
}
