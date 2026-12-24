<script lang="ts">
  // The "Updates" card on the Account screen: this app's version, what the updater is doing in plain words, and the buttons
  // (Check now, Download, Restart to update, Install when I close the app). Nothing downloads or installs without a press.
  import { cms } from '../lib/cms';
  import { updateState, updateView, runUpdate, type UpdateAction } from '../lib/updates';
  import Icon from '../ui/Icon.svelte';

  const view = $derived(updateView($updateState));
  const version = $derived($updateState?.current ?? (window as unknown as { mayobe?: { version?: string } }).mayobe?.version ?? '');
  const state = $derived($updateState?.state ?? 'loading');
  const ICON = { check: 'refresh-cw', download: 'download', install: 'rotate-ccw', later: 'clock' } as const;

  function press(a: UpdateAction) {
    void runUpdate(cms, a);
  }
</script>

<section class="card upd" aria-labelledby="up-title" data-testid="updates-card" data-state={state}>
  <h2 id="up-title">Updates</h2>
  <p class="muted">This app is version <strong data-testid="updates-version">{version}</strong>. It looks for a new version about every 6 hours. A new version is downloaded only when you press Download, and installed only when you restart the app.</p>
  <div class="now {view.tone}" role="status" aria-live="polite" data-testid="updates-status">
    <p class="head">{view.headline}</p>
    {#if view.detail}<p class="detail">{view.detail}</p>{/if}
  </div>
  {#if view.progress !== null}
    <div class="bar" class:wait={state === 'verifying'} role="progressbar" aria-label="Download" aria-valuemin="0" aria-valuemax="100" aria-valuenow={view.progress} data-testid="updates-progress">
      <span class="fill" style:transform={`scaleX(${view.progress / 100})`}></span>
    </div>
  {/if}
  {#if view.notes}
    <details class="notes">
      <summary>What is new</summary>
      <p data-testid="updates-notes">{view.notes}</p>
    </details>
  {/if}
  {#if view.link}
    <p><a class="btn btn-secondary upd-btn" href={view.link} target="_blank" rel="noopener noreferrer">Download the new version<span class="visually-hidden"> (opens the releases page in the browser)</span></a></p>
  {/if}
  {#if view.actions.length}
    <div class="actions">
      {#each view.actions as a (a.id)}
        <button type="button" class="btn upd-btn {a.primary ? 'btn-primary' : 'btn-secondary'}" disabled={view.busy} data-action={a.id} onclick={() => press(a.id)}>
          <Icon name={ICON[a.id]} size={16} />{a.label}
        </button>
      {/each}
    </div>
  {/if}
</section>

<style>
  .upd .now { margin: 0 0 0.75rem; padding: 0.75rem 1rem; border: 1px solid var(--line-soft); border-radius: var(--radius-sm); background: var(--t-surface-strong); }
  .upd .now.good { border-left: 4px solid var(--t-ok); }
  .upd .now.warn { border-left: 4px solid var(--t-warn); }
  .head { margin: 0; font-weight: 500; color: var(--text); }
  .detail { margin: 0.25rem 0 0; color: var(--text); overflow-wrap: anywhere; }
  .upd .bar { position: relative; height: 0.5rem; margin: 0 0 1rem; border-radius: 999px; overflow: hidden; background: var(--t-hairline); }
  .fill { position: absolute; inset: 0; background: var(--t-accent-fill); transform-origin: left center; transition: transform 0.25s ease-out; }
  .notes { margin: 0 0 1rem; }
  .notes summary { cursor: pointer; font-weight: 500; min-height: 2.75rem; display: flex; align-items: center; }
  .notes p { margin: 0.25rem 0 0; white-space: pre-line; overflow-wrap: anywhere; color: var(--text); }
  .actions { display: flex; flex-wrap: wrap; gap: 0.5rem; }
  .upd :global(.upd-btn) { min-height: 2.75rem; display: inline-flex; align-items: center; gap: 0.5rem; }
  @media (prefers-reduced-motion: no-preference) {
    .upd .now { animation: upd-card-in 0.3s ease-out backwards; }
    .bar.wait .fill { animation: upd-wait 1.1s ease-in-out infinite alternate; }
  }
  @keyframes upd-card-in { from { opacity: 0; transform: translateY(6px); } }
  @keyframes upd-wait { from { opacity: 0.45; } to { opacity: 1; } }
</style>
