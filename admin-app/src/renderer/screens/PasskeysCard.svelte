<script lang="ts">
  import Loader from '../ui/Loader.svelte';
  // Account & Security > Passkeys. The list (name, when added, last used, synced or this device only), "Add a passkey" (a name, the
  // current password and a fresh authenticator OTP; then the browser page does the ceremony and the person types the number shown
  // here), Rename and Remove (each with its own fresh authenticator OTP, used once). Honest: the browser opens on the server's
  // address and the passkey stays in the device's own store. "Not available yet" while the server has passkeys off.
  import { onDestroy, onMount, tick } from 'svelte';
  import { cms, safe } from '../lib/cms';
  import { syncState, locked } from '../lib/stores';
  import { MESSAGES } from '../lib/forms';
  import { when } from '../lib/team';
  import { PASSKEY_TEXT, asPairing, asPasskeys, cleanOtp, otpOk, passkeyMessage, type Passkey, type Pairing } from '../lib/passkeys';
  import PasswordField from '../components/PasswordField.svelte';
  import PasskeyPair from '../ui/PasskeyPair.svelte';
  import Icon from '../ui/Icon.svelte';

  type Act = { kind: 'add' } | { kind: 'rename'; p: Passkey } | { kind: 'remove'; p: Passkey };

  let phase = $state<'loading' | 'off' | 'ready' | 'error'>('loading');
  let list = $state<Passkey[]>([]);
  let max = $state(5);
  let act = $state<Act | null>(null);
  let name = $state('');
  let password = $state('');
  let otp = $state('');
  let busy = $state(false);
  let error = $state('');
  let status = $state('');
  let pairing = $state<Pairing | null>(null);
  let left = $state(0);
  let total = $state(120);
  let ticker: ReturnType<typeof setInterval> | null = null;
  let poller: ReturnType<typeof setTimeout> | null = null;
  let gone = false;

  const full = $derived(list.filter((p) => !p.needsAdding).length >= max);

  function dropSecrets() {
    password = '';
    otp = '';
  }
  $effect(() => {
    if ($locked) {
      dropSecrets();
      stopPairing();
    }
  });

  function stopPairing() {
    if (ticker) clearInterval(ticker);
    if (poller) clearTimeout(poller);
    ticker = null;
    poller = null;
    pairing = null;
  }

  async function load() {
    const r = await safe(() => cms.call('passkey.list'));
    if (gone) return;
    if (!r.ok) {
      phase = r.error === 'passkeys_off' ? 'off' : 'error';
      error = phase === 'error' ? passkeyMessage(r) : '';
      if (r.error === 'passkeys_misconfigured') phase = 'off';
      return;
    }
    const d = asPasskeys(r.data);
    if (!d) {
      phase = 'error';
      error = MESSAGES.server;
      return;
    }
    list = d.list;
    max = d.max;
    phase = 'ready';
  }
  onMount(() => void load());
  onDestroy(() => {
    gone = true;
    stopPairing();
    dropSecrets();
  });

  async function open(next: Act) {
    act = next;
    name = next.kind === 'rename' ? next.p.name : '';
    dropSecrets();
    error = '';
    status = '';
    await tick();
    document.getElementById(next.kind === 'remove' ? 'pk-otp' : 'pk-name')?.focus();
  }
  function close() {
    act = null;
    dropSecrets();
    error = '';
  }

  /** The fresh authenticator OTP for this one action. Answers true when the server took it. */
  async function proof(): Promise<boolean> {
    if (!otpOk(otp)) {
      error = PASSKEY_TEXT.proofWrong;
      return false;
    }
    const given = cleanOtp(otp);
    otp = '';
    const r = await safe(() => cms.call('passkey.stepUp', {}, { otp: given }));
    if (r.ok) return true;
    await syncState();
    error = passkeyMessage(r);
    return false;
  }

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (busy || !act) return;
    error = '';
    status = '';
    busy = true;
    try {
      if (act.kind === 'add') await add();
      else if (act.kind === 'rename') await rename(act.p);
      else await remove(act.p);
    } finally {
      busy = false;
    }
  }

  async function add() {
    const n = name.trim();
    if (!n || [...n].length > 40) {
      error = 'Name needs 1 to 40 letters or digits.';
      return;
    }
    if (!password) {
      error = MESSAGES.passwordRequired;
      return;
    }
    if (!(await proof())) return;
    const pw = password;
    password = '';
    const r = await safe(() => cms.call('passkey.begin', {}, { password: pw, name: n }));
    if (!r.ok) {
      await syncState();
      error = passkeyMessage(r);
      return;
    }
    const p = asPairing(r.data);
    const d = r.data as { id?: unknown; poll?: unknown } | null;
    if (!p || typeof d?.id !== 'string' || typeof d.poll !== 'string') {
      error = PASSKEY_TEXT.generic;
      return;
    }
    act = null;
    pairing = p;
    total = p.expiresIn;
    const endsAt = Date.now() + p.expiresIn * 1000;
    left = p.expiresIn;
    ticker = setInterval(() => { left = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000)); }, 1000);
    watch(d.id, d.poll);
  }

  function watch(id: string, poll: string) {
    poller = setTimeout(async () => {
      if (gone || !pairing) return;
      const r = await safe(() => cms.call('passkey.poll', { id, poll }));
      if (gone || !pairing) return;
      if (!r.ok) {
        if (r.error === 'network' || r.error === 'timeout') return watch(id, poll);
        stopPairing();
        error = passkeyMessage(r);
        return;
      }
      const st = (r.data as { status?: unknown } | null)?.status;
      if (st === 'ready') {
        stopPairing();
        status = PASSKEY_TEXT.addDone;
        await load();
        return;
      }
      if (st === 'expired') {
        stopPairing();
        error = PASSKEY_TEXT.addTimedOut;
        return;
      }
      if (st === 'failed') {
        stopPairing();
        error = PASSKEY_TEXT.addNotApproved;
        return;
      }
      watch(id, poll);
    }, 2000);
  }

  async function rename(p: Passkey) {
    const n = name.trim();
    if (!n || [...n].length > 40) {
      error = 'Name needs 1 to 40 letters or digits.';
      return;
    }
    if (!(await proof())) return;
    const r = await safe(() => cms.call('passkey.rename', { passkeyId: String(p.id) }, { name: n }));
    if (!r.ok) {
      error = passkeyMessage(r);
      return;
    }
    act = null;
    status = PASSKEY_TEXT.renamed;
    await load();
  }

  async function remove(p: Passkey) {
    if (!(await proof())) return;
    const r = await safe(() => cms.call('passkey.remove', { passkeyId: String(p.id) }));
    if (!r.ok) {
      error = passkeyMessage(r);
      return;
    }
    act = null;
    status = PASSKEY_TEXT.removed;
    await load();
  }

  async function cancelPairing() {
    stopPairing();
    error = '';
    status = '';
  }
</script>

<section class="card" aria-labelledby="pk-title" data-testid="passkeys-card">
  <h2 id="pk-title">{PASSKEY_TEXT.addTitle}</h2>
  {#if phase === 'loading'}
    <p class="muted" role="status"><Loader label="Loading…" size="sm" inline /></p>
  {:else if phase === 'off'}
    <p class="muted" data-testid="passkeys-off">{PASSKEY_TEXT.off}</p>
  {:else if phase === 'error'}
    <p class="form-error" role="alert">{error || MESSAGES.server}</p>
    <button type="button" class="btn btn-secondary btn-sm" onclick={load}>Try again</button>
  {:else}
    <p class="muted">{PASSKEY_TEXT.addLead}</p>
    {#if list.length === 0}
      <p class="muted" data-testid="passkeys-none">{PASSKEY_TEXT.none}</p>
    {:else}
      <ul class="items" aria-label="Your passkeys" data-testid="passkeys-list">
        {#each list as p (p.id)}
          <li data-testid="passkey-row">
            <span class="dev">{p.name}{#if p.needsAdding} <span class="tag">Needs adding again</span>{/if}</span>
            <span class="muted">{PASSKEY_TEXT.created} {when(p.createdAt)}. {p.lastUsedAt ? `${PASSKEY_TEXT.lastUsed} ${when(p.lastUsedAt)}.` : `${PASSKEY_TEXT.neverUsed}.`} {p.synced ? PASSKEY_TEXT.synced : PASSKEY_TEXT.deviceOnly}.</span>
            {#if p.needsAdding}<span class="muted">{PASSKEY_TEXT.needsAdding}</span>{/if}
            <span class="row-actions">
              <button type="button" class="btn btn-secondary btn-sm" onclick={() => open({ kind: 'rename', p })}>{PASSKEY_TEXT.rename}<span class="visually-hidden"> {p.name}</span></button>
              <button type="button" class="btn btn-secondary btn-sm" onclick={() => open({ kind: 'remove', p })}>{PASSKEY_TEXT.remove}<span class="visually-hidden"> {p.name}</span></button>
            </span>
          </li>
        {/each}
      </ul>
    {/if}

    {#if pairing}
      <div class="pairing"><PasskeyPair {pairing} {left} {total} kind="register" onCancel={cancelPairing} /></div>
    {:else if act}
      <form novalidate onsubmit={submit} class="act" data-testid="passkey-form">
        {#if act.kind === 'remove'}
          <p class="muted">{PASSKEY_TEXT.removeLead} Passkey: <strong>{act.p.name}</strong>.</p>
        {:else}
          <div class="field">
            <label for="pk-name">{PASSKEY_TEXT.addName}</label>
            <input id="pk-name" type="text" maxlength="60" autocomplete="off" bind:value={name} />
            {#if act.kind === 'add'}<p class="hint">{PASSKEY_TEXT.addNameHint}</p>{/if}
          </div>
        {/if}
        {#if act.kind === 'add'}
          <PasswordField id="pk-password" label={PASSKEY_TEXT.addPassword} autocomplete="current-password" bind:value={password} />
        {/if}
        <div class="field">
          <label for="pk-otp">{PASSKEY_TEXT.addOtp}</label>
          <input id="pk-otp" type="text" inputmode="numeric" maxlength="16" autocomplete="off" spellcheck="false" bind:value={otp} />
          <p class="hint">{PASSKEY_TEXT.proofLead}</p>
        </div>
        <div class="actions">
          <button type="submit" class="btn btn-primary" disabled={busy}>
            {#if busy}<Loader label="Working…" size="sm" inline status={false} />{:else if act.kind === 'add'}{PASSKEY_TEXT.addGo}{:else if act.kind === 'rename'}{PASSKEY_TEXT.save}{:else}{PASSKEY_TEXT.remove}{/if}
          </button>
          <button type="button" class="link-btn" onclick={close}>{PASSKEY_TEXT.cancel}</button>
        </div>
      </form>
    {:else}
      <div class="actions">
        <button type="button" class="btn btn-primary" data-testid="passkey-add" disabled={full} onclick={() => open({ kind: 'add' })}><Icon name="key-round" size={17} />{PASSKEY_TEXT.addGo}</button>
      </div>
      {#if full}<p class="hint">{PASSKEY_TEXT.max}</p>{/if}
      <p class="hint honest">{PASSKEY_TEXT.addHonest}</p>
    {/if}
    {#if error}<p class="form-error" role="alert" data-testid="passkey-error">{error}</p>{/if}
    <p class="status" role="status" data-testid="passkey-status-line">{status}</p>
  {/if}
</section>

<style>
  .items { margin: 0.5rem 0 0.75rem; padding: 0; list-style: none; display: grid; gap: 0.6rem; }
  .items li { display: grid; gap: 0.25rem; padding: 0.65rem 0.8rem; border: 1px solid var(--line-soft); border-radius: 8px; justify-items: start; }
  .dev { font-weight: 600; color: var(--text); overflow-wrap: anywhere; }
  .row-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: 0.25rem; }
  .act { margin-top: 0.75rem; }
  .pairing { margin-top: 1rem; }
  .honest { margin-top: 0.75rem; }
  .muted { color: var(--text-3); margin: 0 0 0.75rem; }
  .tag { margin-left: 0.4rem; padding: 0.1rem 0.45rem; border-radius: 999px; font-size: 0.75rem; font-weight: 600; background: var(--t-warn-bg); color: var(--text); border: 1px solid var(--t-warn); }
  .status { min-height: 1.25rem; margin: 0.5rem 0 0; }
</style>
