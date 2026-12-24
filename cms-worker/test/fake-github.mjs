// FakeGitHub: an in-memory stand-in for the parts of GitHub the CMS Worker uses (tests and the local dev server).
// Answers through .fetch(url, init), chosen by URL, method and the GraphQL operation name (Head, Tree, Trees, File, Catalog, Commit):
//   POST /app/installations/{id}/access_tokens (needs a JWT), POST /graphql (also Blobs: many files in one query,
//   variables e0, e1, ... answered as f0, f1, ...), GET /repos/{o}/{r}/actions/..., GET /repos/{o}/{r}/compare/{base}...{head}
//   (from the commit history: identical, ahead, behind or diverged),
//   GET /repos/{o}/{r}/contents/{path} (raw media type only),
//   and GET <any site origin>/data/<name>.json, e.g. search.json and tags.json (from the file map key data/<name>.json),
//   and <any site origin>/build.json (file map key build.json; a query string is ignored).
// Every request is recorded in .requests ({ method, url, headers (lower-case), op, body }).
import { createHash } from 'node:crypto';

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

function blobOid(value) {
  const bytes = typeof value === 'string' ? Buffer.from(value, 'utf8') : Buffer.from(value);
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

function decodeAddition(b64) {
  const bytes = Buffer.from(b64, 'base64');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new Uint8Array(bytes);
  }
}

const RUN_STATES = {
  queued: { status: 'queued', conclusion: null },
  in_progress: { status: 'in_progress', conclusion: null },
  success: { status: 'completed', conclusion: 'success' },
  failure: { status: 'completed', conclusion: 'failure' },
};

export class FakeGitHub {
  constructor({ files = new Map(), now = () => Date.now(), branch = 'main' } = {}) {
    this.now = now;
    this.branch = branch;
    this.tokenExpiry = new Map(); // token -> expiry (ms)
    this.requests = [];
    this.commits = [];
    this.tokens = [];
    this.runs = [];
    this.noWorkflow = false; // true: the repository has no .github/workflows/deploy.yml (GitHub answers 404 for its runs)
    this.failNext = null; // a message: the next GraphQL call answers with that (non-stale) error
    this.moveHeadOnCommit = 0; // the next N commits find the head moved (another push landed just before)
    this.onMoveHead = null; // optional: called before such a move, to change files in that other push
    this.snapshots = new Map(); // commit oid -> Map of files
    this.parents = new Map(); // commit oid -> parent commit oid (one line of history)
    this.seq = 0;
    this.salt = createHash('sha1').update(`${Math.random()} ${Date.now()}`).digest('hex'); // commit oids differ per instance
    this.files = new Map(files);
    this.head = this.#newCommitOid();
    this.snapshots.set(this.head, this.files);
  }

  #newCommitOid() {
    this.seq += 1;
    return createHash('sha1').update(`commit ${this.salt} ${this.seq} ${this.head ?? ''}`).digest('hex');
  }

  #advance(nextFiles) {
    this.files = nextFiles;
    const parent = this.head;
    this.head = this.#newCommitOid();
    this.parents.set(this.head, parent);
    this.snapshots.set(this.head, this.files);
    return this.head;
  }

  // Every token issued so far stops working (GitHub answers 401), like a revoked or reinstalled app.
  revokeTokens() {
    this.tokenExpiry.clear();
  }

  // Another push happened: a new head with the same files, or with `changes` applied ({path: text | Uint8Array | null};
  // null deletes the file), as when someone edits a post on GitHub.
  moveHead(changes = {}) {
    const next = new Map(this.files);
    for (const [path, v] of Object.entries(changes)) {
      if (v === null) next.delete(path);
      else next.set(path, v);
    }
    return this.#advance(next);
  }

  // state: 'queued' | 'in_progress' | 'success' | 'failure', or an object with status, conclusion, dates and jobs.
  addRun(sha, state = 'queued') {
    const s = typeof state === 'string' ? RUN_STATES[state] : state;
    const id = 1000 + this.runs.length;
    const created = s.created_at ?? new Date(this.now()).toISOString();
    this.runs.push({
      id,
      head_sha: sha,
      status: s.status,
      conclusion: s.conclusion ?? null,
      created_at: created,
      run_started_at: s.run_started_at ?? created,
      updated_at: s.updated_at ?? created,
      jobs: s.jobs ?? [],
    });
    return id;
  }

  #isAncestor(a, b) {
    for (let c = this.parents.get(b); c; c = this.parents.get(c)) if (c === a) return true;
    return false;
  }

  // GitHub's compare status of head against base.
  #compare(base, head) {
    if (!this.snapshots.has(base) || !this.snapshots.has(head)) return null;
    if (base === head) return 'identical';
    if (this.#isAncestor(base, head)) return 'ahead';
    if (this.#isAncestor(head, base)) return 'behind';
    return 'diverged';
  }

  #resolve(expr) {
    const i = expr.indexOf(':');
    const ref = expr.slice(0, i);
    const path = expr.slice(i + 1).replace(/\/+$/, '');
    const files = ref === this.branch ? this.files : this.snapshots.get(ref);
    if (!files) return null;
    if (files.has(path)) {
      const v = files.get(path);
      const binary = typeof v !== 'string';
      return { oid: blobOid(v), text: binary ? null : v, isBinary: binary };
    }
    const prefix = `${path}/`;
    const entries = new Map();
    for (const [p, v] of files) {
      if (!p.startsWith(prefix)) continue;
      const rest = p.slice(prefix.length);
      const slash = rest.indexOf('/');
      if (slash < 0) entries.set(rest, { name: rest, oid: blobOid(v), type: 'blob' });
      else {
        const name = rest.slice(0, slash);
        if (!entries.has(name)) entries.set(name, { name, oid: createHash('sha1').update(`tree ${prefix}${name}`).digest('hex'), type: 'tree' });
      }
    }
    return entries.size ? { entries: [...entries.values()].sort((a, b) => a.name.localeCompare(b.name)) } : null;
  }

  #tokenOk(h) {
    const m = /^Bearer (.+)$/.exec(h.authorization ?? '');
    return Boolean(m && this.tokens.includes(m[1]) && this.tokenExpiry.get(m[1]) > this.now());
  }

  #graphql(op, vars) {
    if (this.failNext) {
      const message = this.failNext;
      this.failNext = null;
      return json({ data: null, errors: [{ type: 'INTERNAL', message }] });
    }
    const blob = (o) => (o && 'text' in o ? o : null);
    const tree = (o) => (o && o.entries ? o : null);
    if (op === 'Head') return json({ data: { repository: { ref: { target: { oid: this.head } } } } });
    if (op === 'Tree') return json({ data: { repository: { object: tree(this.#resolve(vars.expr)) } } });
    if (op === 'File') return json({ data: { repository: { object: blob(this.#resolve(vars.expr)) } } });
    if (op === 'Catalog') {
      return json({ data: { repository: {
        ref: { target: { oid: this.head } },
        categories: blob(this.#resolve(vars.cat)),
        config: blob(this.#resolve(vars.cfg)),
        posts: tree(this.#resolve(vars.posts)),
        assets: tree(this.#resolve(vars.assets)),
      } } });
    }
    if (op === 'Blobs') {
      const repository = {};
      for (const [k, v] of Object.entries(vars)) {
        const m = /^e(\d+)$/.exec(k);
        if (m) repository[`f${m[1]}`] = blob(this.#resolve(v));
      }
      return json({ data: { repository } });
    }
    // Trees: many folders in one query (variables e0, e1, ... answered as f0, f1, ...), as the pictures library asks
    if (op === 'Trees') {
      const repository = {};
      for (const [k, v] of Object.entries(vars)) {
        const m = /^e(\d+)$/.exec(k);
        if (m) repository[`f${m[1]}`] = tree(this.#resolve(v));
      }
      return json({ data: { repository } });
    }
    if (op === 'Commit') {
      const input = vars.input;
      if (this.moveHeadOnCommit > 0) {
        this.moveHeadOnCommit -= 1;
        if (typeof this.onMoveHead === 'function') this.onMoveHead();
        this.moveHead();
      }
      if (input.expectedHeadOid !== this.head) {
        return json({ data: { createCommitOnBranch: null }, errors: [{
          type: 'STALE_DATA',
          path: ['createCommitOnBranch'],
          locations: [{ line: 2, column: 3 }],
          message: `Expected branch to point to "${input.expectedHeadOid}" but it did not. Pull and try again.`,
        }] });
      }
      this.commits.push(input);
      const next = new Map(this.files);
      for (const a of input.fileChanges?.additions ?? []) next.set(a.path, decodeAddition(a.contents));
      for (const d of input.fileChanges?.deletions ?? []) next.delete(d.path);
      const oid = this.#advance(next);
      return json({ data: { createCommitOnBranch: { commit: { oid } } } });
    }
    return json({ errors: [{ message: `FakeGitHub: unknown operation ${op}` }] }, 400);
  }

  async fetch(url, init = {}) {
    const method = (init.method ?? 'GET').toUpperCase();
    const h = {};
    for (const [k, v] of Object.entries(init.headers ?? {})) h[k.toLowerCase()] = v;
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    const op = body?.query?.match(/^\s*(?:query|mutation)\s+(\w+)/)?.[1];
    this.requests.push({ method, url, headers: h, op, body });
    const u = new URL(url);

    if (u.hostname !== 'api.github.com') {
      const file = u.pathname.slice(1);
      if (method === 'GET' && /^(data\/[a-z-]+|build)\.json$/.test(file) && this.files.has(file)) {
        return new Response(this.files.get(file), { headers: { 'content-type': 'application/json' } });
      }
      return new Response('Not found', { status: 404 });
    }

    const tokenPath = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(u.pathname);
    if (tokenPath && method === 'POST') {
      if (!/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(h.authorization ?? '')) return json({ message: 'A JSON web token could not be decoded' }, 401);
      const token = `ghs_fake_${this.tokens.length + 1}_${createHash('sha1').update(String(Math.random())).digest('hex').slice(0, 12)}`;
      const expires = this.now() + 60 * 60 * 1000;
      this.tokens.push(token);
      this.tokenExpiry.set(token, expires);
      return json({ token, expires_at: new Date(expires).toISOString() }, 201);
    }

    if (!this.#tokenOk(h)) return json({ message: 'Bad credentials' }, 401);

    if (u.pathname === '/graphql' && method === 'POST') return this.#graphql(op, body?.variables ?? {});

    const runs = /^\/repos\/[^/]+\/[^/]+\/actions\/runs$/.exec(u.pathname);
    if (runs && method === 'GET') {
      const sha = u.searchParams.get('head_sha');
      const list = this.runs.filter((r) => !sha || r.head_sha === sha);
      return json({ total_count: list.length, workflow_runs: list.map(({ jobs, ...r }) => r) });
    }
    const jobs = /^\/repos\/[^/]+\/[^/]+\/actions\/runs\/(\d+)\/jobs$/.exec(u.pathname);
    if (jobs && method === 'GET') {
      const run = this.runs.find((r) => r.id === Number(jobs[1]));
      if (!run) return json({ message: 'Not Found' }, 404);
      return json({ total_count: run.jobs.length, jobs: run.jobs });
    }
    const cmp = /^\/repos\/[^/]+\/[^/]+\/compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})$/.exec(u.pathname);
    if (cmp && method === 'GET') {
      const status = this.#compare(cmp[1], cmp[2]);
      return status ? json({ status }) : json({ message: 'Not Found' }, 404);
    }
    // GET /repos/{o}/{r}/contents/{path}?ref= with the raw media type: the file's bytes (what the CMS uses for a file too large
    // for GraphQL, whose Blob.text stops at 512,000 bytes)
    const raw = /^\/repos\/[^/]+\/[^/]+\/contents\/(.+)$/.exec(u.pathname);
    if (raw && method === 'GET') {
      if (!/application\/vnd\.github\.raw/.test(h.accept ?? '')) return json({ message: 'FakeGitHub: only the raw media type is answered' }, 415);
      const ref = u.searchParams.get('ref') ?? this.branch;
      const files = ref === this.branch ? this.files : this.snapshots.get(ref);
      const path = decodeURIComponent(raw[1]);
      if (!files || !files.has(path)) return json({ message: 'Not Found' }, 404);
      return new Response(files.get(path), { headers: { 'content-type': 'application/vnd.github.raw+json; charset=utf-8' } });
    }
    const wf = /^\/repos\/[^/]+\/[^/]+\/actions\/workflows\/deploy\.yml\/runs$/.exec(u.pathname);
    if (wf && method === 'GET') {
      if (this.noWorkflow) return json({ message: 'Not Found' }, 404);
      const status = u.searchParams.get('status');
      const sha = u.searchParams.get('head_sha');
      const per = Number(u.searchParams.get('per_page') ?? 30);
      let list = [...this.runs].sort((a, b) => b.created_at.localeCompare(a.created_at));
      if (status === 'success') list = list.filter((r) => r.conclusion === 'success');
      if (sha) list = list.filter((r) => r.head_sha === sha);
      list = list.slice(0, per);
      return json({ total_count: list.length, workflow_runs: list.map(({ jobs: _j, ...r }) => r) });
    }
    return json({ message: 'Not Found' }, 404);
  }
}
