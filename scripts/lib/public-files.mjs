// Which files of the repository are the public website, and copying only those into a deploy folder.
// GitHub Pages used to serve the whole repository, so sources (content/*.md, scripts/, workers) were public.
// The deploy workflow now builds the site and uploads only what stageSite() copies.
import fs from 'node:fs';
import path from 'node:path';

// Folders that are sources, tools or private data (matched from the repository root only).
export const EXCLUDED_PREFIXES = [
  'content/', 'scripts/', 'worker/', 'results-worker/', 'papers-worker/', 'cms-worker/', 'necta-worker/', 'admin-app/',
  'docs/', 'results-data/', 'node_modules/', '.github/', '.claude/', '.wrangler/',
];

// Files at the root that are notes, package files or build bookkeeping.
export const EXCLUDED_ROOT_FILES = [
  'CLAUDE.md', 'README.md', 'DEPLOY.md', 'package.json', 'package-lock.json', '.build-manifest.json',
  '.share-cards.json', '.email-images.json', '.gitattributes', '.gitignore',
  // owner email, ids and Worker addresses; only the build and scripts/serve.mjs read it, from disk
  'site.config.json',
];

// relPath: a file path relative to the repository root, with forward slashes.
export function isPublic(relPath) {
  const p = String(relPath).replace(/\\/g, '/').replace(/^\.\//, '');
  if (!p || p.startsWith('/')) return false;
  if (EXCLUDED_ROOT_FILES.includes(p)) return false;
  if (EXCLUDED_PREFIXES.some((x) => p.startsWith(x))) return false;
  const parts = p.split('/');
  // any hidden segment (.admin-token, .env, .playwright-cli/...) stays private; only the .well-known/ folder is served
  return !parts.some((s, i) => s.startsWith('.') && !(s === '.well-known' && i < parts.length - 1));
}

// A folder can be skipped whole when nothing inside it could be public.
function folderIsPrivate(relDir) {
  return !isPublic(`${relDir}/x`);
}

function inside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function stageSite(root, outDir, { commit, builtAt }) {
  const src = path.resolve(root);
  const out = path.resolve(outDir);
  if (inside(src, out)) throw new Error(`The output folder must not hold the site itself: ${outDir}`);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  let files = 0;
  let bytes = 0;
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (full === out || folderIsPrivate(r)) continue;
        walk(full, r);
      } else if (e.isFile() && isPublic(r)) {
        const dest = path.join(out, r);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.cpSync(full, dest, { preserveTimestamps: true });
        files += 1;
        bytes += fs.statSync(full).size;
      }
    }
  };
  walk(src, '');
  fs.writeFileSync(path.join(out, 'build.json'), `${JSON.stringify({ commit, builtAt })}\n`);
  return { files, bytes };
}
