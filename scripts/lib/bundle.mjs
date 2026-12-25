// Many small files in one object, with an index at the front, so one file can be read with two ranged reads. Used by the downloader on
// Cloudflare (raw pages) and by the GitHub job (the prepared result). Layout: 4 bytes length of the index (little endian), the index as JSON
// [[name, offset, length, extra?], ...] with offsets counted from the end of the index, then the files one after another.
const enc = new TextEncoder(), dec = new TextDecoder();

export function pack(entries) {
  let at = 0;
  const head = enc.encode(JSON.stringify(entries.map(({ name, data, extra }) => { const e = [name, at, data.byteLength]; if (extra !== undefined) e.push(extra); at += data.byteLength; return e; })));
  const out = new Uint8Array(4 + head.byteLength + at);
  new DataView(out.buffer).setUint32(0, head.byteLength, true);
  out.set(head, 4);
  let p = 4 + head.byteLength;
  for (const { data } of entries) { out.set(data, p); p += data.byteLength; }
  return out;
}
/** Bytes to read from the start to have the whole index: read 4 bytes first. */
export const indexEnd = (first) => 4 + new DataView(first.buffer, first.byteOffset, 4).getUint32(0, true);
export function readIndex(bytes) {
  const end = indexEnd(bytes);
  if (bytes.byteLength < end) throw new Error('The bundle is cut off');
  return JSON.parse(dec.decode(bytes.subarray(4, end))).map(([name, off, length, extra]) => ({ name, start: end + off, length, extra }));
}
export function unpack(bytes) {
  return readIndex(bytes).map((e) => {
    if (e.start + e.length > bytes.byteLength) throw new Error('The bundle is cut off');
    return { name: e.name, data: bytes.subarray(e.start, e.start + e.length), extra: e.extra };
  });
}
