<script lang="ts">
  import Loader from '../ui/Loader.svelte';
  // Sign in (email, password), or accept an invite (email, invitation key, a new password twice); then the OTP steps
  // (OtpStep.svelte): the authenticator OTP, and the email OTP on a new computer. Passwords live only in this
  // component and are cleared as soon as they are sent: main keeps the derived key for the OTP steps.
  import { tick } from 'svelte';
  import { cms, safe, type Fail } from '../lib/cms';
  import { asMe, emailProblem, isSetUp, passwordProblem, signInMessage, MESSAGES, type Me } from '../lib/forms';
  import { OTP_TEXT, nextEmailText } from '../lib/otp';
  import { describedBy, focusFirstError } from '../lib/focus';
  import { route, syncState, notice, backupSignIn, openPage } from '../lib/stores';
  import PasswordField from '../components/PasswordField.svelte';
  import OtpStep, { type Start } from './OtpStep.svelte';
  import Icon from '../ui/Icon.svelte';
  import type { OtpStep as Step } from '../../shared/ipc';

  let mode = $state<'signin' | 'invite'>('signin');
  let email = $state('');
  let password = $state('');
  let again = $state('');
  let invite = $state('');
  let errors = $state<Record<string, string>>({});
  let formError = $state('');
  let busy = $state(false);
  /** Set while the OTP steps show (main holds the key and the challenge). */
  let otp = $state<{ kind: 'login' | 'accept'; start: Start } | null>(null);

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
    if (d?.step === 'totp' && typeof d.emailNext === 'boolean') return d as Step;
    if (d?.step === 'email' && typeof d.resendIn === 'number') return d as Step;
    return null;
  }

  /** The first step's answer: signed in, the OTP steps, or a message on this form. */
  async function firstStep(kind: 'login' | 'accept', r: Awaited<ReturnType<typeof cms.deriveAndLogin>>) {
    if (r.ok) {
      const m = asMe((r.data as { me?: unknown })?.me);
      if (m) return signedIn(m, false);
      const step = asStep(r.data);
      if (step) {
        otp = { kind, start: step };
        return;
      }
      formError = MESSAGES.server;
      return;
    }
    if (r.error === 'otp_wait' && !r.flowEnded) {
      // an invite whose first email OTP must wait: the OTP step opens with the countdown
      const wait = typeof r.retryAfter === 'number' && r.retryAfter > 0 ? r.retryAfter : 60;
      otp = { kind, start: { step: 'wait', email: email.trim(), retryAfter: wait, hourly: r.hourly === true } };
      return;
    }
    await refused(r);
  }

  async function refused(r: Fail) {
    // the password form shows again: no OTP step follows, so main must not keep the key
    await cms.cancelSignIn().catch(() => {});
    if (r.error === 'mail_unavailable') formError = OTP_TEXT.mailSetup;
    else if (r.error === 'otp_wait') formError = nextEmailText(typeof r.retryAfter === 'number' ? r.retryAfter : 60);
    else formError = signInMessage(r);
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
    if (Object.keys(f).length) return show(f); // what was typed stays (L-6)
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
      // nothing was sent: what was typed stays, the passwords too (show/hide lets the person check them; M-9)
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

  function signedIn(m: Me, usedBackup: boolean) {
    otp = null;
    backupSignIn.set(usedBackup);
    route(m);
    // after a backup OTP: Account & Security, where a new authenticator can be set up
    if (usedBackup && isSetUp(m)) openPage('account');
  }

  /** Back from the OTP steps to the password form (the flow is over in main). */
  async function back(message: string) {
    const kind = otp?.kind ?? 'login';
    otp = null;
    mode = kind === 'accept' ? 'invite' : 'signin';
    formError = message;
    await syncState();
    await tick();
    document.getElementById(idOf('password'))?.focus();
  }
</script>

<main class="screen">
  <div class="auth-head">
    <span class="auth-badge"><Icon name={otp ? 'shield-check' : 'lock-keyhole'} size={28} /></span>
    <p class="brand">Mayobe Bros Admin</p>
    <p class="auth-sub">Staff sign-in for mayobebros.com</p>
  </div>
  <section class="panel auth-card" aria-labelledby={otp ? 'otp-title' : 'si-title'}>
    {#if otp}
      <OtpStep kind={otp.kind} start={otp.start} onSignedIn={signedIn} onBack={back} />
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
        <PasswordField id="si-password" label="Password" autocomplete="current-password" bind:value={password}
          error={errors.password} describe={formError ? 'si-form-error' : ''} />
        <button class="btn btn-primary btn-block" type="submit" disabled={busy}>{#if busy}<Loader label="Signing in…" size="sm" inline status={false} />{:else}Sign in{/if}</button>
        {#if formError}<p class="form-error" id="si-form-error" role="alert">{formError}</p>{/if}
      </form>
      <p class="hint forgot">{MESSAGES.forgot}</p>
      <div class="actions">
        <button type="button" class="link-btn" onclick={() => switchMode('invite')}>I have an invitation key</button>
      </div>
    {:else}
      <h1 id="si-title">Accept your invite</h1>
      <p class="lead">Use the invitation key the owner sent you and choose a password. Step 1 of setup.</p>
      <form novalidate onsubmit={accept} aria-describedby={formError ? 'si-form-error' : undefined}>
        <div class="field">
          <label for="si-email">Email</label>
          <input id="si-email" type="email" autocomplete="username" bind:value={email}
            aria-invalid={errors.email ? 'true' : undefined} aria-describedby={describedBy(errors.email && 'si-email-error')} />
          {#if errors.email}<p class="field-error" id="si-email-error">{errors.email}</p>{/if}
        </div>
        <div class="field">
          <label for="si-invite">Invitation key</label>
          <input id="si-invite" type="text" autocomplete="off" spellcheck="false" bind:value={invite}
            aria-invalid={errors.invite ? 'true' : undefined} aria-describedby={describedBy(errors.invite && 'si-invite-error')} />
          {#if errors.invite}<p class="field-error" id="si-invite-error">{errors.invite}</p>{/if}
        </div>
        <PasswordField id="si-password" label="New password" autocomplete="new-password" bind:value={password} error={errors.password} />
        <PasswordField id="si-again" label="New password again" autocomplete="new-password" bind:value={again} error={errors.again} />
        <button class="btn btn-primary btn-block" type="submit" disabled={busy}>{#if busy}<Loader label="Checking…" size="sm" inline status={false} />{:else}Accept invite{/if}</button>
        {#if formError}<p class="form-error" id="si-form-error" role="alert">{formError}</p>{/if}
      </form>
      <div class="actions">
        <button type="button" class="link-btn" onclick={() => switchMode('signin')}>Back to sign in</button>
      </div>
    {/if}
  </section>
</main>

<style>
  .forgot { margin-top: 1rem; }
  .panel > h1 { margin-bottom: 1.25rem; }
  .panel > .actions { margin-top: 1.25rem; padding-top: 1rem; border-top: 1px solid var(--t-hairline); }
</style>
