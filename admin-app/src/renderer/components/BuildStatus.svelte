<script lang="ts">
  // The site's build after a publish, unpublish or delete: the four steps (Saving to GitHub... Building... Putting it
  // live... Live) with "about N minutes" (the server's estimate from recent builds, or a fixed 2-minute build when it
  // has none), read from GET /v1/status/:oid every 5 s. A publish is remembered for this person (lib/lastPublish.ts):
  // a failed build raises the alert (Dashboard's Needs you, the bell); going live clears it. Stops at live or failed, and after 15 minutes ("Check again"
  // starts another 15). Each step says its state in words; the step under way is announced once in a live region.
  import { onMount, onDestroy } from 'svelte';
  import { get } from 'svelte/store';
  import { cms, safe } from '../lib/cms';
  import { me } from '../lib/stores';
  import { rememberPublish, readLastPublish, clearLastPublish, failedAlert, publishAlert } from '../lib/lastPublish';
  import Button from '../ui/Button.svelte';
  import Loader from '../ui/Loader.svelte';
  import { STEPS, PUBLISH_TEXT, POLL_MS, GIVE_UP_MS, stepStates, stageLine, etaText, asStatus, type Stage, type StepState } from '../lib/publish';

  let {
    commit,
    title,
    kind = 'publish',
    slug = null,
    url = null,
  }: {
    commit: string;
    title: string;
    kind?: 'publish' | 'unpublish' | 'delete' | 'profile' | 'site' | 'page';
    /** The post's slug: the server then answers the page address once it is live. */
    slug?: string | null;
    /** The post's address on the site (publish only). */
    url?: string | null;
  } = $props();

  const HEADING = { publish: 'Publishing', unpublish: 'Unpublishing', delete: 'Deleting', profile: 'Updating', site: 'Updating', page: 'Updating' } as const;
  const WORD: Record<StepState, string> = { done: 'Done', now: 'Now', waiting: 'Waiting', failed: 'Failed' };

  const started = Date.now();
  let stage = $state<Stage>('queued');
  let last = $state<Stage>('queued');
  let eta = $state<number | null>(null);
  let failedStep = $state('');
  let noBuild = $state(false);
  let liveUrl = $state<string | null>(null);
  let gaveUp = $state(false);
  let readError = $state(false);
  let now = $state(Date.now());
  let timer: ReturnType<typeof setTimeout> | null = null;
  let windowStart = Date.now();
  let stopped = false;

  const states = $derived(stepStates(stage, last));
  const finished = $derived(stage === 'live' || stage === 'failed');
  const viewUrl = $derived(kind === 'publish' ? liveUrl ?? url : (kind === 'profile' || kind === 'site' || kind === 'page') ? url : null);
  const line = $derived(stage === 'failed' && noBuild ? PUBLISH_TEXT.noBuild : gaveUp && !finished ? PUBLISH_TEXT.tooLong : stageLine(stage));

  async function poll() {
    timer = null;
    if (stopped) return;
    const params: Record<string, string> = { oid: commit };
    if (slug && kind === 'publish') params.slug = slug;
    const r = await safe(() => cms.call('status', params));
    if (stopped) return;
    now = Date.now();
    const s = r.ok ? asStatus(r.data) : null;
    readError = !s;
    if (s) {
      if (s.stage !== 'failed') last = s.stage;
      stage = s.stage;
      eta = s.etaSeconds;
      failedStep = s.failedStep ?? '';
      noBuild = s.noBuild === true;
      if (s.url) liveUrl = s.url;
      if (s.stage === 'live' || s.stage === 'failed') {
        settle(s);
        return;
      }
    }
    if (Date.now() - windowStart >= GIVE_UP_MS) {
      gaveUp = true;
      return;
    }
    timer = setTimeout(poll, POLL_MS);
  }

  function checkAgain() {
    gaveUp = false;
    windowStart = Date.now();
    if (timer) clearTimeout(timer);
    void poll();
  }

  /** The end of this publish's build, for the alert: only while it is still this person's last publish. */
  function settle(s: NonNullable<ReturnType<typeof asStatus>>) {
    const id = get(me)?.id;
    if (kind !== 'publish' || id == null) return;
    const last = readLastPublish(id);
    if (!last || last.oid !== commit) return;
    if (s.stage === 'live') {
      clearLastPublish(id);
      publishAlert.set(null);
    } else {
      publishAlert.set(failedAlert(s, last));
    }
  }

  onMount(() => {
    const id = get(me)?.id;
    if (kind === 'publish' && id != null) {
      rememberPublish(id, { oid: commit, title, slug: slug ?? '', at: Date.now() });
      publishAlert.set(null); // a new publish replaces the one that failed
    }
    void poll();
  });
  onDestroy(() => {
    stopped = true;
    if (timer) clearTimeout(timer);
  });
</script>

<section class="build card" aria-labelledby="bs-title" data-testid="build-status" data-stage={stage}>
  <h2 id="bs-title" tabindex="-1">{HEADING[kind]} “{title || 'Untitled post'}”</h2>
  <ol class="steps">
    {#each STEPS as name, i (name)}
      <li class={states[i]} aria-current={states[i] === 'now' ? 'step' : undefined}>
        <span class="dot" aria-hidden="true"></span>
        <span class="name">{name}</span>
        <span class="word">{WORD[states[i]]}</span>
      </li>
    {/each}
  </ol>
  <!-- while it builds and goes live the small logo turns beside the step words (they stay the one status) -->
  <div class="line-row">
    {#if !finished && !gaveUp}<Loader label="" size="sm" inline status={false} />{/if}
    <p class="line" role="status" data-testid="build-line">{line}</p>
  </div>
  {#if !finished && !gaveUp}
    <p class="eta" data-testid="build-eta">Live in {etaText(eta, now - started)}.</p>
  {/if}
  {#if readError && !finished && !gaveUp}<p class="hint">{PUBLISH_TEXT.checkFailed}</p>{/if}
  {#if stage === 'failed' && failedStep && !noBuild}<p class="hint">{PUBLISH_TEXT.failedStep(failedStep)}</p>{/if}
  {#if gaveUp && !finished}
    <div><Button variant="secondary" icon="refresh-cw" onclick={checkAgain}>{PUBLISH_TEXT.checkAgain}</Button></div>
  {/if}
  {#if stage === 'live'}
    {#if viewUrl}
      <p><a class="btn btn-primary" href={viewUrl} target="_blank" rel="noopener noreferrer">{kind === 'profile' ? PUBLISH_TEXT.viewAuthor : kind === 'site' ? PUBLISH_TEXT.viewSite : kind === 'page' ? 'View the page' : PUBLISH_TEXT.view}</a></p>
    {/if}
    <p class="note">{PUBLISH_TEXT.cache}</p>
  {/if}
</section>

<style>
  .build { display: grid; gap: 0.6rem; max-width: 40rem; }
  h2 { margin: 0; font-size: 1.25rem; overflow-wrap: anywhere; }
  .steps { list-style: none; margin: 0.25rem 0; padding: 0; display: grid; gap: 0.45rem; }
  .steps li { display: grid; grid-template-columns: 1rem 1fr auto; align-items: center; gap: 0.6rem; padding: 0.5rem 0.7rem; border-radius: 10px; color: var(--t-text-muted); background: var(--t-surface-strong); border: 1px solid var(--t-hairline); }
  .steps li.now { border-color: color-mix(in srgb, var(--t-accent) 55%, transparent); color: var(--t-text); }
  .dot { width: 0.85rem; height: 0.85rem; border-radius: 50%; border: 2px solid var(--t-border); }
  .name { font-weight: 600; }
  .word { font-size: 0.8125rem; font-weight: 700; }
  .done { color: var(--text-2); }
  .done .dot { background: var(--ok); border-color: var(--ok); }
  .done .word { color: var(--ok); }
  .now { color: var(--text); }
  .now .dot { border-color: var(--t-accent); background: var(--t-accent-soft); }
  .failed { color: var(--err); }
  .failed .dot { background: var(--err); border-color: var(--err); }
  .line-row { display: flex; align-items: center; gap: 0.6rem; min-height: 28px; }
  .line { margin: 0; font-weight: 700; color: var(--text); }
  .eta, .note, .hint { margin: 0; color: var(--text-2); }
  .note { font-size: 0.875rem; }
  @media (prefers-reduced-motion: no-preference) {
    /* the step that starts pops in once (400 ms, transform and opacity), then stays still */
    .now .dot { animation: bs-pop 0.4s ease-out; }
  }
  @keyframes bs-pop { from { opacity: 0.3; transform: scale(0.6); } }
</style>
