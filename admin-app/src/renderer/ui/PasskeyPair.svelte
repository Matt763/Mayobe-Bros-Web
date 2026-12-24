<script lang="ts">
  // What the person sees while a browser page does the passkey ceremony: the QR code of the page's link (the link only: the number
  // is never in it), a short copyable link, the 6-digit number in large type to type on that page, who the request came from,
  // and the time left. Used by the sign-in and by "Add a passkey". The number and the link are shown with plain text, never markup.
  import QRCode from 'qrcode';
  import { cms } from '../lib/cms';
  import { PASSKEY_TEXT, clock, fromLine, numberGroups, type Pairing } from '../lib/passkeys';
  import Icon from './Icon.svelte';

  let { pairing, left, total, kind, onCancel }: { pairing: Pairing; left: number; total: number; kind: 'login' | 'register'; onCancel: () => void } = $props();

  let qr = $state('');
  let copied = $state('');
  $effect(() => {
    const url = pairing.url;
    let live = true;
    // error correction M, a quiet border: the link is about 90 characters, a version-5 symbol
    QRCode.toDataURL(url, { errorCorrectionLevel: 'M', margin: 2, width: 220, color: { dark: '#000000', light: '#ffffff' } }).then((u) => {
      if (live) qr = u;
    }).catch(() => {
      if (live) qr = '';
    });
    return () => { live = false; };
  });

  async function copy() {
    await cms.copyText(pairing.url, true); // the link is a one-time secret: the clipboard is cleared after 60 seconds
    copied = PASSKEY_TEXT.linkCopied;
  }

  const low = $derived(left <= 20);
  const share = $derived(total > 0 ? Math.max(0, Math.min(1, left / total)) : 0);
  const who = $derived(fromLine(pairing.from));
</script>

<div class="pk-wrap"><div class="pk-pair" data-testid="passkey-pair" data-kind={kind}>
  <div class="pk-qr">
    {#if qr}
      <img src={qr} width="220" height="220" alt="QR code of the page link" data-testid="passkey-qr" data-qr-text={pairing.url} />
    {:else}
      <div class="pk-qr-wait" aria-hidden="true"></div>
    {/if}
  </div>
  <div class="pk-side">
    <p class="pk-lead">{kind === 'login' ? PASSKEY_TEXT.signInLead : PASSKEY_TEXT.addPairLead}</p>
    <p class="pk-number-label" id="pk-number-label">{PASSKEY_TEXT.numberLabel}</p>
    <p class="pk-number" data-testid="passkey-number" aria-labelledby="pk-number-label" aria-label={`Number ${pairing.number.split('').join(' ')}`}>{numberGroups(pairing.number)}</p>
    {#if pairing.label}<p class="pk-fact" data-testid="passkey-label">{kind === 'login' ? 'This computer' : 'New passkey'}: {pairing.label}</p>{/if}
    {#if who}<p class="pk-fact" data-testid="passkey-from">{who}</p>{/if}
    <div class="pk-link">
      <code data-testid="passkey-link" title={pairing.url}>{pairing.url}</code>
      <div class="pk-link-actions">
        <button type="button" class="btn btn-secondary btn-sm" onclick={copy}><Icon name="copy" size={16} />{PASSKEY_TEXT.copyLink}</button>
        <a class="btn btn-secondary btn-sm" href={pairing.url} target="_blank" rel="noopener noreferrer" data-testid="passkey-open">{PASSKEY_TEXT.openLink}</a>
      </div>
      <p class="status" role="status">{copied}</p>
    </div>
    <div class="pk-time" class:low>
      <div class="pk-track" aria-hidden="true"><div class="pk-bar" style:transform={`scaleX(${share})`}></div></div>
      <p class="pk-left" role="timer" aria-label="Time left" data-testid="passkey-countdown">{clock(left)}</p>
    </div>
    <p class="pk-status" role="status" data-testid="passkey-status">{PASSKEY_TEXT.waiting}</p>
    <button type="button" class="link-btn" data-testid="passkey-cancel" onclick={onCancel}>{PASSKEY_TEXT.cancel}</button>
  </div>
</div></div>

<style>
  .pk-wrap { container-type: inline-size; }
  .pk-pair { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 1.5rem; align-items: start; }
  .pk-qr img, .pk-qr-wait { display: block; width: 220px; height: 220px; border-radius: var(--radius-sm); background: #ffffff; }
  .pk-qr-wait { background: var(--bg-alt); }
  .pk-lead { margin: 0 0 0.75rem; color: var(--text-2); }
  .pk-number-label { margin: 0; font-weight: 500; color: var(--text); }
  .pk-number {
    margin: 0.125rem 0 0.5rem; font-size: 2.75rem; line-height: 1.1; font-weight: 500; letter-spacing: 0.1em; white-space: nowrap;
    font-variant-numeric: tabular-nums; font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; color: var(--text);
  }
  .pk-fact { margin: 0 0 0.25rem; color: var(--text-2); font-size: 0.9375rem; overflow-wrap: anywhere; }
  .pk-link { margin: 0.75rem 0; display: grid; gap: 0.5rem; }
  .pk-link code {
    display: block; padding: 0.5rem 0.5rem; font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; font-size: 0.8125rem;
    background: var(--bg-alt); border-radius: 6px; user-select: all; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text);
  }
  .pk-link-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; }
  .pk-link .status { min-height: 1.25rem; margin: 0; }
  .pk-time { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 0.75rem; margin: 0.5rem 0; }
  .pk-track { height: 6px; border-radius: 4px; background: var(--line-soft); overflow: hidden; }
  .pk-bar { height: 100%; transform-origin: left center; background: var(--link); transition: transform 1s linear; }
  .pk-time.low .pk-bar { background: var(--err); }
  .pk-left { margin: 0; font-variant-numeric: tabular-nums; font-weight: 500; color: var(--text); min-width: 3rem; text-align: right; }
  .pk-time.low .pk-left { color: var(--err); }
  .pk-status { margin: 0 0 0.75rem; color: var(--text-2); }
  /* narrow room (the Account card, a small window): the picture above, the words under it */
  @container (max-width: 34rem) { .pk-pair { grid-template-columns: 1fr; } .pk-qr img, .pk-qr-wait { margin: 0 auto; } }
  @media (prefers-reduced-motion: reduce) { .pk-bar { transition: none; } }
</style>
