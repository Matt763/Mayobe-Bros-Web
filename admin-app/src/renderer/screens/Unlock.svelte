<script lang="ts">
  // The lock: an overlay above whatever screen is open (that screen stays mounted, with its unsaved text). Only the
  // password opens it again; Sign out ends the session instead.
  import { onMount, tick } from 'svelte';
  import { cms, safe } from '../lib/cms';
  import { MESSAGES, unlockMessage } from '../lib/forms';
  import { describedBy } from '../lib/focus';
  import { locked, me, reloadMe, signedOut, syncState } from '../lib/stores';
  import { get } from 'svelte/store';

  let password = $state('');
  let error = $state('');
  let busy = $state(false);
  let input: HTMLInputElement | undefined = $state();

  onMount(() => {
    input?.focus();
  });

  async function unlock(e: SubmitEvent) {
    e.preventDefault();
    if (busy) return;
    if (!password) {
      error = MESSAGES.passwordRequired;
      input?.focus();
      return;
    }
    busy = true;
    error = '';
    const pw = password;
    password = '';
    const r = await safe(() => cms.unlock(pw));
    busy = false;
    if (r.ok) {
      locked.set(false);
      if (!get(me)) await reloadMe();
      return;
    }
    error = unlockMessage(r);
    await syncState();
    await tick();
    input?.focus();
  }

  async function signOut() {
    await safe(() => cms.call('auth.logout'));
    signedOut();
  }
</script>

<div class="lock" role="dialog" aria-modal="true" aria-labelledby="lock-title" aria-describedby="lock-text">
  <section class="panel">
    <p class="brand">Mayobe Bros Admin</p>
    <h1 id="lock-title">Locked</h1>
    <p class="lead" id="lock-text">The app locked itself. Enter your password to go on where you were.</p>
    <form novalidate onsubmit={unlock}>
      <div class="field">
        <label for="lock-password">Password</label>
        <input id="lock-password" type="password" autocomplete="current-password" bind:this={input} bind:value={password}
          aria-invalid={error ? 'true' : undefined} aria-describedby={describedBy(error && 'lock-error')} />
        {#if error}<p class="field-error" id="lock-error" role="alert">{error}</p>{/if}
      </div>
      <button class="btn btn-primary btn-block" type="submit" disabled={busy}>{busy ? 'Checking…' : 'Unlock'}</button>
    </form>
    <div class="actions">
      <button type="button" class="link-btn" onclick={signOut}>Sign out</button>
    </div>
  </section>
</div>

<style>
  .lock {
    position: fixed;
    inset: 0;
    z-index: 100;
    display: grid;
    place-items: center;
    padding: 2rem;
    background: var(--bg-alt);
  }
</style>
