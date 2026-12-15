<script lang="ts">
  import Loader from '../../ui/Loader.svelte';
  // The authenticator (TOTP): a QR of the otpauth address, the secret as grouped text with a Copy button, and the field
  // for the authenticator OTP. During setup it asks the server for a secret itself; "Set up a new authenticator" in
  // Account & Security passes the secret it got with the password and an OTP (`initial`), and is told when the setup
  // key expired (`onExpired`) because a new one needs the password again.
  import { onMount, tick } from 'svelte';
  import QRCode from 'qrcode';
  import { cms, safe } from '../../lib/cms';
  import { MESSAGES, generalMessage, groupSecret, waitText } from '../../lib/forms';
  import { normalise, totpProblem } from '../../lib/otp';
  import { describedBy } from '../../lib/focus';
  import { syncState } from '../../lib/stores';

  let {
    onDone,
    initial = null,
    onExpired,
    title = 'Turn on the authenticator',
    confirmRoute = 'me.totpConfirm',
  }: {
    onDone: (codes: string[]) => void;
    initial?: { secret: string; uri: string } | null;
    onExpired?: () => void;
    title?: string;
    /** The route that takes the first OTP of the new seed (Account uses the account route of the same meaning). */
    confirmRoute?: 'me.totpConfirm' | 'me.authenticatorConfirm';
  } = $props();

  let secret = $state('');
  let qr = $state('');
  let loadError = $state('');
  let code = $state('');
  let error = $state('');
  let copied = $state('');
  let busy = $state(false);

  async function show(d: { secret?: unknown; uri?: unknown } | null) {
    if (typeof d?.secret !== 'string' || typeof d?.uri !== 'string' || !d.uri.startsWith('otpauth://totp/')) {
      loadError = MESSAGES.server;
      return;
    }
    secret = d.secret;
    qr = await QRCode.toDataURL(d.uri, { errorCorrectionLevel: 'M', margin: 2, width: 200, color: { dark: '#000000', light: '#ffffff' } });
  }

  async function start() {
    loadError = '';
    const r = await safe(() => cms.call('me.totpStart', {}, {}));
    if (!r.ok) {
      loadError = generalMessage(r);
      await syncState();
      return;
    }
    await show(r.data as { secret?: unknown; uri?: unknown });
  }

  onMount(() => {
    void (initial ? show(initial) : start());
  });

  async function copy() {
    copied = '';
    try {
      await cms.copyText(secret, true);
      copied = MESSAGES.copiedSecret;
    } catch {
      // no clipboard permission: select the text so Ctrl+C works
      const el = document.getElementById('totp-secret');
      if (el) {
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        copied = 'Selected. Press Ctrl+C to copy.';
      }
    }
  }

  async function confirm(e: SubmitEvent) {
    e.preventDefault();
    if (busy) return;
    const c = normalise(code);
    error = totpProblem(code) ?? '';
    if (error) {
      document.getElementById('totp-code')?.focus();
      return;
    }
    busy = true;
    const r = await safe(() => cms.call(confirmRoute, {}, { code: c }));
    busy = false;
    code = '';
    if (r.ok) {
      const codes = (r.data as { recoveryCodes?: unknown })?.recoveryCodes;
      if (Array.isArray(codes) && codes.every((x) => typeof x === 'string')) onDone(codes as string[]);
      else error = MESSAGES.server;
      return;
    }
    if (r.status === 429) error = waitText(r.retryAfter);
    else if (r.error === 'code_expired') {
      error = MESSAGES.setupExpired;
      if (onExpired) return onExpired();
      await start();
    } else if (r.error === 'code_invalid') error = MESSAGES.setupWrong;
    else error = generalMessage(r);
    await syncState();
    await tick();
    document.getElementById('totp-code')?.focus();
  }
</script>

<h2 id="step-title" tabindex="-1" aria-describedby="step-lead">{title}</h2>
<p class="lead" id="step-lead">Everyone signs in with a password and a one-time password (OTP) from an authenticator app on their phone.</p>

{#if loadError}
  <p class="form-error" role="alert">{loadError}</p>
  <div class="actions"><button type="button" class="btn btn-secondary" onclick={start}>Try again</button></div>
{:else}
  <div class="pair">
    <div class="qr">
      {#if qr}
        <img src={qr} width="200" height="200" alt="QR code for your authenticator app" />
      {:else}
        <div class="qr-wait" aria-hidden="true"></div>
      {/if}
    </div>
    <div>
      <p class="how">Scan the QR code with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Aegis). No camera? Type this key in the app instead:</p>
      <p class="secret-row">
        <code id="totp-secret" data-testid="totp-secret" aria-label="Setup key">{groupSecret(secret)}</code>
        <button type="button" class="btn btn-secondary" onclick={copy} disabled={!secret}>Copy key</button>
      </p>
      <p class="status" role="status">{copied}</p>
    </div>
  </div>

  <form novalidate onsubmit={confirm}>
    <div class="field code">
      <label for="totp-code">Authenticator OTP</label>
      <input id="totp-code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="7" bind:value={code}
        aria-invalid={error ? 'true' : undefined} aria-describedby={describedBy(error && 'totp-error')} />
      {#if error}<p class="field-error" id="totp-error" role="alert">{error}</p>{/if}
    </div>
    <button class="btn btn-primary" type="submit" disabled={busy || !secret}>{#if busy}<Loader label="Checking…" size="sm" inline status={false} />{:else}Turn on{/if}</button>
  </form>
{/if}

<style>
  .pair { display: grid; grid-template-columns: auto 1fr; gap: 1.5rem; align-items: start; margin-bottom: 1.5rem; }
  .qr img, .qr-wait { display: block; width: 200px; height: 200px; border-radius: 8px; background: #ffffff; }
  .qr-wait { background: var(--bg-alt); }
  .how { margin: 0 0 0.75rem; color: var(--text-2); }
  .secret-row { display: flex; flex-wrap: wrap; gap: 0.75rem; align-items: center; margin: 0 0 0.5rem; }
  code {
    padding: 0.4rem 0.6rem;
    font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
    font-size: 1rem;
    letter-spacing: 0.04em;
    background: var(--bg-alt);
    border-radius: 6px;
    user-select: all;
  }
  .code { max-width: 14rem; }
  .code input { font-size: 1.25rem; letter-spacing: 0.2em; font-variant-numeric: tabular-nums; }
  @media (max-width: 36rem) { .pair { grid-template-columns: 1fr; } }
</style>
