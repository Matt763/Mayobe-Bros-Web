<script lang="ts">
  // First-login setup: one step at a time, only the steps the server says are missing, never back to a finished
  // one, no menu until it is all done. The user is read again from the server after every step.
  import { tick } from 'svelte';
  import { cms, safe } from '../lib/cms';
  import { setupStep, type Me } from '../lib/forms';
  import { me, reloadMe, signedOut } from '../lib/stores';
  import PhoneStep from './setup/PhoneStep.svelte';
  import RecoveryStep from './setup/RecoveryStep.svelte';
  import ProfileStep from './setup/ProfileStep.svelte';

  // Fresh recovery codes, held only until "Continue" (they are never stored anywhere).
  let freshCodes = $state<string[] | null>(null);

  const user = $derived($me as Me);
  const step = $derived(setupStep(user, freshCodes));
  const needsPhone = $derived(user.setup.totpRequired || user.setup.totp);
  const steps = $derived([
    { id: 'password', label: 'Password' },
    ...(needsPhone ? [{ id: 'phone', label: 'Phone code' }, { id: 'codes', label: 'Recovery codes' }] : []),
    { id: 'profile', label: 'Author profile' },
  ]);
  const at = $derived(Math.max(0, steps.findIndex((s) => s.id === step)));

  async function next() {
    await reloadMe();
    await tick();
    document.getElementById('step-title')?.focus();
  }

  async function phoneDone(codes: string[]) {
    freshCodes = codes;
    await next();
  }

  async function codesDone() {
    freshCodes = null;
    await next();
  }

  async function signOut() {
    freshCodes = null;
    await safe(() => cms.call('auth.logout'));
    signedOut();
  }
</script>

<main class="setup">
  <header class="top">
    <p class="brand">Mayobe Bros Admin</p>
    <button type="button" class="link-btn" onclick={signOut}>Sign out</button>
  </header>
  <div class="frame">
    <div class="intro">
      <h1>Set up your account</h1>
      <p class="lead">Step {at + 1} of {steps.length}. Each step is needed once, before anything else in the app.</p>
      <ol class="progress" aria-label="Setup steps">
        {#each steps as s, i (s.id)}
          <li class:done={i < at} class:now={i === at} aria-current={i === at ? 'step' : undefined}>
            <span class="mark" aria-hidden="true">{i < at ? '✓' : ''}</span>
            {s.label}{#if i < at}<span class="visually-hidden"> (done)</span>{/if}
          </li>
        {/each}
      </ol>
    </div>
    <section class="step" aria-labelledby="step-title">
      {#if step === 'phone'}
        <PhoneStep onDone={phoneDone} />
      {:else if step === 'codes' && freshCodes}
        <RecoveryStep codes={freshCodes} onDone={codesDone} />
      {:else if step === 'profile'}
        <ProfileStep me={user} onDone={next} />
      {:else if step === 'password'}
        <h2 id="step-title">Password needed</h2>
        <p class="lead">This account has no password yet. Sign out and accept your invite again.</p>
      {/if}
    </section>
  </div>
</main>

<style>
  .setup { min-height: 100vh; padding: 1.5rem 2rem 3rem; }
  .top { display: flex; justify-content: space-between; align-items: center; max-width: 72rem; margin: 0 auto 2rem; }
  .top .brand { margin: 0; }
  .frame { display: grid; grid-template-columns: 15rem minmax(0, 1fr); gap: 3rem; max-width: 72rem; margin: 0 auto; }
  .intro h1 { font-size: 1.6rem; }
  .intro .lead { font-size: 0.9375rem; }
  .progress { margin: 0; padding: 0; list-style: none; display: grid; gap: 0.25rem; }
  .progress li { display: flex; align-items: center; gap: 0.6rem; padding: 0.5rem 0.65rem; border-radius: 8px; color: var(--text-3); font-weight: 500; }
  .progress li.now { background: var(--soft); color: var(--text); font-weight: 700; }
  .progress li.done { color: var(--text-2); }
  .mark { display: inline-grid; place-items: center; width: 1.35rem; height: 1.35rem; border-radius: 50%; border: 2px solid currentColor; font-size: 0.75rem; font-weight: 800; }
  .done .mark { background: var(--ok); border-color: var(--ok); color: var(--surface); }
  .step { padding: 2rem; background: var(--surface); border: 1px solid var(--line-soft); border-radius: var(--radius); min-width: 0; }
  .step :global(h2) { margin: 0 0 0.5rem; font-size: 1.35rem; line-height: 1.25; }
  .step :global(h2:focus) { outline: none; }
  @media (max-width: 56rem) { .frame { grid-template-columns: 1fr; gap: 1.5rem; } }
</style>
