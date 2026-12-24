<script lang="ts">
  // Team > Manage: the passkeys of one member (their names and dates, never key material) and Remove. Only the Administrator sees this;
  // the server checks the role. Removing one is audited and the member is told by email first (nothing is removed when the email
  // cannot go out). The owner's own passkeys are never listed here: they are managed in Account & Security with a fresh authenticator OTP.
  import { onMount } from 'svelte';
  import { cms, safe } from '../lib/cms';
  import { when } from '../lib/team';
  import { PASSKEY_TEXT, asPasskeys, passkeyMessage, type Passkey } from '../lib/passkeys';

  let { userId, name }: { userId: number; name: string } = $props();

  let list = $state<Passkey[]>([]);
  let loaded = $state(false);
  let off = $state(false);
  let error = $state('');
  let status = $state('');
  let ask = $state<Passkey | null>(null);
  let busy = $state(false);

  async function load() {
    const r = await safe(() => cms.call('team.passkeys', { userId: String(userId) }));
    loaded = true;
    if (!r.ok) {
      off = r.error === 'passkeys_off' || r.error === 'passkeys_misconfigured';
      error = off ? '' : passkeyMessage(r);
      return;
    }
    list = asPasskeys(r.data)?.list ?? [];
  }
  onMount(() => void load());

  async function remove(p: Passkey) {
    if (busy) return;
    busy = true;
    error = '';
    status = '';
    const r = await safe(() => cms.call('team.removePasskey', { userId: String(userId), passkeyId: String(p.id) }));
    busy = false;
    ask = null;
    if (!r.ok) {
      error = passkeyMessage(r);
      return;
    }
    status = PASSKEY_TEXT.teamRemoved;
    await load();
  }
</script>

<div class="tpk" data-testid="team-passkeys">
  <h3>{PASSKEY_TEXT.teamTitle}</h3>
  {#if !loaded}
    <p class="muted">Loading…</p>
  {:else if off}
    <p class="muted">{PASSKEY_TEXT.off}</p>
  {:else if list.length === 0}
    <p class="muted" data-testid="team-passkeys-none">{PASSKEY_TEXT.teamNone}</p>
  {:else}
    <ul class="items" aria-label="Passkeys of {name}">
      {#each list as p (p.id)}
        <li data-testid="team-passkey-row">
          <span class="dev">{p.name}</span>
          <span class="muted">{PASSKEY_TEXT.created} {when(p.createdAt)}. {p.lastUsedAt ? `${PASSKEY_TEXT.lastUsed} ${when(p.lastUsedAt)}.` : `${PASSKEY_TEXT.neverUsed}.`}</span>
          {#if ask?.id === p.id}
            <span class="row-actions">
              <button type="button" class="btn btn-danger btn-sm" disabled={busy} onclick={() => remove(p)}>{PASSKEY_TEXT.teamRemove}</button>
              <button type="button" class="link-btn" onclick={() => (ask = null)}>{PASSKEY_TEXT.cancel}</button>
            </span>
          {:else}
            <button type="button" class="btn btn-secondary btn-sm" onclick={() => (ask = p)}>{PASSKEY_TEXT.remove}<span class="visually-hidden"> {p.name} of {name}</span></button>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
  {#if error}<p class="form-error" role="alert">{error}</p>{/if}
  <p class="status" role="status">{status}</p>
</div>

<style>
  .tpk { margin-top: 1rem; }
  h3 { margin: 0 0 0.5rem; font-size: 1rem; }
  .items { margin: 0; padding: 0; list-style: none; display: grid; gap: 0.5rem; }
  .items li { display: grid; gap: 0.25rem; padding: 0.5rem 0.75rem; border: 1px solid var(--line-soft); border-radius: var(--radius-sm); justify-items: start; }
  .dev { font-weight: 500; color: var(--text); overflow-wrap: anywhere; }
  .muted { margin: 0; color: var(--text-3); }
  .row-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; }
  .status { min-height: 1.25rem; margin: 0.5rem 0 0; }
</style>
