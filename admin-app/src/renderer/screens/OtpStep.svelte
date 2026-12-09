<script module lang="ts">
  import type { OtpStep } from '../../shared/ipc';
  /** How the OTP step opens: main's step, or a wait before the first email OTP may go out (an invite). */
  export type Start = OtpStep | { step: 'wait'; email: string; retryAfter: number; hourly: boolean };
</script>

<script lang="ts">
  // The one-time password (OTP) steps after the password (owner's decisions 2026-12-09). Main keeps the password key
  // and the challenge; this screen sends one OTP at a time. Stages:
  //   totp:  the authenticator OTP, or a backup OTP instead of it;
  //   email: the email OTP (only on a new computer, a removed one, or one whose last email OTP is over 30 days old),
  //          with a resend after the server's wait ("Resend in m:ss"; "Next email OTP in N min." at the hourly cap);
  //   hatch: the email could not be sent for a passing reason: the other OTP (a backup OTP after the authenticator
  //          OTP, or the authenticator OTP after a backup OTP) stands in for the email OTP.
  import { onDestroy, onMount, tick } from 'svelte';
  import { cms, safe, type Fail } from '../lib/cms';
  import { MESSAGES, asMe, signInMessage, type Me } from '../lib/forms';
  import {
    OTP_TEXT, OTP_LEAD, KEEPS_FLOW, backupProblem, emailOtpProblem, formatWait, nextEmailText, otpMessage, resendText, totpProblem,
    worksFor,
  } from '../lib/otp';
  import { describedBy } from '../lib/focus';
  import { syncState } from '../lib/stores';
  import Icon from '../ui/Icon.svelte';

  let {
    kind,
    start,
    onSignedIn,
    onBack,
  }: {
    kind: 'login' | 'accept';
    start: Start;
    onSignedIn: (me: Me, usedBackup: boolean) => void;
    /** Back to the password form, with a message (or none). Main has already ended or been told to end the flow. */
    onBack: (message: string) => void;
  } = $props();

  // svelte-ignore state_referenced_locally
  let stage = $state<'totp' | 'email' | 'hatch'>(start.step === 'totp' ? 'totp' : 'email');
  // svelte-ignore state_referenced_locally
  let emailNext = $state(start.step === 'totp' ? start.emailNext : false);
  // svelte-ignore state_referenced_locally
  let masked = $state(start.step === 'email' ? start.masked : '');
  // svelte-ignore state_referenced_locally
  let sent = $state(start.step === 'email' ? start.sent : false);
  // svelte-ignore state_referenced_locally
  let expiresIn = $state(start.step === 'email' ? start.expiresIn : 0);
  let useBackup = $state(false);
  /** In the hatch: which OTP stands in for the email OTP. */
  let hatchKind = $state<'backup' | 'totp'>('backup');
  let value = $state('');
  let error = $state('');
  let formError = $state('');
  let note = $state('');
  let busy = $state(false);
  let left = $state(0);
  let hourly = $state(false);
  let live = $state('');
  let timer: ReturnType<typeof setInterval> | null = null;

  /** What the one field takes now. */
  const field = $derived<'totp' | 'backup' | 'emailOtp'>(
    stage === 'totp' ? (useBackup ? 'backup' : 'totp') : stage === 'hatch' ? hatchKind : 'emailOtp',
  );
  const heading = $derived(field === 'emailOtp' ? 'Email OTP' : field === 'backup' ? 'Backup OTP' : 'Authenticator OTP');
  const icon = $derived(field === 'emailOtp' ? 'mail' : field === 'backup' ? 'key-round' : 'smartphone');

  function tickDown() {
    left = Math.max(0, left - 1);
    if (left === 0) {
      live = OTP_TEXT.canSend;
      stop();
    } else if (left % 15 === 0) {
      live = waitLine(left);
    }
  }
  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }
  function countFrom(seconds: number, isHourly = false) {
    stop();
    hourly = isHourly;
    left = Math.max(0, Math.ceil(seconds));
    live = left > 0 ? waitLine(left) : '';
    if (left > 0) timer = setInterval(tickDown, 1000);
  }
  const waitLine = (s: number) => (hourly ? nextEmailText(s) : resendText(s));

  onMount(() => {
    if (start.step === 'email') countFrom(start.resendIn);
    else if (start.step === 'wait') {
      countFrom(start.retryAfter, start.hourly);
      if (start.hourly) formError = nextEmailText(start.retryAfter);
    }
    void focusField();
  });
  onDestroy(stop);

  async function focusField() {
    await tick();
    const el = document.getElementById('otp-value') ?? document.getElementById('otp-title');
    el?.focus();
  }

  /** Spaces and dashes may be typed or pasted; letters show in capitals (the email OTP and backup OTPs). */
  function typed(e: Event) {
    const el = e.currentTarget as HTMLInputElement;
    if (field === 'totp') {
      value = el.value;
      return;
    }
    const at = el.selectionStart;
    const end = el.selectionEnd;
    el.value = el.value.toUpperCase();
    value = el.value;
    if (at !== null && end !== null) el.setSelectionRange(at, end);
  }

  async function toggleBackup() {
    useBackup = !useBackup;
    value = '';
    error = '';
    formError = '';
    await focusField();
  }

  function asStep(v: unknown): OtpStep | null {
    const d = v as Partial<OtpStep> | null;
    if (d?.step === 'totp' && typeof d.emailNext === 'boolean') return d as OtpStep;
    if (d?.step === 'email' && typeof d.resendIn === 'number') return d as OtpStep;
    return null;
  }

  async function next(step: OtpStep) {
    value = '';
    error = '';
    if (step.step === 'totp') {
      stage = 'totp';
      emailNext = step.emailNext;
    } else {
      const wasEmail = stage === 'email';
      const sentBefore = sent;
      stage = 'email';
      masked = step.masked;
      sent = step.sent;
      expiresIn = step.expiresIn;
      // "new" only when this sign-in had already sent one (M-4)
      if (wasEmail && step.sent) note = sentBefore ? OTP_TEXT.sent : OTP_TEXT.firstSent;
      countFrom(step.resendIn);
    }
    await focusField();
  }

  async function failed(r: Fail) {
    await syncState();
    if (r.error === 'otp_wait') {
      const wait = typeof r.retryAfter === 'number' ? r.retryAfter : 60;
      if (r.flowEnded) return onBack(nextEmailText(wait));
      stage = 'email';
      countFrom(wait, r.hourly === true);
      formError = r.hourly === true ? nextEmailText(wait) : '';
      return;
    }
    if (r.error === 'mail_unavailable') {
      if (kind === 'accept') return onBack(OTP_TEXT.mailSetup);
      if (r.hatch === 'backup' || r.hatch === 'totp') {
        stage = 'hatch';
        hatchKind = r.hatch;
        value = '';
        formError = r.hatch === 'backup' ? OTP_TEXT.mailHatch : OTP_TEXT.mailHatchTotp;
        countFrom(0);
        return focusField();
      }
      stage = 'email';
      sent = false;
      formError = OTP_TEXT.mailSetup;
      countFrom(0);
      return;
    }
    const message = otpMessage(r) ?? signInMessage(r);
    if (r.error === 'email_otp_expired') {
      // the challenge lives on: Resend sends a new one at once (M-3)
      value = '';
      error = message;
      countFrom(0);
      return focusField();
    }
    if (r.error === 'hatch_closed') {
      // the email can go out again: the backup OTP was not used (M-6)
      stage = 'email';
      sent = false;
      value = '';
      formError = message;
      countFrom(0);
      return;
    }
    if (KEEPS_FLOW.has(r.error)) {
      if (r.error.endsWith('_wrong') || r.error === 'totp_used') error = message;
      else formError = message;
      return focusField();
    }
    // an expired step, a lockout, a refused key, anything else: the flow is over in main; back to the password
    onBack(message);
  }

  function problem(): string | null {
    if (field === 'totp') return totpProblem(value);
    if (field === 'backup') return backupProblem(value);
    return emailOtpProblem(value);
  }

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (busy) return;
    formError = '';
    note = '';
    const bad = problem();
    error = bad ?? '';
    if (bad) return focusField();
    busy = true;
    const r = await safe(() => cms.submitCodes({ [field]: value }));
    busy = false;
    if (r.ok) {
      const d = r.data as { me?: unknown; usedBackup?: unknown };
      const m = asMe(d?.me);
      if (m) {
        value = '';
        stop();
        return onSignedIn(m, d.usedBackup === true);
      }
      const step = asStep(r.data);
      if (step) return next(step);
      formError = MESSAGES.server;
      return;
    }
    await failed(r);
  }

  async function resend() {
    if (busy || left > 0) return;
    formError = '';
    note = '';
    busy = true;
    const r = await safe(() => cms.resendCode());
    busy = false;
    if (r.ok) {
      const step = asStep(r.data);
      if (step) {
        stage = 'email';
        return next(step);
      }
      formError = MESSAGES.server;
      return;
    }
    await failed(r);
  }

  async function back() {
    stop();
    await safe(async () => {
      await cms.cancelSignIn();
      return { ok: true, data: null };
    });
    onBack('');
  }
</script>

<div class="otp-head">
  <span class="otp-icon"><Icon name={icon} size={22} /></span>
  <h1 id="otp-title" tabindex="-1" aria-describedby="otp-lead">{heading}</h1>
</div>
{#if stage === 'totp'}
  <p class="lead" id="otp-lead">
    {useBackup ? OTP_LEAD.totpBackup : OTP_LEAD.totp}
    {#if emailNext}{OTP_LEAD.emailNext}{/if}
  </p>
{:else if stage === 'email'}
  {#if sent}
    <p class="lead" id="otp-lead">A one-time password (OTP) was sent to <strong class="addr">{masked}</strong>. It works for {worksFor(expiresIn)}.</p>
  {:else}
    <p class="lead" id="otp-lead">{OTP_LEAD.emailWait}</p>
  {/if}
{:else}
  <p class="lead" id="otp-lead">{hatchKind === 'backup' ? OTP_LEAD.hatchBackup : OTP_LEAD.hatchTotp}</p>
{/if}
{#if note}<p class="status" role="status">{note}</p>{/if}

<form novalidate onsubmit={submit} aria-describedby={formError ? 'otp-form-error' : undefined}>
  {#if stage !== 'email' || sent}
    <div class="field">
      <label for="otp-value">{heading}</label>
      {#if field === 'totp'}
        <input id="otp-value" class="otp-input" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="7"
          spellcheck="false" value={value} oninput={typed}
          aria-invalid={error ? 'true' : undefined} aria-describedby={describedBy('otp-hint', error && 'otp-error')} />
        <p class="hint" id="otp-hint">6 digits. A new one shows every 30 seconds.</p>
      {:else if field === 'backup'}
        <input id="otp-value" class="otp-input" type="text" autocomplete="one-time-code" autocapitalize="characters" maxlength="20"
          spellcheck="false" value={value} oninput={typed}
          aria-invalid={error ? 'true' : undefined} aria-describedby={describedBy('otp-hint', error && 'otp-error')} />
        <p class="hint" id="otp-hint">13 letters and digits, like ABCD-EFGH-JKMNP. Each one works once.</p>
      {:else}
        <input id="otp-value" class="otp-input" type="text" autocomplete="one-time-code" autocapitalize="characters" maxlength="11"
          spellcheck="false" value={value} oninput={typed}
          aria-invalid={error ? 'true' : undefined} aria-describedby={describedBy('otp-hint', error && 'otp-error')} />
        <p class="hint" id="otp-hint">5 letters and digits, like K7P 3M. The email holds no link.</p>
      {/if}
      {#if error}<p class="field-error" id="otp-error">{error}</p>{/if}
    </div>
    {#if stage === 'totp'}
      <div class="swap">
        <button type="button" class="link-btn" onclick={toggleBackup}>
          {useBackup ? 'Use the authenticator OTP instead' : 'Lost your phone? Use a backup OTP'}
        </button>
      </div>
    {/if}
    <button class="btn btn-primary btn-block" type="submit" disabled={busy}>
      {busy ? 'Checking…' : kind === 'accept' ? 'Accept invite' : 'Continue'}
    </button>
  {/if}
  {#if formError}<p class="form-error" id="otp-form-error" role="alert">{formError}</p>{/if}
</form>

<div class="actions">
  {#if stage === 'email'}
    <button type="button" class="btn btn-secondary" onclick={resend} disabled={busy || left > 0} aria-describedby="otp-wait">
      {#if left > 0}<span class="count-down">{hourly ? `Next email OTP in ${formatWait(left)}` : resendText(left)}</span>{:else}Resend email OTP{/if}
    </button>
  {/if}
  <button type="button" class="link-btn" onclick={back}>{kind === 'accept' ? 'Back to the invite' : 'Back to sign in'}</button>
</div>
<p class="visually-hidden" id="otp-wait" aria-live="polite">{live}</p>

<style>
  .otp-head { display: flex; align-items: center; gap: 0.65rem; margin-bottom: 0.5rem; }
  .otp-head h1 { margin: 0; }
  .otp-icon {
    display: grid; place-items: center; width: 2.4rem; height: 2.4rem; flex: none;
    color: var(--link); background: var(--soft); border-radius: 10px;
  }
  .addr { color: var(--text); font-weight: 600; overflow-wrap: anywhere; }
  .swap { margin: -0.4rem 0 1rem; }
  .otp-input { font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; letter-spacing: 0.12em; font-size: 1.125rem; }
  .status { margin: 0 0 1rem; }
  .count-down { font-variant-numeric: tabular-nums; }
  h1:focus { outline: none; }
</style>
