<script lang="ts">
  // The ten backup OTPs, shown this once. Continue opens only after "I saved them" is ticked.
  import { onMount } from 'svelte';
  import { cms } from '../../lib/cms';
  import { MESSAGES } from '../../lib/forms';

  let { codes, onDone }: { codes: string[]; onDone: () => Promise<string | null> } = $props();

  let savedIt = $state(false);
  let status = $state('');
  let error = $state('');
  let busy = $state(false);

  async function next() {
    if (busy) return;
    busy = true;
    error = (await onDone()) ?? '';
    busy = false;
  }
  let heading: HTMLHeadingElement | undefined = $state();

  onMount(() => heading?.focus());

  function fileText(): string {
    const day = new Date().toISOString().slice(0, 10);
    return [
      'Mayobe Bros Admin: backup OTPs',
      `Made on ${day}. Each backup OTP stands in for the authenticator OTP once, when your phone is not at hand.`,
      'Your password and, on a new computer, the email OTP are still needed.',
      'Keep this file somewhere safe and private.',
      '',
      ...codes,
      '',
    ].join('\n');
  }

  async function saveFile() {
    status = '';
    try {
      const r = await cms.saveText('mayobe-backup-otps.txt', fileText());
      status = r.saved ? MESSAGES.saved : '';
    } catch {
      status = MESSAGES.notSaved;
    }
  }
</script>

<h2 id="step-title" tabindex="-1" aria-describedby="step-lead" bind:this={heading}>Save your backup OTPs</h2>
<p class="lead" id="step-lead">If your phone is lost, each backup one-time password (OTP) stands in for the authenticator OTP once. They are shown only now; closing the app before Continue replaces them with new ones.</p>

<ul class="codes" data-testid="recovery-codes" aria-label="Backup OTPs">
  {#each codes as c (c)}
    <li>{c}</li>
  {/each}
</ul>

<div class="actions">
  <button type="button" class="btn btn-secondary" onclick={saveFile}>Save as text file</button>
  <p class="status" role="status">{status}</p>
</div>

<div class="confirm">
  <label class="check"><input type="checkbox" bind:checked={savedIt} aria-describedby="codes-hint" /> I saved them</label>
  <p class="hint" id="codes-hint">Continue opens once this is ticked. They cannot be shown again.</p>
</div>
<div class="actions">
  <button type="button" class="btn btn-primary" disabled={!savedIt || busy} onclick={next}>Continue</button>
</div>
{#if error}<p class="form-error" role="alert">{error}</p>{/if}

<style>
  .codes {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, max-content));
    gap: 0.5rem 2.5rem;
    margin: 0;
    padding: 1.25rem 1.5rem;
    list-style: none;
    background: var(--bg-alt);
    border-radius: var(--radius-sm);
    font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
    font-size: 1.0625rem;
    letter-spacing: 0.04em;
    font-variant-numeric: tabular-nums;
    user-select: all;
  }
  .confirm { margin-top: 1.75rem; display: grid; gap: 0.25rem; }
  h2:focus { outline: none; }
</style>
