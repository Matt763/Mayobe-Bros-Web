<script lang="ts">
  // "Confirm it is you": the authenticator OTP that opens a 5-minute window for account changes (me.stepUp). Mount it to ask; it
  // calls exactly one of onDone (the window is open) or onCancel. The OTP is never kept: the field is cleared after every try,
  // on cancel and when the app locks (the Dialog cancels on a lock).
  import { onDestroy } from 'svelte';
  import { CAPS } from '../../shared/caps';
  import { cms, safe } from '../lib/cms';
  import { ACCOUNT_TEXT, accountMessage } from '../lib/account';
  import { normalise, totpProblem } from '../lib/otp';
  import { describedBy } from '../lib/focus';
  import { syncState } from '../lib/stores';
  import Dialog from '../ui/Dialog.svelte';
  import Button from '../ui/Button.svelte';
  import Loader from '../ui/Loader.svelte';

  // purpose: none = the shared 5-minute window; 'email', 'authreset' or 'delete' = a one-time proof for that single action (2 minutes)
  let { onDone, onCancel, purpose }: { onDone: () => void; onCancel: () => void; purpose?: 'email' | 'authreset' | 'delete' } = $props();

  const uid = `su-${Math.random().toString(36).slice(2, 8)}`;
  let dlg: Dialog | undefined = $state();
  let otp = $state('');
  let error = $state('');
  let busy = $state(false);

  onDestroy(() => {
    otp = '';
  });

  async function submit(e: Event) {
    e.preventDefault();
    if (busy) return;
    const p = totpProblem(otp);
    if (p) {
      error = p;
      document.getElementById(`${uid}-otp`)?.focus();
      return;
    }
    busy = true;
    error = '';
    const r = await safe(() => cms.call('me.stepUp', {}, purpose ? { otp: normalise(otp), purpose } : { otp: normalise(otp) }));
    busy = false;
    otp = '';
    if (r.ok) {
      dlg?.close(false);
      onDone();
      return;
    }
    await syncState();
    error = r.error === 'otp_invalid' || r.error === 'code_invalid' || r.status === 400 ? ACCOUNT_TEXT.stepWrong : accountMessage(r);
    document.getElementById(`${uid}-otp`)?.focus();
  }
</script>

<Dialog bind:this={dlg} title={ACCOUNT_TEXT.stepTitle} describedBy="{uid}-lead" {onCancel} canCancel={() => !busy} initial={() => document.getElementById(`${uid}-otp`) ?? undefined}>
  <form novalidate onsubmit={submit} id="{uid}-form">
    <p class="lead" id="{uid}-lead">{purpose ? 'Enter the one-time password (OTP) your authenticator app shows now. It works for this one action only, for 2 minutes.' : 'Enter the one-time password (OTP) your authenticator app shows now. It lets you change account details for 5 minutes.'}</p>
    <div class="field">
      <label for="{uid}-otp">Authenticator OTP</label>
      <input id="{uid}-otp" class="otp" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength={CAPS.otp} spellcheck="false"
        bind:value={otp} aria-invalid={error ? 'true' : undefined} aria-describedby={describedBy(error && `${uid}-error`)} />
      {#if error}<p class="field-error" id="{uid}-error" role="alert">{error}</p>{/if}
    </div>
  </form>
  {#snippet actions()}
    <Button variant="secondary" onclick={() => dlg?.close(true)}>Cancel</Button>
    <Button variant="primary" type="submit" form="{uid}-form" disabled={busy}>
      {#if busy}<Loader label="Checking…" size="sm" inline status={false} />{:else}Confirm{/if}
    </Button>
  {/snippet}
</Dialog>

<style>
  .lead { margin: 0 0 1rem; color: var(--t-text); }
  .otp { font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; letter-spacing: 0.1em; }
</style>
