// A picture dropped or pasted onto the cover (spec 5.9). Only the File's bytes are used (File.arrayBuffer), never a
// path, and they pass the very same checks as a photo picked through the open dialog (shared/photo.ts: JPEG, PNG or
// WebP by magic bytes, at most 10 MB, at most 8000 px a side). The picker then makes it to the site's rules (WebP,
// 1400 px, 250 KB) and uploads it through the same media.put route.
import type { PhotoPick } from '../../shared/ipc';
import { checkPhoto, MAX_PHOTO_PICK } from '../../shared/photo';

type FileLike = { name: string; size: number; arrayBuffer: () => Promise<ArrayBuffer> };

/** The photo checks for a dropped or pasted file. A file past the limit is never read. */
export async function photoFromFile(file: FileLike): Promise<Exclude<PhotoPick, null>> {
  if (file.size > MAX_PHOTO_PICK) return checkPhoto(file.name, null, file.size);
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return { error: 'not_image' };
  }
  return checkPhoto(file.name, bytes);
}

/** The first file of a drop or paste, or null when it holds none (text, a link). */
export function fileOf(dt: { files: FileList | ArrayLike<File> } | null | undefined): File | null {
  return dt && dt.files.length ? dt.files[0] : null;
}

/** True while files (not text or a link) are being dragged. */
export function isFileDrag(dt: { types: ArrayLike<string> } | null | undefined): boolean {
  return !!dt && Array.from(dt.types).includes('Files');
}
