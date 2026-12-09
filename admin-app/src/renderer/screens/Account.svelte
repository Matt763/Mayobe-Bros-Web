<script lang="ts">
  // The signed-in person's own account: sessions (this one marked), computers with Remove (this computer marked;
  // removing it signs this app out), password change (current password, new twice, phone code) and new recovery
  // codes (current password and phone code; the codes are shown once, and the app opens again after "I saved them").
  import { onMount, tick } from 'svelte';
  import { cms, safe, type Fail } from '../lib/cms';
  import { MESSAGES, passwordProblem, waitText, generalMessage, MIN_PASSWORD } from '../lib/forms';
  import { describedBy, focusFirstError } from '../lib/focus';
  import { me, reloadMe, signedOut, syncState } from '../lib/stores';
  import { TEAM_TEXT, asList, teamMessage, when, type Session, type Device } from '../lib/team';
  import ConfirmDialog from './ConfirmDialog.svelte';
  import RecoveryStep from './setup/RecoveryStep.svelte';

  let sessions = $state<Session[]>([]);
  let devices = $state<Device[]>([]);
  let listError = $state('');
  let listStatus = $state('');
  let confirm = $state<Device | null>(null);

  // password change
  let pwCur = $state('');
  let pwNew = $state('');
  let pwAgain = $state('');
  let pwCode = $state('');
  let pwErrors = $state<Record<string, string>>({});
  let pwError = $state('');
  let pwStatus = $state('');
  let pwBusy = $state(false);

  // new recovery codes
  let rcPw = $state('');
  let rcCode = $state('');
  let rcErrors = $state<Record<string, string>>({});
  let rcError = $state('');
  let rcStatus = $state('');
  let rcBusy = $state(false);
  let fresh = $state<string[] | null>(null);

  const CODE_RE = /^[0-9]{6}$/;

  async function loadLists() {
    const [s, d] = await Promise.all([safe(() => cms.call('me.sessions')), safe(() => cms.call('me.devices'))]);
    if (!s.ok || !d.ok) {
      await syncState();
      listError = teamMessage((!s.ok ? s : d) as Fail);
      return;
    }
    listError = '';
    sessions = asList<Session>(s.data, 'sessions') ?? [];
    devices = asList<Device>(d.data, 'devices') ?? [];
  }

  async function endSession(s: Session) {
    listStatus = '';
    const r = await safe(() => cms.call('me.endSession', { sessionId: s.id }));
    if (!r.ok) {
      await syncState();
      listError = teamMessage(r);
      return;
    }
    listStatus = TEAM_TEXT.sessionEnded;
    await loadLists();
  }

  async function removeDevice(d: Device) {
    listStatus = '';
    const r = await safe(() => cms.call('me.removeDevice', { deviceId: String(d.id) }));
    if (!r.ok) {
      await syncState();
      listError = teamMessage(r);
      return;
    }
    if (d.current) {
      // this computer's session ended with it: forget it here too and say why
      await safe(() => cms.call('auth.logout'));
      signedOut(MESSAGES.deviceRemoved);
      return;
    }
    listStatus = TEAM_TEXT.deviceRemoved;
    await loadLists();
  }

  async function answer(ok: boolean) {
    const d = confirm;
    confirm = null;
    if (ok && d) await removeDevice(d);
  }

  function refusal(r: Fail): string {
    if (r.status === 429) return waitText(r.retryAfter);
    if (r.status === 401 || r.status === 400) return TEAM_TEXT.wrongPasswordOrCode;
    return generalMessage(r);
  }

  async function changePassword(e: SubmitEvent) {
    e.preventDefault();
    if (pwBusy) return;
    pwError = '';
    pwStatus = '';
    const next: Record<string, string> = {};
    if (!pwCur) next.cur = MESSAGES.passwordRequired;
    const p = passwordProblem(pwNew, pwAgain, $me?.email ?? '');
    if (p) next[p.field === 'password' ? 'new' : 'again'] = p.message;
    if (!pwCode.trim()) next.code = MESSAGES.codeRequired;
    else if (!CODE_RE.test(pwCode.trim())) next.code = MESSAGES.codeShape;
    pwErrors = next;
    if (Object.keys(next).length) return focusFirstError(next, ['cur', 'new', 'again', 'code'], (k) => `ap-${k}`);
    pwBusy = true;
    const r = await safe(() => cms.changePassword(pwCur, pwNew, pwCode.trim()));
    pwBusy = false;
    pwCur = '';
    pwNew = '';
    pwAgain = '';
    pwCode = '';
    if (!r.ok) {
      await syncState();
      pwError = refusal(r);
      await tick();
      document.getElementById('ap-cur')?.focus();
      return;
    }
    pwStatus = TEAM_TEXT.passwordChanged;
    await loadLists();
  }

  async function newCodes(e: SubmitEvent) {
    e.preventDefault();
    if (rcBusy) return;
    rcError = '';
    rcStatus = '';
    const next: Record<string, string> = {};
    if (!rcPw) next.pw = MESSAGES.passwordRequired;
    if (!rcCode.trim()) next.code = MESSAGES.codeRequired;
    else if (!CODE_RE.test(rcCode.trim())) next.code = MESSAGES.codeShape;
    rcErrors = next;
    if (Object.keys(next).length) return focusFirstError(next, ['pw', 'code'], (k) => `ar-${k}`);
    rcBusy = true;
    const r = await safe(() => cms.call('me.recovery', {}, { password: rcPw, totp: rcCode.trim() }));
    rcBusy = false;
    rcPw = '';
    rcCode = '';
    const codes = r.ok ? (r.data as { recoveryCodes?: unknown })?.recoveryCodes : null;
    if (r.ok && Array.isArray(codes) && codes.length && codes.every((c) => typeof c === 'string')) {
      fresh = codes as string[];
      return;
    }
    if (!r.ok) await syncState();
    rcError = r.ok ? MESSAGES.server : refusal(r);
    await tick();
    document.getElementById('ar-pw')?.focus();
  }

  /** "I saved them" + Continue: the server records it and the rest of the app opens again. */
  async function codesSaved(): Promise<string | null> {
    const r = await safe(() => cms.call('setup.recoveryAck'));
    if (!r.ok) {
      await syncState();
      return generalMessage(r);
    }
    fresh = null;
    rcStatus = 'New recovery codes saved. The old ones no longer work.';
    await reloadMe();
    await tick();
    document.getElementById('rc-title')?.focus();
    return null;
  }

  onMount(loadLists);
</script>

{#if fresh}
  <div class="codes card">
    <RecoveryStep codes={fresh} onDone={codesSaved} />
  </div>
{:else}
  <div class="account">
    <header>
      <h1 tabindex="-1">Account &amp; Security</h1>
      <p class="lead">{$me?.email}</p>
    </header>

    <div class="grid">
      <section class="card" aria-labelledby="ss-title">
        <h2 id="ss-title">Sessions</h2>
        <p class="status" role="status">{listStatus}</p>
        {#if listError}<p class="form-error" role="alert">{listError}</p>{/if}
        <ul class="items" aria-label="Your sessions">
          {#each sessions as s (s.id)}
            <li>
              <span class="dev">{s.device || 'Unnamed computer'}{#if s.current} <span class="tag on">This session</span>{/if}</span>
              <span class="muted">Started {when(s.created_at)}. Last used {when(s.seen_at)}.</span>
              {#if !s.current}<button type="button" class="btn btn-secondary btn-sm" onclick={() => endSession(s)}>End<span class="visually-hidden"> session on {s.device}</span></button>{/if}
            </li>
          {/each}
        </ul>
      </section>

      <section class="card" aria-labelledby="dv-title">
        <h2 id="dv-title">Computers</h2>
        <p class="muted">Computers you signed in on. Removing one signs it out; a new sign-in from it sends you an alert.</p>
        <ul class="items" aria-label="Your computers">
          {#each devices as d (d.id)}
            <li>
              <span class="dev">{d.name || 'Unnamed computer'}{#if d.current} <span class="tag on">This computer</span>{/if}</span>
              <span class="muted">First used {when(d.firstAt)}. Last used {when(d.lastAt)}.</span>
              <button type="button" class="btn btn-secondary btn-sm" onclick={() => (confirm = d)}>Remove<span class="visually-hidden"> {d.name}</span></button>
            </li>
          {/each}
        </ul>
      </section>

      <section class="card" aria-labelledby="pw-title">
        <h2 id="pw-title">Change password</h2>
        <form novalidate onsubmit={changePassword} aria-describedby={pwError ? 'ap-form-error' : undefined}>
          <div class="field">
            <label for="ap-cur">Current password</label>
            <input id="ap-cur" type="password" autocomplete="current-password" bind:value={pwCur}
              aria-invalid={pwErrors.cur ? 'true' : undefined} aria-describedby={describedBy(pwErrors.cur && 'ap-cur-error', pwError && 'ap-form-error')} />
            {#if pwErrors.cur}<p class="field-error" id="ap-cur-error">{pwErrors.cur}</p>{/if}
          </div>
          <div class="field">
            <label for="ap-new">New password</label>
            <input id="ap-new" type="password" autocomplete="new-password" bind:value={pwNew}
              aria-invalid={pwErrors.new ? 'true' : undefined} aria-describedby={describedBy('ap-new-hint', pwErrors.new && 'ap-new-error')} />
            <p class="hint" id="ap-new-hint">At least {MIN_PASSWORD} characters. Not a common password, not your email name.</p>
            {#if pwErrors.new}<p class="field-error" id="ap-new-error">{pwErrors.new}</p>{/if}
          </div>
          <div class="field">
            <label for="ap-again">New password again</label>
            <input id="ap-again" type="password" autocomplete="new-password" bind:value={pwAgain}
              aria-invalid={pwErrors.again ? 'true' : undefined} aria-describedby={describedBy(pwErrors.again && 'ap-again-error')} />
            {#if pwErrors.again}<p class="field-error" id="ap-again-error">{pwErrors.again}</p>{/if}
          </div>
          <div class="field">
            <label for="ap-code">Code from your phone app</label>
            <input id="ap-code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" bind:value={pwCode}
              aria-invalid={pwErrors.code ? 'true' : undefined} aria-describedby={describedBy(pwErrors.code && 'ap-code-error')} />
            {#if pwErrors.code}<p class="field-error" id="ap-code-error">{pwErrors.code}</p>{/if}
          </div>
          <button class="btn btn-primary" type="submit" disabled={pwBusy}>{pwBusy ? 'Checking…' : 'Change password'}</button>
          <p class="status" role="status">{pwStatus}</p>
          {#if pwError}<p class="form-error" id="ap-form-error" role="alert">{pwError}</p>{/if}
        </form>
      </section>

      <section class="card" aria-labelledby="rc-title">
        <h2 id="rc-title" tabindex="-1">Recovery codes</h2>
        <p class="muted">New codes replace all the old ones. They are shown once.</p>
        <form novalidate onsubmit={newCodes} aria-describedby={rcError ? 'ar-form-error' : undefined}>
          <div class="field">
            <label for="ar-pw">Current password</label>
            <input id="ar-pw" type="password" autocomplete="current-password" bind:value={rcPw}
              aria-invalid={rcErrors.pw ? 'true' : undefined} aria-describedby={describedBy(rcErrors.pw && 'ar-pw-error', rcError && 'ar-form-error')} />
            {#if rcErrors.pw}<p class="field-error" id="ar-pw-error">{rcErrors.pw}</p>{/if}
          </div>
          <div class="field">
            <label for="ar-code">Code from your phone app</label>
            <input id="ar-code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" bind:value={rcCode}
              aria-invalid={rcErrors.code ? 'true' : undefined} aria-describedby={describedBy('ar-code-hint', rcErrors.code && 'ar-code-error')} />
            <p class="hint" id="ar-code-hint">A recovery code does not work here.</p>
            {#if rcErrors.code}<p class="field-error" id="ar-code-error">{rcErrors.code}</p>{/if}
          </div>
          <button class="btn btn-primary" type="submit" disabled={rcBusy}>{rcBusy ? 'Checking…' : 'Make new recovery codes'}</button>
          <p class="status" role="status">{rcStatus}</p>
          {#if rcError}<p class="form-error" id="ar-form-error" role="alert">{rcError}</p>{/if}
        </form>
      </section>
    </div>
  </div>
{/if}

{#if confirm}
  <ConfirmDialog
    title={confirm.current ? 'Remove this computer?' : 'Remove that computer?'}
    text={confirm.current ? 'This app is signed out at once. Signing in again sends you an alert.' : `“${confirm.name || 'Unnamed computer'}” is signed out. A new sign-in from it sends you an alert.`}
    confirmLabel="Remove" onConfirm={() => answer(true)} onCancel={() => answer(false)} />
{/if}

<style>
  .account { display: grid; gap: 1.5rem; max-width: 76rem; }
  header .lead { margin: 0; }
  .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1.5rem; align-items: start; }
  .items { margin: 0.5rem 0 0; padding: 0; list-style: none; display: grid; gap: 0.6rem; }
  .items li { display: grid; gap: 0.2rem; padding: 0.65rem 0.8rem; border: 1px solid var(--line-soft); border-radius: 8px; justify-items: start; }
  .dev { font-weight: 600; color: var(--text); overflow-wrap: anywhere; }
  .card .muted { margin: 0 0 0.75rem; }
  .card .status { margin-top: 0.75rem; }
  .codes { max-width: 46rem; }
  .codes :global(h2) { font-size: 1.35rem; }
  @media (max-width: 70rem) { .grid { grid-template-columns: 1fr; } }
</style>
