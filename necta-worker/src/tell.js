// One email to the owner for each thing worth knowing: new results, a preview that is ready, a stop, results that went live. The row is marked
// before the email leaves and the mark is taken back when it could not be sent. A failure waits longer each time (two minutes to six hours), and
// every attempt for one thing is the same email under the same key, so one that did arrive without our hearing of it does not come twice.
const WORTH = ['ready to preview', 'needs attention', 'live'], REST_MAX = 6 * 3600e3;

export async function tellOwner(env, deps) {
  const c = await env.DB.prepare('SELECT mail_fails, mail_next FROM necta_check WHERE id = 1').first();
  if (!c || c.mail_next > deps.now()) return;
  let { mail_fails: fails } = c;
  const rest = (n, next) => env.DB.prepare('UPDATE necta_check SET mail_fails = ?, mail_next = ? WHERE id = 1').bind(n, next).run();
  /** False when it could not be sent: nothing else is tried this time. */
  const send = async (what, unmark) => {
    try { await deps.tell(what); if (fails) await rest(fails = 0, 0); return true; } catch (e) {
      console.error(`necta: the owner could not be told: ${e.message}`);
      await unmark();
      await rest(fails + 1, deps.now() + Math.min(REST_MAX, 2 ** Math.min(fails + 1, 10) * 60e3));
      return false;
    }
  };
  for (const f of (await env.DB.prepare('SELECT exam, first_at FROM necta_found WHERE told_at IS NULL AND ignored_at IS NULL').all()).results) {
    const r = await env.DB.prepare('UPDATE necta_found SET told_at = ? WHERE exam = ? AND told_at IS NULL').bind(deps.now(), f.exam).run();
    if (r.meta.changes && !await send({ kind: 'found', exam: f.exam, note: '', at: f.first_at }, () => env.DB.prepare('UPDATE necta_found SET told_at = NULL WHERE exam = ?').bind(f.exam).run())) return;
  }
  const run = await env.DB.prepare(`SELECT id, exam, state, note, updated_at, told FROM necta_runs WHERE state IN (${WORTH.map(() => '?').join(', ')}) ORDER BY id DESC LIMIT 1`).bind(...WORTH).first();
  const mark = run && `${run.state}:${run.updated_at}`;
  if (!run || run.told === mark) return;
  const r = await env.DB.prepare('UPDATE necta_runs SET told = ? WHERE id = ? AND told = ?').bind(mark, run.id, run.told).run();
  if (r.meta.changes) await send({ kind: run.state, exam: run.exam, note: run.state === 'needs attention' ? run.note : '', at: run.updated_at }, () => env.DB.prepare('UPDATE necta_runs SET told = ? WHERE id = ? AND told = ?').bind(run.told, run.id, mark).run());
}
