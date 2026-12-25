<script lang="ts">
  // NECTA Results (THE OWNER ONLY, and only the first website: the menu hides it and the server refuses). Checks NECTA for new exam
  // results, follows the run that prepares the post, shows it, and publishes it after the owner looked at the live preview. The server
  // does all the work (docs: the plan of 2026-12-25); this screen shows its answer and asks. While shown it asks again every 5 s while
  // something works and every 30 s otherwise, never while hidden or locked. The parts of the page are in screens/necta/.
  import { onDestroy, onMount, tick } from 'svelte';
  import { get } from 'svelte/store';
  import { siteCms, safe } from '../lib/cms';
  import { locked, syncState } from '../lib/stores';
  import { createPoller } from '../lib/realtimePoller';
  import { MAX_REPORT, type CallResult } from '../../shared/ipc';
  import { announce, asLinks, asNecta, asPicture, checkLine, errorLine, NECTA_TEXT as T, wentLive, moving, type Links, type NectaState, type Past as PastRun } from '../lib/nectaResults';
  import PageHeader from '../ui/PageHeader.svelte';
  import Card from '../ui/Card.svelte';
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';
  import Loader from '../ui/Loader.svelte';
  import ConfirmDialog from './ConfirmDialog.svelte';
  import Found from './necta/Found.svelte';
  import Working from './necta/Working.svelte';
  import Ready from './necta/Ready.svelte';
  import Past from './necta/Past.svelte';
  // This screen's calls stay with the website it was made on, also the ones made later (lib/cms.ts siteCms).
  const cms = siteCms();

  let s = $state<NectaState | null>(null);
  let loading = $state(true);
  let failed = $state(''); // the page could not be loaded or refreshed
  let problem = $state(''); // the last press was refused
  let problemOf = $state(''); // the exam whose label was refused: its card says why, beside what was typed
  let done = $state(''); // the last press, when nothing on the page shows it
  let heard = $state(''); // for screen readers: only what changed and matters (lib announce)
  let busy = $state('');
  let waiting = $state(false); // the press takes longer than a moment: only then do the buttons look off (no flicker for a quick one)
  let ask = $state<'cancel' | 'discard' | 'publish' | PastRun | null>(null);
  let links: (Links & { of: string }) | null = null; // the private addresses of this result's preview, kept only while the screen is open
  let pictures = $state<Record<'cover' | 'share' | 'label', string | null | false>>({ cover: null, share: null, label: null });
  let celebrated = $state<PastRun | null>(null); // the run that went live while the screen was open
  let main: HTMLDivElement | undefined = $state();
  let gone = false;
  let turn = 0; // goes up with every press: an answer asked for before it is older than what is shown

  const run = $derived(s?.run ?? null);
  const ready = $derived(run?.state === 'ready to preview' && run.result ? run.result : null);
  const checking = $derived(busy === 'necta.check' || !!s?.check.running);
  const live = $derived(run?.state === 'live' && s ? (s.history.find((h) => h.id === run.id) ?? { id: run.id, exam: run.exam, name: run.name, state: 'live', at: run.updatedAt, minutes: 0, schools: run.total, url: null, note: '' }) : celebrated);
  const canStart = $derived(s ? s.found.filter((f) => f.supported || f.label) : []);
  const atCard = $derived(problemOf && s?.found.some((f) => f.exam === problemOf && f.label) ? problemOf : ''); // the card may be gone: then the page says it

  function show(next: NectaState) {
    const words = announce(s, next);
    if (words) heard = words;
    celebrated = wentLive(s, next, celebrated);
    s = next;
    failed = '';
  }

  /** Takes an answer that is the whole state. Answers whether it was one. */
  async function take(r: CallResult, name: string): Promise<boolean> {
    loading = false;
    const next = r.ok ? asNecta(r.data) : null;
    if (next) {
      show(next);
      if (name === 'necta.check' && !(next.check.ok && next.found.length)) heard = checkLine(next); // the person asked, so the answer is read out
      return true;
    }
    if (!r.ok) await syncState(); // a 401 has signed out already
    if (name === 'necta.get') failed = r.ok ? T.loadFailed : errorLine(r, name);
    else problem = r.ok ? T.loadFailed : errorLine(r, name);
    return false;
  }

  const poller = createPoller<{ r: CallResult; turn: number } | null>({
    take: () => true, // no daily limit here
    fetch: async () => {
      if (busy) return null; // a press is on its way: its own answer is newer
      const asked = turn;
      return { r: await safe(() => cms.call('necta.get')), turn: asked };
    },
    apply: (a) => void (a && a.turn === turn && take(a.r, 'necta.get')),
    onStopped: (v) => (resting = v),
    visible: typeof document === 'undefined' || document.visibilityState === 'visible',
    focused: typeof document === 'undefined' || document.hasFocus(),
    locked: get(locked),
    intervalMs: () => (moving(s) ? 5_000 : 30_000),
    unfocusedMs: 30_000, // the owner is often in the browser with the preview
  });
  let resting = false; // half an hour without a touch: the poller stopped, the next touch starts it again
  const onVisibility = () => poller.setVisible(document.visibilityState === 'visible');
  const onFocus = () => poller.setFocused(true);
  const onBlur = () => poller.setFocused(false);
  const onInput = () => (resting ? void poller.refresh() : poller.input());
  const INPUTS = ['pointerdown', 'keydown', 'wheel', 'pointermove'] as const;
  const offLocked = locked.subscribe((l) => poller.setLocked(l));

  onMount(() => {
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    for (const e of INPUTS) window.addEventListener(e, onInput, { passive: true });
    void poller.start();
  });
  onDestroy(() => {
    gone = true;
    links = null;
    poller.destroy();
    offLocked();
    if (typeof document === 'undefined') return;
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('focus', onFocus);
    window.removeEventListener('blur', onBlur);
    for (const e of INPUTS) window.removeEventListener(e, onInput);
  });

  /** One press: one call. A refusal says why and shows how things stand now (the run may have moved on in that very moment). */
  async function press(name: string, params: unknown, body: unknown, use: (r: CallResult) => Promise<boolean>): Promise<void> {
    if (busy) return;
    busy = name;
    turn += 1;
    problem = '';
    problemOf = name === 'necta.addLabel' ? (body as { exam: string }).exam : '';
    done = '';
    const slow = setTimeout(() => {
      if (busy !== name || gone) return;
      waiting = true;
      if (name === 'necta.preview') done = T.preparingPreview;
    }, 300);
    const ok = await use(await safe(() => cms.call(name, params, body)));
    if (!gone && !ok) {
      const now = await safe(() => cms.call('necta.get'));
      const next = now.ok ? asNecta(now.data) : null;
      if (!gone && next) show(next);
    }
    clearTimeout(slow);
    if (gone) return;
    turn += 1;
    busy = '';
    waiting = false;
    await tick();
    // the button that was pressed may be gone: the focus goes to the first card, never to the top of the window
    if (!document.activeElement || document.activeElement === document.body) main?.querySelector<HTMLElement>('h2[tabindex]')?.focus({ preventScroll: true });
    poller.markCalled();
  }
  const act = (name: string, params?: unknown, body?: unknown) => press(name, params ?? {}, body, (r) => (gone ? Promise.resolve(true) : take(r, name)));
  const ofRun = (name: string, body?: unknown) => run && void act(name, { id: run.id }, body);

  /** Opens the preview (or its school page) in the browser. The server gives the addresses; main checks and opens them. */
  async function preview(which: 'url' | 'school') {
    if (!run?.result) return;
    const id = run.id;
    const of = `${id}:${run.result.hash}`;
    // a school page opens with the addresses this screen already has; the preview itself always asks (the server counts it as looked at)
    if (which === 'school' && links && links.of === of && s && links.until > s.now) {
      problem = '';
      done = (await cms.openPreview(links.school).catch(() => false)) ? T.previewOpened : T.previewFailed;
      return;
    }
    await press('necta.preview', { id }, undefined, async (r) => {
      const got = r.ok ? asLinks(r.data) : null;
      if (gone) return true;
      if (!got) {
        done = '';
        problem = r.ok ? T.loadFailed : errorLine(r, 'necta.preview');
        return false;
      }
      links = { ...got, of };
      if (await cms.openPreview(got[which]).catch(() => false)) done = T.previewOpened;
      else {
        done = '';
        problem = T.previewFailed;
      }
      return false; // not the state: it is asked for next (the preview now counts as opened)
    });
  }

  async function report() {
    if (!run) return;
    await press('necta.report', { id: run.id }, undefined, async (r) => {
      const text = r.ok ? (r.data as { text?: unknown } | null)?.text : null;
      if (gone) return true;
      if (typeof text === 'string' && text) {
        const copied = await cms.copyReport(text.slice(0, MAX_REPORT)).then(() => true, () => false);
        if (copied) done = T.reportCopied;
        else problem = T.reportFailed;
      } else problem = r.ok ? T.reportFailed : errorLine(r, 'necta.report');
      return r.ok;
    });
  }

  // The pictures of the result: asked once for each result (another cover makes another result).
  const pictureOf = $derived(ready && run ? `${run.id}:${ready.hash}:${ready.label ? 'label' : ''}` : '');
  $effect(() => {
    const key = pictureOf;
    pictures = { cover: null, share: null, label: null };
    if (!key) return;
    let mine = true;
    const id = Number(key.split(':')[0]);
    for (const which of ['cover', 'share', ...(key.endsWith(':label') ? ['label' as const] : [])] as const) {
      void safe(() => cms.call('necta.picture', { id, which })).then((r) => {
        if (mine && !gone) pictures[which] = (r.ok && asPicture(r.data)) || false;
      });
    }
    return () => (mine = false);
  });

  function yes() {
    const q = ask;
    ask = null;
    if (q === 'cancel' || q === 'discard') ofRun('necta.cancel');
    else if (q === 'publish') ofRun('necta.publish', { hash: run?.result?.hash });
    else if (q) void act('necta.takeOff', { id: q.id });
  }
</script>

<div class="necta" bind:this={main}>
  <PageHeader title={T.title} subtitle={T.subtitle} />
  <p class="visually-hidden" role="status" data-testid="necta-heard">{heard}</p>

  {#if loading}
    <Loader label="Loading" />
  {:else if !s}
    <Card>
      <p class="error" role="alert">{failed}</p>
      <div class="again"><Button aria-disabled={waiting} onclick={() => void act('necta.get')}>Try again</Button></div>
    </Card>
  {:else}
    <Card class="necta-check" data-testid="necta-check">
      <div class="row">
        <p class="line" class:odd={!s.check.ok && s.check.at !== null && !checking} data-testid="necta-line">
          <Icon name={checking ? 'refresh-cw' : s.check.at === null ? 'clock' : s.check.ok ? 'circle-check' : 'circle-alert'} size={18} />
          <span>{checking ? 'Looking at NECTA’s website now.' : checkLine(s)}</span>
        </p>
        <Button class={checking ? 'off' : ''} variant={checking || run || live || canStart.length ? 'secondary' : 'primary'} aria-disabled={waiting || checking} onclick={() => !checking && void act('necta.check')}>{checking ? T.checking : T.check}</Button>
      </div>
      <label class="auto">
        <span class="switch">
          <input type="checkbox" role="switch" checked={s.check.auto} aria-disabled={waiting} aria-describedby="necta-auto-note"
            onclick={(e) => { e.preventDefault(); void act('necta.auto', {}, { on: !s?.check.auto }); }} />
          <span class="track" aria-hidden="true"><span class="knob"></span></span>
        </span>
        <span><span class="auto-name">{T.auto}</span><span class="quiet auto-note" id="necta-auto-note">{T.autoNote}</span></span>
      </label>
    </Card>

    {#if failed || (problem && !atCard)}<p class="error" role="alert" data-testid="necta-problem"><Icon name="circle-alert" size={18} />{(!atCard && problem) || failed}</p>{/if}
    <p class="done" class:empty={!done} role="status" data-testid="necta-done">{done}</p>

    {#if live}
      <Card class="necta-live" data-testid="necta-live">
        <span class="seal" aria-hidden="true"><Icon name="check" size={26} /></span>
        <div>
          <h2 class="necta-title" tabindex="-1">{live.name} is live</h2>
          <p class="quiet live-line">{T.liveText(live.schools)}</p>
          {#if live.url}<p class="view"><a href={live.url} target="_blank" rel="noopener noreferrer">{T.view}<Icon name="external-link" size={16} /></a></p>{/if}
        </div>
      </Card>
    {/if}

    {#if run && ready}
      <Ready {run} result={ready} now={s.now} busy={waiting} publishing={s.publishing} {pictures}
        onPreview={() => void preview('url')} onSchool={() => void preview('school')} onPublish={() => (ask = 'publish')}
        onCover={() => ofRun('necta.cover')} onDiscard={() => (ask = 'discard')} />
    {:else if run && run.state !== 'live'}
      <Working {run} now={s.now} busy={waiting} onPause={() => ofRun('necta.pause')} onResume={() => ofRun('necta.resume')}
        onAccept={() => ofRun('necta.accept', { total: run.total })} onReport={() => void report()} onCancel={() => (ask = 'cancel')} />
    {/if}

    {#each s.found as f (f.exam)}
      <Found found={f} main={!run && canStart.length === 1} blockedBy={run && run.state !== 'live' ? run.name : null} busy={waiting}
        refused={atCard === f.exam ? problem : ''} onCreate={() => void act('necta.start', {}, { exam: f.exam })} onAdd={(texts) => void act('necta.addLabel', {}, { exam: f.exam, ...texts })}
        onIgnore={() => void act('necta.ignore', {}, { exam: f.exam })} />
    {/each}

    <Past history={s.history} ignored={s.ignored} busy={waiting} publishing={s.publishing} onTakeOff={(p) => (ask = p)} onRestore={(f) => void act('necta.restore', {}, { exam: f.exam })} />
  {/if}
</div>

{#if ask === 'cancel' && run?.publish}
  <ConfirmDialog title={T.cancelSentTitle(run.name)} text={T.cancelSentText} confirmLabel={T.cancelSentYes} cancelLabel={T.cancelNo} onConfirm={yes} onCancel={() => (ask = null)} />
{:else if ask === 'cancel' && run}
  <ConfirmDialog title={T.cancelTitle(run.name)} text={T.cancelText} confirmLabel={T.cancelYes} cancelLabel={T.cancelNo} onConfirm={yes} onCancel={() => (ask = null)} />
{:else if ask === 'discard' && run}
  <ConfirmDialog title={T.discardTitle(run.name)} text={T.discardText} confirmLabel={T.discard} cancelLabel={T.discardNo} onConfirm={yes} onCancel={() => (ask = null)} />
{:else if ask === 'publish' && run?.result}
  <ConfirmDialog title={T.publishTitle(run.name)} text={T.publishText(run.result)} confirmLabel={T.publish} cancelLabel={T.publishNo} variant="primary" onConfirm={yes} onCancel={() => (ask = null)} />
{:else if ask && typeof ask === 'object'}
  <ConfirmDialog title={T.takeOffTitle(ask.name)} text={T.takeOffText} confirmLabel={T.takeOff} cancelLabel={T.takeOffNo} onConfirm={yes} onCancel={() => (ask = null)} />
{/if}

<style>
  .necta { display: grid; gap: 1.25rem; max-width: 60rem; }
  .necta > :global(.ph) { margin-bottom: 0.25rem; }
  /* the headings of every card on this page (the shell's own h2 is the small one of a settings page) */
  .necta :global(h2.necta-title), .necta :global(h2.necta-part) { margin: 0 0 0.25rem; font-family: var(--font-display); font-size: 1.5rem; font-weight: 500; line-height: var(--lh-snug); letter-spacing: -0.012em; }
  .necta :global(h2.necta-part) { margin-bottom: 0.75rem; font-size: 1.25rem; }
  .necta :global(h2:focus) { outline: none; }
  /* a button that cannot be used now, with its reason beside it: quiet, and still easy to read */
  .necta :global(.ui-btn.off) { opacity: 1; background: transparent; color: var(--t-text-muted); border-color: var(--t-hairline); box-shadow: none; cursor: not-allowed; }
  .quiet { color: var(--t-text-muted); }
  .row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.75rem 1.5rem; }
  .line { display: flex; gap: 0.625rem; margin: 0; flex: 1 1 20rem; min-width: 0; font-size: var(--fs-section); font-weight: 500; }
  .line > :global(.icon) { margin-top: 0.1875rem; color: var(--t-text-muted); }
  .line.odd > :global(.icon) { color: var(--t-warn); }
  .auto { display: flex; align-items: center; gap: 0.75rem; margin-top: 1rem; padding-top: 1rem; border-top: 1px solid var(--t-hairline); font-size: 0.875rem; cursor: pointer; }
  .auto-name { display: block; font-weight: 500; }
  .auto-note { display: block; }
  .switch { position: relative; flex: none; }
  .switch input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
  .track { display: block; position: relative; width: 2.75rem; height: 1.5rem; border-radius: 999px; border: 1px solid var(--t-border); background: var(--t-surface-strong); }
  .knob { position: absolute; top: 0.1875rem; left: 0.1875rem; width: 1rem; height: 1rem; border-radius: 50%; background: var(--t-text-muted); }
  input:checked + .track { background: var(--t-accent-fill); border-color: var(--t-accent-fill); }
  input:checked + .track .knob { transform: translateX(1.25rem); background: var(--t-accent-text); }
  input:focus-visible + .track { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .error { display: flex; gap: 0.625rem; margin: 0; padding: 0.75rem 1rem; color: var(--t-text); background: var(--t-danger-bg); border: 1px solid var(--t-hairline); border-radius: var(--radius-sm); }
  .error > :global(.icon) { margin-top: 0.1875rem; color: var(--t-danger); }
  .again { margin-top: 1rem; }
  .done { margin: 0; font-size: 0.9375rem; color: var(--t-text-muted); }
  .done.empty { position: absolute; }
  .necta > :global(.necta-live) { display: flex; align-items: center; gap: 1.25rem; }
  .seal { flex: none; display: grid; place-items: center; width: 3.25rem; height: 3.25rem; border-radius: 50%; background: var(--t-ok-bg); color: var(--t-ok); }
  .live-line, .view { margin: 0.125rem 0 0; }
  .view a { display: inline-flex; align-items: center; gap: 0.375rem; font-weight: 500; border-radius: var(--radius-sm); }
  .view a:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  @media (prefers-reduced-motion: no-preference) {
    .knob { transition: transform var(--dur-small) var(--spring); }
    .seal { animation: seal-in var(--dur-page) var(--spring) backwards; }
  }
  @keyframes seal-in { from { transform: scale(0.6); } }
</style>
