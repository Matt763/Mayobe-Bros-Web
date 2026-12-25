// The proof of Phase 2, offline: the downloader is killed at every request and at every write, and always finishes (see necta-worker/).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../../necta-worker/src/state.js';
import { rawFiles } from '../../necta-worker/src/download.js';
import { setup, drive, start, killAt, twice } from '../../necta-worker/dev/world.mjs';

test('killed at any request and started again, it finishes and asks for no school page twice', async () => {
  for (const after of [0, 1, 2, 3, 40, 41, 42, 77, 100, 101]) {
    const x = setup();
    const id = await start(x);
    const again = killAt(x, 'fetch', after);
    await assert.rejects(drive(x, id, { holder: 'old' }));
    again();
    await drive(x, id, { holder: 'new' });
    assert.equal((await S.getRun(x.env, id)).state, 'checking', `after ${after}`);
    assert.deepEqual(twice(x.necta), [], `after ${after}`);
  }
});
test('killed at any write to the bucket or the database, it still finishes; only the page on its way may be asked for again', async () => {
  let runs = 0;
  for (const what of ['bucket', 'row']) for (let after = 0; ; after += what === 'bucket' ? 1 : 3) {
    const x = setup();
    const id = await start(x);
    const again = killAt(x, what, after);
    try { await drive(x, id, { holder: 'old' }); break; } catch { /* killed */ }
    again(); runs++;
    await drive(x, id, { holder: 'new' });
    const where = `${what} ${after}`;
    assert.ok(twice(x.necta).length <= 1, `${where}: ${twice(x.necta).length} twice`);
    const run = await S.getRun(x.env, id);
    assert.deepEqual([run.state, run.total, run.done], ['checking', 100, 100], where);
    const names = (await rawFiles(x.env, id)).filter((f) => /^results\//.test(f.name)).map((f) => f.name);
    assert.deepEqual([names.length, new Set(names).size], [100, 100], where);
  }
  assert.ok(runs > 150, `${runs} places`);
});
