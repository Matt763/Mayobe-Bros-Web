<script lang="ts">
  // The code step of a sign-in or invite acceptance, after the password (Task 14b). The server emailed a code; main
  // keeps the password key and the challenge, so this screen sends only the codes. Three states:
  //   codes:    the emailed code, plus (sign-in with phone codes on) the phone code or, instead of it, a recovery code;
  //   fallback: the code email could not be sent (sign-in only): the phone code and a recovery code together;
  //   wait:     no code yet (one went out less than a minute ago): only "Send a new code" after the countdown.
  import { onDestroy, onMount, tick } from 'svelte';
  import { cms, safe, type Fail } from '../lib/cms';
  import { MESSAGES, asMe, codeMessage, codeWaitText, emailCodeProblem, type Me } from '../lib/forms';
  import { describedBy, focusFirstError } from '../lib/focus';
  import { syncState } from '../lib/stores';
  import type { CodeStep } from '../../shared/ipc';
  import type { CodeStart as Start } from '../lib/cms';

  let {
    kind,
    email,
    start,
    onSignedIn,
    onBack,
  }: {
    kind: 'login' | 'accept';
    email: string;
    start: Start;
    onSignedIn: (me: Me) => void;
    /** Back to the password form, with a message (or none). Main has already ended or been told to end the flow. */
    onBack: (message: string) => void;
  } = $props();

  // svelte-ignore state_referenced_locally
  let mode = $state<Start['mode']>(start.mode);
  // svelte-ignore state_referenced_locally
  let need = $state<CodeStep['need']>(start.mode === 'codes' ? start.need : { totp: kind === 'login', email: true });
  let useRecovery = $state(false);
  let emailCode = $state('');
  let phone = $state('');
  let recovery = $state('');
  let errors = $state<Record<string, string>>({});
  let formError = $state('');
  let note = $state(''); // a calm line (a new code was sent)
  let busy = $state(false);
  // svelte-ignore state_referenced_locally
  let left = $state(start.mode === 'codes' ? start.resendIn : start.mode === 'wait' ? start.retryAfter : 0);
  let live = $state(''); // the countdown for screen readers, at most every 15 s
  let timer: ReturnType<typeof setInterval> | null = null;

  const ORDER = ['phone', 'recovery', 'email'];
  const idOf = (k: string) => `cs-${k}`;
  const showPhone = $derived(mode === 'fallback' || (mode === 'codes' && need.totp && !useRecovery));
  const showRecovery = $derived(mode === 'fallback' || (mode === 'codes' && need.totp && useRecovery));
  const showEmail = $derived(mode === 'codes');
  const title = $derived(kind === 'accept' ? 'Check your email' : 'Enter your codes');

  function tickDown() {
    left = Math.max(0, left - 1);
    if (left === 0) {
      live = 'A new code can be sent now.';
      stop();
    } else if (left % 15 === 0) {
      live = codeWaitText(left);
    }
  }
  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }
  function countFrom(seconds: number) {
    stop();
    left = Math.max(0, Math.ceil(seconds));
    live = left > 0 ? codeWaitText(left) : '';
    if (left > 0) timer = setInterval(tickDown, 1000);
  }

  onMount(() => {
    // svelte-ignore state_referenced_locally
    countFrom(left);
    void focusFirst();
  });
  onDestroy(stop);

  async function focusFirst() {
    await tick();
    const first = mode === 'wait' ? 'cs-title' : idOf(showPhone ? 'phone' : showRecovery ? 'recovery' : 'email');
    document.getElementById(first)?.focus();
  }

  function upper(e: Event) {
    const el = e.currentTarget as HTMLInputElement;
    const at = el.selectionStart;
    const end = el.selectionEnd;
    el.value = el.value.toUpperCase();
    emailCode = el.value;
    if (at !== null && end !== null) el.setSelectionRange(at, end);
  }

  async function toggleRecovery() {
    useRecovery = !useRecovery;
    phone = '';
    recovery = '';
    errors = {};
    formError = '';
    await tick();
    document.getElementById(idOf(useRecovery ? 'recovery' : 'phone'))?.focus();
  }

  /** A new code (or the same one within its minute). */
  function asStep(v: unknown): CodeStep | null {
    const d = v as Partial<CodeStep> | null;
    return d && d.step === 'codes' && d.need && typeof d.resendIn === 'number' ? (d as CodeStep) : null;
  }

  async function failed(r: Fail, fallbackTry: boolean) {
    await syncState();
    if (r.error === 'mail_unavailable' && kind === 'accept') return onBack(MESSAGES.mailFailedAccept);
    if (r.error === 'mail_unavailable' && !fallbackTry) {
      // no code email: the phone code and a recovery code may stand in (main dropped the challenge)
      mode = 'fallback';
      emailCode = '';
      formError = MESSAGES.mailFailedSignIn;
      countFrom(0);
      return focusFirst();
    }
    if (r.error === 'mail_unavailable' && fallbackTry) {
      // the phone and recovery codes could not stand in either (the email setup is broken): only the owner can help
      formError = MESSAGES.mailSetup;
      return;
    }
    if (r.error === 'code_wait') {
      formError = codeMessage(r, { kind, fallback: fallbackTry });
      if (!fallbackTry) countFrom(typeof r.retryAfter === 'number' ? r.retryAfter : 60);
      return;
    }
    if (r.error === 'code_wrong' || r.error === 'code_expired' || r.error === 'network' || r.error === 'timeout' || r.error === 'busy') {
      formError = codeMessage(r, { kind, fallback: fallbackTry });
      if (r.error === 'code_expired') emailCode = '';
      if (mode !== 'wait') await focusFirst();
      return;
    }
    // locked, flow gone, a refused key, anything else: the flow is over in main; back to the password
    onBack(codeMessage(r, { kind, fallback: false }));
  }

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (busy || mode === 'wait') return;
    formError = '';
    note = '';
    const f: Record<string, string> = {};
    const p = phone.replace(/\s+/g, '');
    if (showPhone) {
      if (!p) f.phone = MESSAGES.codeRequired;
      else if (!/^\d{6}$/.test(p)) f.phone = MESSAGES.codeShape;
    }
    if (showRecovery && !recovery.trim()) f.recovery = MESSAGES.recoveryRequired;
    if (showEmail) {
      const bad = emailCodeProblem(emailCode);
      if (bad) f.email = bad;
    }
    errors = f;
    if (Object.keys(f).length) return focusFirstError(f, ORDER, idOf);
    const codes: { emailCode?: string; totp?: string; recovery?: string } = {};
    if (showEmail) codes.emailCode = emailCode;
    if (showPhone) codes.totp = p;
    if (showRecovery) codes.recovery = recovery.trim();
    const fallbackTry = mode === 'fallback';
    busy = true;
    const r = await safe(() => cms.submitCodes(codes));
    busy = false;
    phone = '';
    recovery = '';
    if (r.ok) {
      const m = asMe((r.data as { me?: unknown })?.me);
      if (m) {
        emailCode = '';
        stop();
        return onSignedIn(m);
      }
      const step = asStep(r.data);
      if (step) {
        // the email works again: a code went out (sign-in after a fallback, or the server asked for another code)
        mode = 'codes';
        need = step.need;
        emailCode = '';
        note = MESSAGES.codeSent;
        countFrom(step.resendIn);
        return focusFirst();
      }
      formError = MESSAGES.server;
      return;
    }
    await failed(r, fallbackTry);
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
      if (!step) {
        formError = MESSAGES.server;
        return;
      }
      const wasWaiting = mode !== 'codes';
      mode = 'codes';
      need = step.need;
      emailCode = '';
      note = MESSAGES.codeSent;
      countFrom(step.resendIn);
      if (wasWaiting) await focusFirst();
      return;
    }
    await failed(r, false);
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

<h1 id="cs-title" tabindex="-1">{title}</h1>
{#if mode === 'codes'}
  <p class="lead">A code was sent to <strong class="addr">{email}</strong>. It works for 10 minutes.</p>
{:else if mode === 'wait'}
  <p class="lead">A code went to <strong class="addr">{email}</strong> less than a minute ago. Send a new one when the wait is over.</p>
{/if}
{#if note}<p class="status" role="status">{note}</p>{/if}

<form novalidate onsubmit={submit} aria-describedby={formError ? 'cs-form-error' : undefined}>
  {#if showPhone}
    <div class="field">
      <label for="cs-phone">Code from your phone app</label>
      <input id="cs-phone" type="text" inputmode="numeric" autocomplete="off" maxlength="7" spellcheck="false" bind:value={phone}
        aria-invalid={errors.phone ? 'true' : undefined} aria-describedby={describedBy('cs-phone-hint', errors.phone && 'cs-phone-error')} />
      <p class="hint" id="cs-phone-hint">The 6 digits your authenticator app shows now.</p>
      {#if errors.phone}<p class="field-error" id="cs-phone-error">{errors.phone}</p>{/if}
    </div>
  {/if}
  {#if showRecovery}
    <div class="field">
      <label for="cs-recovery">Recovery code</label>
      <input id="cs-recovery" type="text" autocomplete="off" spellcheck="false" bind:value={recovery}
        aria-invalid={errors.recovery ? 'true' : undefined} aria-describedby={describedBy('cs-recovery-hint', errors.recovery && 'cs-recovery-error')} />
      <p class="hint" id="cs-recovery-hint">One of the codes you saved, like ABCD-EFGH. Each works once.</p>
      {#if errors.recovery}<p class="field-error" id="cs-recovery-error">{errors.recovery}</p>{/if}
    </div>
  {/if}
  {#if mode === 'codes' && need.totp}
    <div class="swap">
      <button type="button" class="link-btn" onclick={toggleRecovery}>
        {useRecovery ? 'Use the phone code instead' : 'Use a recovery code instead of the phone code'}
      </button>
    </div>
  {/if}
  {#if showEmail}
    <div class="field">
      <label for="cs-email">Code sent to {email}</label>
      <input id="cs-email" class="mail-code" type="text" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false"
        maxlength="11" value={emailCode} oninput={upper}
        aria-invalid={errors.email ? 'true' : undefined} aria-describedby={describedBy('cs-email-hint', errors.email && 'cs-email-error')} />
      <p class="hint" id="cs-email-hint">5 letters and digits, like K7P 3M. The email holds no link.</p>
      {#if errors.email}<p class="field-error" id="cs-email-error">{errors.email}</p>{/if}
    </div>
  {/if}
  {#if mode !== 'wait'}
    <button class="btn btn-primary btn-block" type="submit" disabled={busy}>
      {busy ? 'Checking…' : kind === 'accept' ? 'Accept invite' : 'Sign in'}
    </button>
  {/if}
  {#if formError}<p class="form-error" id="cs-form-error" role="alert">{formError}</p>{/if}
</form>

<div class="actions">
  <button type="button" class="btn btn-secondary" onclick={resend} disabled={busy || left > 0} aria-describedby="cs-wait">
    Send a new code{#if left > 0}<span class="count-down" aria-hidden="true">({left} s)</span>{/if}
  </button>
  <button type="button" class="link-btn" onclick={back}>{kind === 'accept' ? 'Back to the invite' : 'Back to sign in'}</button>
</div>
<p class="visually-hidden" id="cs-wait" aria-live="polite">{live}</p>

<style>
  .addr { color: var(--text); font-weight: 600; overflow-wrap: anywhere; }
  .swap { margin: -0.4rem 0 1rem; }
  .mail-code { font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; letter-spacing: 0.12em; font-size: 1.125rem; }
  .status { margin: 0 0 1rem; }
  .count-down { font-variant-numeric: tabular-nums; }
  h1:focus { outline: none; }
</style>
