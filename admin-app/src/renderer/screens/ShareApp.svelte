<script lang="ts">
  // Share app (owner and admin): opens the admin app's download page for 24 hours, gives the private link to copy or to send
  // with WhatsApp, Telegram or email (main writes the message and opens it, main/shareLink.ts), closes it, and
  // shows how many people pressed a download button. The server does all of it (cms-worker/src/app-share.js). It belongs to the
  // app, not to one website. While shown it asks again every 30 s (the downloads and the time left), never while hidden or locked.
  import { onDestroy, onMount } from 'svelte';
  import { get } from 'svelte/store';
  import { cms, safe } from '../lib/cms';
  import { locked, syncState } from '../lib/stores';
  import { createPoller } from '../lib/realtimePoller';
  import type { CallResult } from '../../shared/ipc';
  import { asShare, countsText, shareMessage, timeLeft, SHARE_TEXT as T, WAYS, type Share } from '../lib/appShare';
  import PageHeader from '../ui/PageHeader.svelte';
  import Card from '../ui/Card.svelte';
  import Button from '../ui/Button.svelte';
  import BrandIcon from '../ui/BrandIcon.svelte';
  import Icon from '../ui/Icon.svelte';
  import Loader from '../ui/Loader.svelte';
  import ConfirmDialog from './ConfirmDialog.svelte';

  let share = $state<Share | null>(null);
  let loading = $state(true);
  let error = $state('');
  let status = $state('');
  let busy = $state(false);
  let asking = $state(false);
  let now = $state(Date.now());
  let linkField = $state<HTMLInputElement>();

  async function take(r: CallResult) {
    loading = false;
    now = Date.now();
    const next = r.ok ? asShare(r.data) : null;
    if (next) {
      share = next;
      error = '';
      return;
    }
    if (!r.ok) await syncState(); // a 401 has signed out already
    error = r.ok ? T.failed : shareMessage(r);
  }

  const poller = createPoller<CallResult | null>({
    take: () => true, // no daily limit here; "false" would stop the updates for good
    fetch: async () => (busy ? null : safe(() => cms.call('share.get'))), // a press is on its way: its own answer is newer
    apply: (r) => void (r && !busy && take(r)),
    visible: typeof document === 'undefined' || document.visibilityState === 'visible',
    focused: typeof document === 'undefined' || document.hasFocus(),
    locked: get(locked),
    intervalMs: 30_000,
  });
  const onVisibility = () => poller.setVisible(document.visibilityState === 'visible');
  const onFocus = () => poller.setFocused(true);
  const onBlur = () => poller.setFocused(false);
  const onInput = () => poller.input();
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
    poller.destroy();
    offLocked();
    if (typeof document === 'undefined') return;
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('focus', onFocus);
    window.removeEventListener('blur', onBlur);
    for (const e of INPUTS) window.removeEventListener(e, onInput);
  });

  async function change(ask: () => Promise<CallResult>) {
    if (busy) return;
    busy = true;
    status = '';
    await take(await safe(ask));
    busy = false;
  }
  const open = () => change(() => cms.call('share.start'));
  const close = () => change(() => cms.call('share.stop'));

  async function copy() {
    if (!share?.url) return;
    try {
      await cms.copyText(share.url);
      status = T.copied;
    } catch {
      status = T.copyFailed;
      linkField?.select();
    }
  }

  async function send(w: (typeof WAYS)[number]) {
    if (!share?.url || !share.expiresAt) return;
    const opened = await cms.shareLink(w.way, share.url, share.expiresAt).catch(() => false);
    status = opened ? w.opened : w.failed;
  }
</script>

<div class="share">
  <PageHeader title={T.title} subtitle={T.subtitle} />

  {#if loading}
    <Loader label="Loading" />
  {:else}
    {#if error}<p class="error" role="alert" data-testid="share-error">{error}</p>{/if}
    {#if share}
      <Card data-testid="share-card">
        {#if share.active && share.url && share.expiresAt}
          <h2>{T.onTitle}</h2>
          <p class="quiet" data-testid="share-left">Closes in {timeLeft(share.expiresAt, now)}.{share.by ? ` Opened by ${share.by}.` : ''}</p>
          <label for="share-link">{T.linkLabel}</label>
          <div class="linkrow">
            <input id="share-link" bind:this={linkField} readonly value={share.url} data-testid="share-link" onfocus={(e) => e.currentTarget.select()} />
            <Button variant="primary" icon="copy" data-testid="share-copy" onclick={() => void copy()}>{T.copy}</Button>
          </div>
          <div class="ways" role="group" aria-labelledby="share-ways">
            <p id="share-ways">{T.sendWith}</p>
            {#each WAYS as w (w.way)}
              <span class="way"><Button variant="secondary" data-testid="share-{w.way}" onclick={() => void send(w)}>
                <span class="mark">{#if w.way === 'email'}<Icon name="mail" size={20} />{:else}<BrandIcon name={w.way} />{/if}{w.label}</span>
              </Button></span>
            {/each}
          </div>
          <div class="actions">
            <Button variant="secondary" data-testid="share-stop" aria-disabled={busy} onclick={() => (asking = true)}>{T.stop}</Button>
            <p class="status" role="status" data-testid="share-status">{status}</p>
          </div>
        {:else}
          <h2>{T.offTitle}</h2>
          <p class="quiet">{T.offText}</p>
          <div class="actions">
            <Button variant="primary" icon="share-2" data-testid="share-open" aria-disabled={busy} onclick={() => void open()}>{T.openButton}</Button>
          </div>
        {/if}
      </Card>

      <Card data-testid="share-downloads">
        <h2>{T.downloads}</h2>
        <dl>
          <div><dt>{T.thisLink}</dt><dd data-testid="share-count-link">{countsText(share.link)}</dd></div>
          <div><dt>{T.allLinks}</dt><dd data-testid="share-count-all">{countsText(share.all)}</dd></div>
        </dl>
        <p class="quiet small">{T.about}</p>
        <p class="quiet small">{T.invite}</p>
      </Card>
    {/if}
  {/if}
</div>

{#if asking}
  <ConfirmDialog title={T.stopTitle} text={T.stopText} confirmLabel={T.stop}
    onConfirm={() => { asking = false; void close(); }} onCancel={() => (asking = false)} />
{/if}

<style>
  .share { display: grid; gap: 1.5rem; max-width: 46rem; }
  .share > :global(.ph) { margin-bottom: 0; }
  h2 { margin: 0 0 0.5rem; font-size: 1.125rem; font-weight: 600; }
  .quiet { margin: 0 0 1rem; color: var(--t-text-muted); }
  .small { margin: 0.75rem 0 0; font-size: 0.875rem; }
  label { display: block; margin-bottom: 0.35rem; font-size: 0.875rem; font-weight: 500; }
  .linkrow { display: flex; flex-wrap: wrap; gap: 0.5rem; }
  .linkrow input { flex: 1 1 16rem; min-width: 0; min-height: 2.5rem; padding: 0.5rem 0.75rem; font: inherit; color: var(--t-text); background: var(--t-surface-strong); border: 1px solid var(--t-border); border-radius: var(--radius-sm); }
  .linkrow input:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .ways { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; margin-top: 1rem; }
  .ways p { flex: 1 0 100%; margin: 0; font-size: 0.875rem; font-weight: 500; }
  .mark { display: inline-flex; align-items: center; gap: 0.5rem; }
  .mark :global(svg) { transition: transform var(--dur-enter) var(--spring); }
  .way:hover .mark :global(svg) { transform: translateY(-1px) scale(1.14); }
  @media (prefers-reduced-motion: no-preference) {
    .way { animation: way-in 620ms var(--spring) both; }
    .way:nth-of-type(2) { animation-delay: 60ms; }
    .way:nth-of-type(3) { animation-delay: 120ms; }
  }
  @media (prefers-reduced-motion: reduce) { .mark :global(svg) { transition: none; } .way:hover .mark :global(svg) { transform: none; } }
  @keyframes way-in { from { opacity: 0; transform: translateY(0.75rem) scale(0.94); } }
  .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 1rem; margin-top: 1.25rem; }
  .status { margin: 0; font-size: 0.875rem; color: var(--t-text-muted); }
  .error { margin: 0; padding: 0.75rem 1rem; border: 1px solid var(--t-hairline); border-radius: var(--radius-sm); }
  dl { display: grid; gap: 0.5rem; margin: 0; }
  dl div { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0.25rem 1rem; padding-bottom: 0.5rem; border-bottom: 1px solid var(--t-hairline); }
  dt { color: var(--t-text-muted); }
  dd { margin: 0; font-weight: 500; font-variant-numeric: tabular-nums; }
</style>
