<script lang="ts">
  import Loader from '../ui/Loader.svelte';
  // "Sign in with a passkey": main starts a pairing (the poll secret stays in main), this screen shows the QR code of the page link,
  // the 6-digit number to type on that page, who the request came from and the time left (2 minutes), and asks main every 2
  // seconds. Results are plain: Signed in, Timed out, Not approved. A computer this person never used still needs an email OTP
  // after the passkey. The person's name is shown on success so they can see WHO they were signed in as.
  import { onDestroy, onMount, tick } from 'svelte';
  import { cms, safe } from '../lib/cms';
  import { asMe, type Me } from '../lib/forms';
  import { PASSKEY_TEXT, asPairing, passkeyMessage, type Pairing } from '../lib/passkeys';
  import { emailOtpProblem, normalise } from '../lib/otp';
  import PasskeyPair from '../ui/PasskeyPair.svelte';

  let { onSignedIn, onBack }: { onSignedIn: (me: Me, usedBackup: boolean) => void; onBack: () => void } = $props();

  type Stage = 'starting' | 'waiting' | 'email' | 'done' | 'timed_out' | 'not_approved' | 'failed';
  let stage = $state<Stage>('starting');
  let pairing = $state<Pairing | null>(null);
  let left = $state(0);
  let total = $state(120);
  let message = $state('');
  let masked = $state('');
  let otp = $state('');
  let busy = $state(false);
  let who = $state('');
  /** Seconds until another email OTP may be asked for (the server sends one a minute). */
  let wait = $state(0);
  let waitTimer: ReturnType<typeof setInterval> | null = null;
  let endsAt = 0;
  let tick1: ReturnType<typeof setInterval> | null = null;
  let poller: ReturnType<typeof setTimeout> | null = null;
  let gone = false;

  function stopTimers() {
    if (tick1) clearInterval(tick1);
    if (poller) clearTimeout(poller);
    if (waitTimer) clearInterval(waitTimer);
    tick1 = null;
    poller = null;
    waitTimer = null;
  }

  function startWait(seconds: number) {
    if (waitTimer) clearInterval(waitTimer);
    wait = Math.max(1, Math.min(3600, Math.ceil(seconds)));
    waitTimer = setInterval(() => {
      wait = Math.max(0, wait - 1);
      if (wait === 0 && waitTimer) { clearInterval(waitTimer); waitTimer = null; }
    }, 1000);
  }

  async function start() {
    stopTimers();
    stage = 'starting';
    message = '';
    otp = '';
    const r = await safe(() => cms.passkey('begin'));
    if (gone) return;
    const p = r.ok ? asPairing(r.data) : null;
    if (!p) {
      stage = 'failed';
      message = r.ok ? PASSKEY_TEXT.generic : passkeyMessage(r);
      return;
    }
    pairing = p;
    total = p.expiresIn;
    endsAt = Date.now() + p.expiresIn * 1000;
    left = p.expiresIn;
    stage = 'waiting';
    tick1 = setInterval(() => {
      left = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
      if (left === 0 && stage === 'waiting') ended('timed_out'); // 0:00 ends the polling on its own; no more asks
    }, 1000);
    schedule();
  }

  function schedule() {
    if (poller) clearTimeout(poller);
    poller = setTimeout(poll, 2000);
  }

  function ended(next: Stage) {
    stopTimers();
    stage = next;
    pairing = null;
    void cms.passkey('cancel');
  }

  async function poll() {
    if (gone || (stage !== 'waiting' && stage !== 'email')) return;
    if (stage === 'email') return;
    const r = await safe(() => cms.passkey('poll'));
    if (gone || stage !== 'waiting') return;
    if (!r.ok) {
      if (r.error === 'network' || r.error === 'timeout') return schedule();
      message = r.error === 'flow_gone' ? PASSKEY_TEXT.timedOut : passkeyMessage(r);
      return ended(r.error === 'flow_gone' ? 'timed_out' : 'failed');
    }
    const d = r.data as { status?: unknown; me?: unknown } | null;
    if (d?.status === 'signed_in') return signed(d.me);
    if (d?.status === 'expired') return ended('timed_out');
    if (d?.status === 'failed') return ended('not_approved');
    if (d?.status === 'device_otp') return toEmail();
    schedule();
  }

  function signed(raw: unknown) {
    const m = asMe(raw);
    stopTimers();
    pairing = null; // the link and the number are not kept once the sign-in is done
    if (!m) {
      stage = 'failed';
      message = PASSKEY_TEXT.generic;
      return;
    }
    stage = 'done';
    who = m.name || m.username || m.email;
    // "Signed in." with the person's name is shown for a moment; the app opens when the shell is ready
    setTimeout(() => { if (!gone) onSignedIn(m, false); }, 700);
  }

  async function toEmail() {
    stopTimers();
    pairing = null; // the QR code, the link and the number leave the screen's state before the email OTP step
    stage = 'email';
    await sendEmail();
  }

  /** Asks the server to send the email OTP (it sends one a minute); an early ask shows the wait and a button for later. */
  async function sendEmail() {
    message = '';
    const r = await safe(() => cms.passkey('deviceOtp'));
    if (gone) return;
    const d = r.ok ? (r.data as { status?: unknown; masked?: unknown } | null) : null;
    if (d?.status === 'email') {
      masked = typeof d.masked === 'string' ? d.masked : masked;
      startWait(60);
    } else if (!r.ok && r.error === 'otp_wait') {
      startWait(typeof r.retryAfter === 'number' ? r.retryAfter : 60);
      message = `An email one-time password (OTP) went out a moment ago. Check your inbox, or ask for another in ${wait} seconds.`;
    } else if (!r.ok && (r.error === 'email_otp_expired' || r.error === 'flow_gone')) {
      return ended('timed_out');
    } else if (!r.ok) {
      message = passkeyMessage(r);
    }
    await tick();
    document.getElementById('pk-email-otp')?.focus();
  }

  async function finishEmail(e: SubmitEvent) {
    e.preventDefault();
    if (busy || emailOtpProblem(otp)) return;
    busy = true;
    message = '';
    const given = normalise(otp);
    otp = '';
    const r = await safe(() => cms.passkey('deviceOtp', given));
    busy = false;
    if (gone) return;
    if (r.ok) {
      const d = r.data as { status?: unknown; me?: unknown } | null;
      if (d?.status === 'signed_in') return signed(d.me);
      message = PASSKEY_TEXT.generic;
      return;
    }
    message = passkeyMessage(r);
    if (r.error === 'email_otp_expired' || r.error === 'flow_gone') return ended('timed_out');
    await tick();
    document.getElementById('pk-email-otp')?.focus();
  }

  async function cancel() {
    gone = true;
    stopTimers();
    await cms.passkey('cancel');
    onBack();
  }

  onMount(() => {
    void start();
  });
  onDestroy(() => {
    gone = true;
    stopTimers();
    void cms.passkey('cancel');
  });
</script>

<h1 id="si-title" tabindex="-1">{PASSKEY_TEXT.signInTitle}</h1>
{#if stage === 'starting'}
  <p class="lead" role="status"><Loader label="Starting…" size="sm" inline /></p>
{:else if stage === 'waiting' && pairing}
  <PasskeyPair {pairing} {left} {total} kind="login" onCancel={cancel} />
{:else if stage === 'email'}
  <p class="lead" role="status">{PASSKEY_TEXT.emailLead}{#if masked} <span class="muted">{masked}</span>{/if}. {PASSKEY_TEXT.emailAsk}</p>
  <form novalidate onsubmit={finishEmail}>
    <div class="field">
      <label for="pk-email-otp">{PASSKEY_TEXT.emailField}</label>
      <input id="pk-email-otp" type="text" maxlength="16" autocomplete="off" autocapitalize="characters" spellcheck="false" bind:value={otp} />
    </div>
    <button type="submit" class="btn btn-primary" disabled={busy || emailOtpProblem(otp) !== null}>{PASSKEY_TEXT.emailGo}</button>
    {#if message}<p class="form-error" role="alert">{message}</p>{/if}
  </form>
  <div class="actions">
    <button type="button" class="link-btn" disabled={wait > 0} data-testid="passkey-email-again" onclick={sendEmail}>{wait > 0 ? `Send it again in ${wait}s` : 'Send it again'}</button>
    <button type="button" class="link-btn" onclick={cancel}>{PASSKEY_TEXT.cancel}</button>
  </div>
{:else if stage === 'done'}
  <p class="result ok" role="status" data-testid="passkey-result">{PASSKEY_TEXT.signedIn}{#if who} <span class="muted">{who}</span>{/if}</p>
{:else}
  <p class="result bad" role="alert" data-testid="passkey-result">
    {stage === 'timed_out' ? PASSKEY_TEXT.timedOut : stage === 'not_approved' ? PASSKEY_TEXT.notApproved : message || PASSKEY_TEXT.generic}
  </p>
  <div class="actions">
    <button type="button" class="btn btn-primary" data-testid="passkey-again" onclick={start}>{PASSKEY_TEXT.startAgain}</button>
    <button type="button" class="link-btn" onclick={cancel}>{PASSKEY_TEXT.back}</button>
  </div>
{/if}

<style>
  .muted { color: var(--text-3); }
  .result { margin: 0 0 1rem; font-size: 1.125rem; font-weight: 600; color: var(--text); }
  .result.ok { color: var(--ok); }
  .result.bad { color: var(--err); }
</style>
