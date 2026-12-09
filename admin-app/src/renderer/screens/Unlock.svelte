<script lang="ts">
  // The lock: an overlay above whatever screen is open (that screen stays mounted, with its unsaved text). The app
  // locks itself after 15 minutes idle, and the server locks a session idle for over an hour (401 locked). Only the
  // password opens it again (5 wrong ones end the session); Sign out ends the session instead. When the app does not
  // know the account (a remembered session the server holds locked) the email is asked for too.
  import { onMount, tick } from 'svelte';
  import { cms, safe } from '../lib/cms';
  import { MESSAGES, unlockMessage } from '../lib/forms';
  import { describedBy } from '../lib/focus';
  import PasswordField from '../components/PasswordField.svelte';
  import { locked, me, reloadMe, signedOut, syncState } from '../lib/stores';
  import { get } from 'svelte/store';

  let password = $state('');
  let email = $state('');
  let askEmail = $state(false);
  let error = $state('');
  let busy = $state(false);

  const focusPassword = () => document.getElementById('lock-password')?.focus();

  onMount(focusPassword);

  async function unlock(e: SubmitEvent) {
    e.preventDefault();
    if (busy) return;
    if (!password) {
      error = MESSAGES.passwordRequired;
      focusPassword();
      return;
    }
    if (askEmail && !email.trim()) {
      error = MESSAGES.needEmail;
      document.getElementById('lock-email')?.focus();
      return;
    }
    busy = true;
    error = '';
    const pw = password;
    password = '';
    const r = await safe(() => cms.unlock(pw, askEmail ? email.trim() : undefined));
    busy = false;
    if (r.ok) {
      locked.set(false);
      if (!get(me)) await reloadMe();
      return;
    }
    error = unlockMessage(r);
    // need_email costs no try: the typed password stays, only the email is added (M-7)
    if (r.error === 'need_email') {
      askEmail = true;
      password = pw;
    }
    await syncState();
    await tick();
    if (r.error === 'need_email') document.getElementById('lock-email')?.focus();
    else focusPassword();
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
    <p class="lead" id="lock-text">This session is locked. Enter your password to go on where you were.</p>
    <form novalidate onsubmit={unlock} aria-describedby={error ? 'lock-error' : undefined}>
      {#if askEmail}
        <div class="field">
          <label for="lock-email">Email</label>
          <input id="lock-email" type="email" autocomplete="username" bind:value={email} aria-describedby={describedBy(error && 'lock-error')} />
        </div>
      {/if}
      <PasswordField id="lock-password" label="Password" autocomplete="current-password" bind:value={password} describe={error ? 'lock-error' : ''} />
      {#if error}<p class="form-error" id="lock-error" role="alert">{error}</p>{/if}
      <div class="gap"></div>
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
  .gap { height: 0.5rem; }
</style>
