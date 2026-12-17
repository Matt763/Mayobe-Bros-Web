// One audit row: who did what to what. detail is a small plain object (never a secret, code, key or token).
export async function audit(env, actorId, action, target = null, detail = {}) {
  await env.DB.prepare('INSERT INTO audit (at, actor_id, action, target, detail_json) VALUES (?, ?, ?, ?, ?)')
    .bind(Date.now(), actorId ?? null, action, target == null ? null : String(target), JSON.stringify(detail ?? {}))
    .run();
}
