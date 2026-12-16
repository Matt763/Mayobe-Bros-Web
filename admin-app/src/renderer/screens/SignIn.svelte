<script lang="ts">
  import { CAPS } from '../../shared/caps';
  import Loader from '../ui/Loader.svelte';
  // The sign-in window and everything that leads to it (spec 2026-12-14):
  //   signin   username and password. The button is on when both have text: never a format rule (the CEO's first password is
  //            a number, and a sign-in must not say what a password looks like). A person with a username is reached only by
  //            it; the field is sent as typed, one name per try, with no second try under another name (main does that too).
  //   check    "Check your email": the first run's answer (the right initial password made the server email a temporary
  //            password). The field for it, "Send it again" after the wait, back.
  //   temp     "I have a temporary password" (a member after the CEO's reset): username and temporary password.
  //   create   "Create your new password": the new password and its copy, the live checklist, the gated button. Main checks the
  //            policy again, derives the key and asks the server; the temporary password goes as typed. On success: the
  //            sign-in window with the username filled in, the password empty and one calm line.
  //   invite   accept an invitation (username, invitation key, a new password): unchanged flow, same checklist.
  // then the OTP steps (OtpStep.svelte). Passwords live only in this component and are cleared as soon as they are sent:
  // main keeps the derived key for the OTP steps.
  import { onDestroy, onMount, tick } from 'svelte';
  import { cms, safe, type Fail } from '../lib/cms';
  import { firstFieldToFix } from '../lib/passwordChecklist';
  import { asMe, canCreate, createMessage, isSetUp, nameProblem, passwordProblem, signInMessage, MESSAGES, type Me } from '../lib/forms';
  import { OTP_TEXT, nextEmailText } from '../lib/otp';
  import { describedBy, focusFirstError } from '../lib/focus';
  import { route, syncState, notice, backupSignIn, openPage } from '../lib/stores';
  import PasswordField from '../components/PasswordField.svelte';
  import NewPasswordForm from '../ui/NewPasswordForm.svelte';
  import GatedButton from '../ui/GatedButton.svelte';
  import OtpStep, { type Start } from './OtpStep.svelte';
  import Icon from '../ui/Icon.svelte';
  import PasskeySignIn from './PasskeySignIn.svelte';
  import { PASSKEY_TEXT } from '../lib/passkeys';
  import type { OtpStep as Step, TempStep } from '../../shared/ipc';

  type Mode = 'signin' | 'invite' | 'temp' | 'check' | 'create' | 'passkey';
  let mode = $state<Mode>('signin');
  /** Where "create" came from, so a wrong temporary password goes back to its field. */
  let from = $state<'temp' | 'check'>('temp');
  let username = $state('');
  let password = $state('');
  let again = $state('');
  let invite = $state('');
  let temp = $state('');
  let errors = $state<Record<string, string>>({});
  let formError = $state('');
  let busy = $state(false);
  /** The first run's step: where the temporary password went, and the wait before "Send it again". */
  let first = $state<TempStep | null>(null);
  let resendLeft = $state(0);
  let timer: ReturnType<typeof setInterval> | null = null;
  /** Set while the OTP steps show (main holds the key and the challenge). */
  let otp = $state<{ kind: 'login' | 'accept'; start: Start } | null>(null);

  const ORDER = ['name', 'temp', 'invite', 'password', 'again'];
  const idOf = (k: string) => (k === 'name' ? 'si-email' : k === 'temp' ? 'si-temp' : k === 'invite' ? 'si-invite' : k === 'password' ? 'si-new' : 'si-again');
  const signinReady = $derived(username.trim().length > 0 && password.length > 0);
  const tempReady = $derived(username.trim().length > 0 && temp.trim().length > 0);
  const createReady = $derived(canCreate(password, again));
  const inviteReady = $derived(username.trim().length > 0 && invite.trim().length > 0 && createReady);

  function stopTimer() {
    if (timer) clearInterval(timer);
    timer = null;
  }
  onDestroy(stopTimer);

  /** Whether the server has passkeys switched on: the button shows only then (never a button that cannot work). */
  let passkeysOn = $state(false);
  onMount(async () => {
    const r = await safe(() => cms.passkey('available'));
    passkeysOn = r.ok && (r.data as { available?: unknown } | null)?.available === true;
  });

  function startWait(seconds: number) {
    stopTimer();
    resendLeft = Math.max(0, Math.floor(seconds));
    if (!resendLeft) return;
    timer = setInterval(() => {
      resendLeft = Math.max(0, resendLeft - 1);
      if (!resendLeft) stopTimer();
    }, 1000);
  }
  const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

  async function show(next: Record<string, string>) {
    errors = next;
    await focusFirstError(next, ORDER, idOf);
  }

  async function goto(next: Mode, focus: string, keep = false) {
    mode = next;
    if (!keep) {
      password = '';
      again = '';
    }
    errors = {};
    formError = '';
    notice.set('');
    await tick();
    document.getElementById(focus)?.focus();
  }

  /** Back to the plain sign-in window: whatever a flow held in main is dropped. */
  async function toSignIn() {
    await cms.cancelSignIn().catch(() => {});
    temp = '';
    invite = '';
    first = null;
    stopTimer();
    await goto('signin', 'si-email');
  }

  function asStep(v: unknown): Step | null {
    const d = v as Partial<Step> | null;
    if (d?.step === 'totp' && typeof d.emailNext === 'boolean') return d as Step;
    if (d?.step === 'email' && typeof d.resendIn === 'number') return d as Step;
    return null;
  }

  function asTemp(v: unknown): TempStep | null {
    const d = v as Partial<TempStep> | null;
    return d?.step === 'temp' && typeof d.maskedEmail === 'string' && typeof d.resendIn === 'number' && typeof d.expiresIn === 'number' ? (d as TempStep) : null;
  }

  /** The first step's answer: signed in, the first run's temporary password step, the OTP steps, or a message on this form. */
  async function firstStep(kind: 'login' | 'accept', r: Awaited<ReturnType<typeof cms.deriveAndLogin>>) {
    if (r.ok) {
      const m = asMe((r.data as { me?: unknown })?.me);
      if (m) return signedIn(m, false);
      const t = kind === 'login' ? asTemp(r.data) : null;
      if (t) {
        first = t;
        startWait(t.resendIn);
        from = 'check';
        temp = '';
        await goto('check', 'si-temp');
        return;
      }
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
      otp = { kind, start: { step: 'wait', email: username.trim(), retryAfter: wait, hourly: r.hourly === true } };
      return;
    }
    await refused(r);
  }

  async function refused(r: Fail) {
    // the password form shows again: no OTP step follows, so main must not keep the key
    await cms.cancelSignIn().catch(() => {});
    if (r.error === 'mail_unavailable') formError = OTP_TEXT.mailSetup;
    else if (r.error === 'otp_wait') formError = nextEmailText(typeof r.retryAfter === 'number' ? r.retryAfter : 60);
    else if (r.error === 'password_weak') formError = MESSAGES.weak;
    else formError = signInMessage(r);
    await syncState();
    await tick();
    document.getElementById(r.error === 'invite_invalid' ? 'si-invite' : mode === 'signin' ? 'si-password' : 'si-new')?.focus();
  }

  async function signIn(e: SubmitEvent) {
    e.preventDefault();
    if (busy || !signinReady) return;
    formError = '';
    notice.set('');
    errors = {};
    busy = true;
    const pw = password;
    password = '';
    const r = await safe(() => cms.deriveAndLogin(username.trim(), pw));
    busy = false;
    await firstStep('login', r);
  }

  async function accept(e: SubmitEvent) {
    e.preventDefault();
    if (busy) return;
    formError = '';
    const f: Record<string, string> = {};
    const nBad = nameProblem(username);
    if (nBad) f.name = nBad;
    if (!invite.trim()) f.invite = MESSAGES.inviteRequired;
    const p = passwordProblem(password, again, username.trim());
    if (p) f[p.field] = p.message;
    if (Object.keys(f).length) return show(f); // nothing was sent: what was typed stays, the passwords too
    errors = {};
    busy = true;
    const pw = password;
    password = '';
    again = '';
    const r = await safe(() => cms.acceptInvite(username.trim(), invite.trim(), pw));
    busy = false;
    await firstStep('accept', r);
  }

  /** "I have a temporary password" and "Check your email": the temporary password is kept here only until the next step. */
  async function toCreate(e: SubmitEvent) {
    e.preventDefault();
    if (busy) return;
    const f: Record<string, string> = {};
    const nBad = nameProblem(username);
    if (nBad) f.name = nBad;
    if (!temp.trim()) f.temp = MESSAGES.tempRequired;
    if (Object.keys(f).length) return show(f);
    from = mode === 'check' ? 'check' : 'temp';
    await goto('create', 'si-new', true); // a new password typed before a refused temporary password is kept
  }

  async function create(e: SubmitEvent) {
    e.preventDefault();
    if (busy || !createReady) return;
    formError = '';
    const p = passwordProblem(password, again, username.trim());
    if (p) {
      errors = { [p.field]: p.message };
      return;
    }
    errors = {};
    busy = true;
    const pw = password;
    const r = await safe(() => cms.createPassword(username.trim(), temp, pw));
    busy = false;
    if (r.ok) {
      const name = (r.data as { username?: unknown } | null)?.username;
      if (typeof name === 'string' && name) username = name;
      temp = '';
      first = null;
      stopTimer();
      await goto('signin', 'si-password');
      notice.set(MESSAGES.created);
      return;
    }
    await syncState();
    if (r.error === 'temp_password_invalid' || (r.status === 401 && r.error !== 'locked')) {
      // the temporary password is wrong, expired or used up: back to its field with the one sentence. What was typed (the
      // temporary password and the new password with its copy) stays, so one slip costs nothing.
      mode = from;
      formError = MESSAGES.tempWrong;
      await tick();
      document.getElementById('si-temp')?.focus();
      return;
    }
    formError = createMessage(r);
  }

  async function sendAgain() {
    if (busy || resendLeft > 0) return;
    busy = true;
    formError = '';
    const r = await safe(() => cms.resendCode());
    busy = false;
    const t = r.ok ? asTemp(r.data) : null;
    if (t) {
      first = t;
      startWait(t.resendIn);
      return;
    }
    if (!r.ok && r.error === 'flow_gone') {
      await toSignIn(); // goto() clears the notice, so the sentence is set after it
      notice.set(MESSAGES.stepTimedOut);
      return;
    }
    formError = r.ok ? MESSAGES.server : signInMessage(r);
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
    document.getElementById(kind === 'accept' ? 'si-new' : 'si-password')?.focus();
  }

  /** The gated button was pressed too early: focus goes to the first field that needs attention. Answers false when that field
   * carries its own message (the confirm field's "Passwords do not match."), so the same sentence is not said twice. */
  function fixFocus(): boolean | void {
    let id = '';
    if (mode === 'invite' && !username.trim()) id = 'si-email';
    else if (mode === 'invite' && !invite.trim()) id = 'si-invite';
    else id = firstFieldToFix(password, again, { password: 'si-new', again: 'si-again' });
    document.getElementById(id)?.focus();
    if (id === 'si-again' && again.length > 0 && again !== password) return false;
  }

  const heading = $derived(
    mode === 'signin' ? 'Sign in' : mode === 'invite' ? 'Accept your invite' : mode === 'check' ? 'Check your email' : mode === 'temp' ? 'Use your temporary password' : 'Create your new password',
  );
</script>

<main class="screen" class:compact={!otp && (mode === 'create' || mode === 'invite')} class:wide={mode === 'passkey'}>
  <div class="auth-head">
    <span class="auth-badge"><Icon name={otp ? 'shield-check' : mode === 'create' || mode === 'check' ? 'key-round' : 'lock-keyhole'} size={28} /></span>
    <p class="brand">Mayobe Bros Admin</p>
    <p class="auth-sub">Staff sign-in for mayobebros.com</p>
  </div>
  <section class="panel auth-card" aria-labelledby={otp ? 'otp-title' : 'si-title'}>
    {#if otp}
      <OtpStep kind={otp.kind} start={otp.start} onSignedIn={signedIn} onBack={back} />
    {:else if mode === 'passkey'}
      <PasskeySignIn onSignedIn={signedIn} onBack={() => goto('signin', 'si-email')} />
    {:else}
      <h1 id="si-title" tabindex="-1">{heading}</h1>
      {#if mode === 'signin'}
        {#if $notice}<p class="lead" role="status" data-testid="si-notice">{$notice}</p>{/if}
        <form novalidate onsubmit={signIn} aria-describedby={formError ? 'si-form-error' : undefined}>
          <div class="field">
            <label for="si-email">Username</label>
            <input id="si-email" type="text" maxlength="254" autocomplete="username" autocapitalize="off" spellcheck="false" bind:value={username} />
          </div>
          <PasswordField id="si-password" label="Password" autocomplete="current-password" bind:value={password}
            describe={formError ? 'si-form-error' : ''} />
          <GatedButton enabled={signinReady || busy} {busy}>
            {#if busy}<Loader label="Signing in…" size="sm" inline status={false} />{:else}Sign in{/if}
          </GatedButton>
          {#if formError}<p class="form-error" id="si-form-error" role="alert">{formError}</p>{/if}
        </form>
        {#if passkeysOn}
          <button type="button" class="btn btn-secondary btn-block passkey-btn" data-testid="passkey-signin" onclick={() => goto('passkey', 'si-title')}>
            <Icon name="key-round" size={16} />{PASSKEY_TEXT.signInButton}
          </button>
        {/if}
        <p class="hint forgot">{MESSAGES.forgot}</p>
        <div class="actions">
          <button type="button" class="link-btn" onclick={() => goto('temp', 'si-email')}>I have a temporary password</button>
          <button type="button" class="link-btn" onclick={() => goto('invite', 'si-email')}>I have an invitation key</button>
        </div>
      {:else if mode === 'check' || mode === 'temp'}
        {#if mode === 'check'}
          <p class="lead" id="si-lead">{MESSAGES.checkEmail}{#if first} <span class="muted">{first.maskedEmail}</span>{/if}</p>
        {:else}
          <p class="lead" id="si-lead">Enter your username and the temporary password the Administrator gave you.</p>
        {/if}
        <form novalidate onsubmit={toCreate} aria-describedby={formError ? 'si-form-error' : undefined}>
          {#if mode === 'temp'}
            <div class="field">
              <label for="si-email">Username</label>
              <input id="si-email" type="text" maxlength="254" autocomplete="username" autocapitalize="off" spellcheck="false" bind:value={username}
                aria-invalid={errors.name ? 'true' : undefined} aria-describedby={describedBy(errors.name && 'si-name-error')} />
              {#if errors.name}<p class="field-error" id="si-name-error">{errors.name}</p>{/if}
            </div>
          {/if}
          <PasswordField id="si-temp" label="Temporary password" autocomplete="off" max={CAPS.tempPassword} bind:value={temp} error={errors.temp}
            describe={formError ? 'si-form-error' : ''} />
          <GatedButton enabled={mode === 'check' ? temp.trim().length > 0 : tempReady} {busy}>Continue</GatedButton>
          {#if formError}<p class="form-error" id="si-form-error" role="alert">{formError}</p>{/if}
        </form>
        <div class="actions">
          {#if mode === 'check'}
            <button type="button" class="link-btn" data-testid="si-resend" disabled={busy || resendLeft > 0} onclick={sendAgain}>
              {resendLeft > 0 ? `Send it again in ${clock(resendLeft)}` : 'Send it again'}
            </button>
          {/if}
          <button type="button" class="link-btn" onclick={toSignIn}>Back to sign in</button>
        </div>
      {:else if mode === 'create'}
        <p class="lead" id="si-lead">Choose a password you will use to sign in. It must meet every rule below.</p>
        <form novalidate onsubmit={create} aria-describedby={formError ? 'si-form-error' : undefined}>
          <NewPasswordForm idPrefix="si" bind:password bind:again errors={{ password: errors.password, again: errors.again }} />
          <GatedButton enabled={createReady || busy} {busy} describedBy="si-rules-summary" onblocked={fixFocus}>
            {#if busy}<Loader label="Creating…" size="sm" inline status={false} />{:else}Create password{/if}
          </GatedButton>
          {#if formError}<p class="form-error" id="si-form-error" role="alert">{formError}</p>{/if}
        </form>
        <div class="actions">
          <button type="button" class="link-btn" onclick={() => { mode = from; formError = ''; }}>Back</button>
        </div>
      {:else}
        <p class="lead">Use the invitation key the Administrator sent you and choose a password. Step 1 of setup.</p>
        <form novalidate onsubmit={accept} aria-describedby={formError ? 'si-form-error' : undefined}>
          <div class="field">
            <label for="si-email">Username</label>
            <input id="si-email" type="text" maxlength="254" autocomplete="username" autocapitalize="off" spellcheck="false" bind:value={username}
              aria-invalid={errors.name ? 'true' : undefined} aria-describedby={describedBy('si-name-hint', errors.name && 'si-name-error')} />
            <p class="hint" id="si-name-hint">If the Administrator gave you no username, use your email.</p>
            {#if errors.name}<p class="field-error" id="si-name-error">{errors.name}</p>{/if}
          </div>
          <div class="field">
            <label for="si-invite">Invitation key</label>
            <input id="si-invite" type="text" maxlength={CAPS.invitationKey} autocomplete="off" spellcheck="false" bind:value={invite}
              aria-invalid={errors.invite ? 'true' : undefined} aria-describedby={describedBy(errors.invite && 'si-invite-error')} />
            {#if errors.invite}<p class="field-error" id="si-invite-error">{errors.invite}</p>{/if}
          </div>
          <NewPasswordForm idPrefix="si" bind:password bind:again errors={{ password: errors.password, again: errors.again }} />
          <GatedButton enabled={inviteReady || busy} {busy} describedBy="si-rules-summary" onblocked={fixFocus}>
            {#if busy}<Loader label="Checking…" size="sm" inline status={false} />{:else}Accept invite{/if}
          </GatedButton>
          {#if formError}<p class="form-error" id="si-form-error" role="alert">{formError}</p>{/if}
        </form>
        <div class="actions">
          <button type="button" class="link-btn" onclick={toSignIn}>Back to sign in</button>
        </div>
      {/if}
    {/if}
  </section>
</main>

<style>
  .forgot { margin-top: 1rem; }
  .passkey-btn { margin-top: 0.75rem; }
  main.wide :global(.auth-card) { width: min(46rem, 100%); }
  .muted { color: var(--text-3); white-space: nowrap; }
  .panel > h1 { margin-bottom: 1.25rem; }
  .panel > .actions { margin-top: 1.25rem; padding-top: 1rem; border-top: 1px solid var(--t-hairline); }
  .link-btn:disabled { color: var(--text-3); cursor: not-allowed; text-decoration: none; }
</style>
