// Small HTTP helpers for the CMS Worker. No dependencies.
// The only client is the desktop admin app, never a browser page: no CORS headers are ever sent.

const HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

// Every answer is JSON with the same three headers.
export function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: HEADERS });
}

// 204 with no body (same caching and sniffing headers, no content type).
export function noContent() {
  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
}

// { "error": code } plus an optional short message ("Draft changed.").
export function error(status, code, message) {
  return json(message ? { error: code, message } : { error: code }, status);
}

// Text that came from a person or from the site's own files, made safe to put in an answer: control, format (zero-width,
// bidi, BOM) and line-separator characters become a space, runs of white space one space, and it is cut to `max` characters.
export function safeText(s, max = 300) {
  const t = String(s ?? '').replace(/[\p{Cc}\p{Cf}\u2028\u2029\s]+/gu, ' ').trim();
  return [...t].length > max ? `${[...t].slice(0, max - 1).join('')}\u2026` : t;
}

// A JSON route takes application/json only (a charset or capitals are fine): any other type, or none, is 415. THROWS a Response.
export function requireJsonType(request) {
  const type = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') throw error(415, 'unsupported_media_type');
}

// Reads a JSON object body of at most maxBytes bytes. On a problem it THROWS a ready Response
// (413 too_large, 400 bad_json); the router returns a thrown Response as the answer.
// The size is checked twice: the announced Content-Length (refused before reading) and the bytes really read
// (a missing or lying Content-Length cannot get a bigger body through).
export async function readJson(request, maxBytes) {
  requireJsonType(request);
  const bytes = await readBytes(request, maxBytes);
  let value;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw error(400, 'bad_json');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw error(400, 'bad_json');
  return value;
}

// The raw body (Uint8Array) of at most maxBytes bytes; THROWS 413 too_large like readJson.
export async function readBytes(request, maxBytes) {
  const announced = Number(request.headers.get('content-length'));
  if (Number.isFinite(announced) && announced > maxBytes) throw error(413, 'too_large');
  const chunks = [];
  let size = 0;
  if (request.body) {
    const reader = request.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        reader.cancel().catch(() => {});
        throw error(413, 'too_large');
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { bytes.set(c, at); at += c.byteLength; }
  return bytes;
}

// table: [[method, RegExp on the path, handler(request, match)], ...]. The first row whose path matches and whose method fits wins.
// A path that matches only under another method is 405; no match at all is 404. A thrown Response is returned as the answer.
export async function route(table, request, ...rest) {
  const path = new URL(request.url).pathname;
  let pathMatched = false;
  for (const [method, re, handler] of table) {
    const m = path.match(re);
    if (!m) continue;
    pathMatched = true;
    if (method !== request.method) continue;
    try {
      return await handler(request, m, ...rest);
    } catch (e) {
      if (e instanceof Response) return e;
      throw e;
    }
  }
  return pathMatched ? error(405, 'method_not_allowed') : error(404, 'not_found');
}
