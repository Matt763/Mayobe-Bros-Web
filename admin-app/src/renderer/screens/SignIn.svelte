<script lang="ts">
  // Sign in (email, password), or accept an invite (email, invite code, a new password twice); then the code step
  // (CodeStep.svelte): the code the server emailed, plus the phone code when it is on. Passwords live only in this
  // component and are cleared as soon as they are sent: main keeps the derived key for the code step.
  import { tick } from 'svelte';
  import { cms, safe, type CodeStart, type Fail } from '../lib/cms';
  import { asMe, emailProblem, passwordProblem, signInMessage, codeMessage, MESSAGES, MIN_PASSWORD, type Me } from '../lib/forms';
  import { describedBy, focusFirstError } from '../lib/focus';
  import { route, syncState, notice } from '../lib/stores';
  import CodeStep from './CodeStep.svelte';
  import type { CodeStep as Step } from '../../shared/ipc';

  let mode = $state<'signin' | 'invite'>('signin');
  let email = $state('');
  let password = $state('');
  let again = $state('');
  let invite = $state('');
  let errors = $state<Record<string, string>>({});
  let formError = $state('');
  let busy = $state(false);
  /** Set while the code step shows (main holds the key and the challenge). */
  let codes = $state<{ kind: 'login' | 'accept'; email: string; start: CodeStart } | null>(null);

  const ORDER = ['email', 'invite', 'password', 'again'];
  const idOf = (k: string) => `si-${k}`;

  async function show(next: Record<string, string>) {
    errors = next;
    await focusFirstError(next, ORDER, idOf);
  }

  async function switchMode(next: 'signin' | 'invite') {
    mode = next;
    password = '';
    again = '';
    errors = {};
    formError = '';
    notice.set('');
    await tick();
    document.getElementById(idOf('email'))?.focus();
  }

  function asStep(v: unknown): Step | null {
    const d = v as Partial<Step> | null;
    return d && d.step === 'codes' && d.need && typeof d.resendIn === 'number' ? (d as Step) : null;
  }

  /** The first step's answer: signed in, the code step, or a message on this form. */
  async function firstStep(kind: 'login' | 'accept', r: Awaited<ReturnType<typeof cms.deriveAndLogin>>) {
    if (r.ok) {
      const m = asMe((r.data as { me?: unknown })?.me);
      if (m) return route(m);
      const step = asStep(r.data);
      if (step) {
        codes = { kind, email: step.email, start: { mode: 'codes', need: step.need, resendIn: step.resendIn } };
        return;
      }
      formError = MESSAGES.server;
      return;
    }
    if (r.error === 'mail_unavailable' && kind === 'login') {
      codes = { kind, email: email.trim(), start: { mode: 'fallback' } };
      return;
    }
    if (r.error === 'code_wait') {
      const wait = typeof r.retryAfter === 'number' && r.retryAfter > 0 ? r.retryAfter : 60;
      codes = { kind, email: email.trim(), start: { mode: 'wait', retryAfter: wait } };
      return;
    }
    await refused(kind, r);
  }

  async function refused(kind: 'login' | 'accept', r: Fail) {
    // the password form shows again: no code step follows, so main must not keep the key (a network failure keeps it)
    await cms.cancelSignIn().catch(() => {});
    formError = r.error === 'mail_unavailable' ? codeMessage(r, { kind, fallback: false }) : signInMessage(r, false);
    await syncState();
    await tick();
    document.getElementById(idOf(r.error === 'invite_invalid' ? 'invite' : 'password'))?.focus();
  }

  async function signIn(e: SubmitEvent) {
    e.preventDefault();
    if (busy) return;
    formError = '';
    notice.set('');
    const f: Record<string, string> = {};
    const eBad = emailProblem(email);
    if (eBad) f.email = eBad;
    if (!password) f.password = MESSAGES.passwordRequired;
    if (Object.keys(f).length) {
      password = '';
      return show(f);
    }
    errors = {};
    busy = true;
    const pw = password;
    password = '';
    const r = await safe(() => cms.deriveAndLogin(email.trim(), pw));
    busy = false;
    await firstStep('login', r);
  }

  async function accept(e: SubmitEvent) {
    e.preventDefault();
    if (busy) return;
    formError = '';
    const f: Record<string, string> = {};
    const eBad = emailProblem(email);
    if (eBad) f.email = eBad;
    if (!invite.trim()) f.invite = MESSAGES.inviteRequired;
    const p = passwordProblem(password, again, email.trim());
    if (p) f[p.field] = p.message;
    if (Object.keys(f).length) {
      password = '';
      again = '';
      return show(f);
    }
    errors = {};
    busy = true;
    const pw = password;
    password = '';
    again = '';
    const r = await safe(() => cms.acceptInvite(email.trim(), invite.trim(), pw));
    busy = false;
    await firstStep('accept', r);
  }

  function signedIn(m: Me) {
    codes = null;
    route(m);
  }

  /** Back from the code step to the password form (the flow is over in main). */
  async function back(message: string) {
    const kind = codes?.kind ?? 'login';
    codes = null;
    mode = kind === 'accept' ? 'invite' : 'signin';
    formError = message;
    await syncState();
    await tick();
    document.getElementById(idOf('password'))?.focus();
  }
</script>

<main class="screen">
  <section class="panel" aria-labelledby={codes ? 'cs-title' : 'si-title'}>
    <p class="brand">Mayobe Bros Admin</p>
    {#if codes}
      <CodeStep kind={codes.kind} email={codes.email} start={codes.start} onSignedIn={signedIn} onBack={back} />
    {:else if mode === 'signin'}
      <h1 id="si-title">Sign in</h1>
      {#if $notice}<p class="lead" role="status">{$notice}</p>{/if}
      <form novalidate onsubmit={signIn} aria-describedby={formError ? 'si-form-error' : undefined}>
        <div class="field">
          <label for="si-email">Email</label>
          <input id="si-email" type="email" autocomplete="username" bind:value={email}
            aria-invalid={errors.email ? 'true' : undefined} aria-describedby={describedBy(errors.email && 'si-email-error')} />
          {#if errors.email}<p class="field-error" id="si-email-error">{errors.email}</p>{/if}
        </div>
        <div class="field">
          <label for="si-password">Password</label>
          <input id="si-password" type="password" autocomplete="current-password" bind:value={password}
            aria-invalid={errors.password ? 'true' : undefined}
            aria-describedby={describedBy(errors.password && 'si-password-error', formError && 'si-form-error')} />
          {#if errors.password}<p class="field-error" id="si-password-error">{errors.password}</p>{/if}
        </div>
        <button class="btn btn-primary btn-block" type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        {#if formError}<p class="form-error" id="si-form-error" role="alert">{formError}</p>{/if}
      </form>
      <div class="actions">
        <button type="button" class="link-btn" onclick={() => switchMode('invite')}>I have an invite</button>
      </div>
    {:else}
      <h1 id="si-title">Accept your invite</h1>
      <p class="lead">Use the code from your invite and choose a password. Step 1 of setup.</p>
      <form novalidate onsubmit={accept} aria-describedby={formError ? 'si-form-error' : undefined}>
        <div class="field">
          <label for="si-email">Email</label>
          <input id="si-email" type="email" autocomplete="username" bind:value={email}
            aria-invalid={errors.email ? 'true' : undefined} aria-describedby={describedBy(errors.email && 'si-email-error')} />
          {#if errors.email}<p class="field-error" id="si-email-error">{errors.email}</p>{/if}
        </div>
        <div class="field">
          <label for="si-invite">Invite code</label>
          <input id="si-invite" type="text" autocomplete="off" spellcheck="false" bind:value={invite}
            aria-invalid={errors.invite ? 'true' : undefined} aria-describedby={describedBy(errors.invite && 'si-invite-error')} />
          {#if errors.invite}<p class="field-error" id="si-invite-error">{errors.invite}</p>{/if}
        </div>
        <div class="field">
          <label for="si-password">New password</label>
          <input id="si-password" type="password" autocomplete="new-password" bind:value={password}
            aria-invalid={errors.password ? 'true' : undefined}
            aria-describedby={describedBy('si-password-hint', errors.password && 'si-password-error')} />
          <p class="hint" id="si-password-hint">At least {MIN_PASSWORD} characters. Not a common password, not your email name.</p>
          {#if errors.password}<p class="field-error" id="si-password-error">{errors.password}</p>{/if}
        </div>
        <div class="field">
          <label for="si-again">New password again</label>
          <input id="si-again" type="password" autocomplete="new-password" bind:value={again}
            aria-invalid={errors.again ? 'true' : undefined} aria-describedby={describedBy(errors.again && 'si-again-error')} />
          {#if errors.again}<p class="field-error" id="si-again-error">{errors.again}</p>{/if}
        </div>
        <button class="btn btn-primary btn-block" type="submit" disabled={busy}>{busy ? 'Checking…' : 'Accept invite'}</button>
        {#if formError}<p class="form-error" id="si-form-error" role="alert">{formError}</p>{/if}
      </form>
      <div class="actions">
        <button type="button" class="link-btn" onclick={() => switchMode('signin')}>Back to sign in</button>
      </div>
    {/if}
  </section>
</main>
