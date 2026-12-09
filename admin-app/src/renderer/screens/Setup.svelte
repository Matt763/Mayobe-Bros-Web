<script lang="ts">
  // First-login setup: one step at a time, only the steps the server says are missing, never back to a finished
  // one, no menu until it is all done. The user is read again from the server after every step.
  import { tick } from 'svelte';
  import { cms, safe } from '../lib/cms';
  import { generalMessage, setupStep, type Me } from '../lib/forms';
  import { me, reloadMe, signedOut, syncState } from '../lib/stores';
  import PhoneStep from './setup/PhoneStep.svelte';
  import RecoveryStep from './setup/RecoveryStep.svelte';
  import ProfileStep from './setup/ProfileStep.svelte';

  // Fresh recovery codes, held only until "Continue" (they are never stored anywhere).
  let freshCodes = $state<string[] | null>(null);
  // TOTP is on but its codes were never confirmed as saved (the app closed in between): new ones are asked for once.
  let regenError = $state('');
  let regenerating = $state(false);

  const user = $derived($me as Me);
  const step = $derived(setupStep(user, freshCodes));
  const needsPhone = $derived(user.setup.totpRequired || user.setup.totp);
  const steps = $derived([
    { id: 'password', label: 'Password' },
    ...(needsPhone ? [{ id: 'phone', label: 'Authenticator' }, { id: 'codes', label: 'Backup OTPs' }] : []),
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

  const isCodes = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string');

  async function regenerate() {
    regenError = '';
    regenerating = true;
    const r = await safe(() => cms.call('setup.recoveryRegenerate'));
    regenerating = false;
    const codes = r.ok ? (r.data as { recoveryCodes?: unknown })?.recoveryCodes : null;
    if (r.ok && isCodes(codes)) {
      freshCodes = codes;
      return;
    }
    if (!r.ok && r.status === 409) await reloadMe(); // already saved on another computer: the next step shows
    regenError = r.ok ? generalMessage({ ok: false, status: 0, error: 'bad_answer' }) : generalMessage(r);
    await syncState();
  }

  $effect(() => {
    if (step === 'codes' && !freshCodes && !regenerating && !regenError) void regenerate();
  });

  /** "I saved them" + Continue: the server records it (the setup gate waits for it); an error stays on the step. */
  async function codesDone(): Promise<string | null> {
    const r = await safe(() => cms.call('setup.recoveryAck'));
    if (!r.ok) {
      await syncState();
      return generalMessage(r);
    }
    freshCodes = null;
    await next();
    return null;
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
      {#if needsPhone}<p class="muted">Signing in uses one-time passwords (OTPs) from an authenticator app, with backup OTPs as spares.</p>{/if}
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
      {:else if step === 'codes'}
        <h2 id="step-title" tabindex="-1">Save your backup OTPs</h2>
        {#if regenError}
          <p class="form-error" role="alert">{regenError}</p>
          <div class="actions"><button type="button" class="btn btn-secondary" onclick={() => regenerate()}>Try again</button></div>
        {:else}
          <p class="lead" role="status">Making new backup one-time passwords (OTPs)…</p>
        {/if}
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
  .progress li {
    position: relative; display: flex; align-items: center; gap: 0.6rem; padding: 0.55rem 0.75rem; border-radius: 10px;
    color: var(--t-text-muted); font-weight: 500;
  }
  .progress li.now { background: var(--t-nav-active-bg); color: var(--t-nav-active); font-weight: 700; }
  .progress li.now::before { content: ''; position: absolute; left: 0; top: 0.45rem; bottom: 0.45rem; width: 3px; border-radius: 2px; background: var(--t-accent); }
  .progress li.done { color: var(--t-text); }
  .mark { display: inline-grid; place-items: center; width: 1.35rem; height: 1.35rem; border-radius: 50%; border: 2px solid currentColor; font-size: 0.75rem; font-weight: 800; }
  .done .mark { background: var(--t-ok); border-color: var(--t-ok); color: var(--t-surface-strong); }
  .step {
    padding: 2rem; min-width: 0; border-radius: var(--radius-lg);
    background: var(--t-surface); backdrop-filter: var(--t-glass-blur); border: 1px solid var(--t-glass-edge); box-shadow: var(--t-glass-shadow);
  }
  @media (prefers-reduced-transparency: reduce) { .step { background: var(--t-surface-strong); backdrop-filter: none; } }
  @media (prefers-reduced-motion: no-preference) { .step { animation: setup-rise 0.4s ease-out backwards; } }
  @keyframes setup-rise { from { opacity: 0; transform: translateY(14px); } }
  .step :global(h2) { margin: 0 0 0.5rem; font-size: 1.35rem; line-height: 1.25; }
  .step :global(h2:focus) { outline: none; }
  @media (max-width: 56rem) { .frame { grid-template-columns: 1fr; gap: 1.5rem; } }
</style>
