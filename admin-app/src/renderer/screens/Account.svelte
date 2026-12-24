<script lang="ts">
  import { CAPS } from '../../shared/caps';
  import Loader from '../ui/Loader.svelte';
  // The signed-in person's own account: sessions (this one marked), computers with Remove (this computer marked;
  // removing it signs this app out), password change (current password, new twice, and the authenticator OTP or a
  // backup OTP), new backup OTPs (current password and the authenticator OTP; shown once, the app opens again after
  // "I saved them") with the number left, and "Set up a new authenticator" for a lost or new phone (the password and a
  // backup OTP or the current authenticator OTP; offered first after a sign-in with a backup OTP).
  import { onDestroy, onMount, tick } from 'svelte';
  import { cms, safe, type Fail } from '../lib/cms';
  import { firstFieldToFix } from '../lib/passwordChecklist';
  import { MESSAGES, canCreate, emailProblem, passwordProblem, waitText, generalMessage } from '../lib/forms';
  import { backupProblem, normalise, otpMessage, totpProblem } from '../lib/otp';
  import { describedBy, focusFirstError } from '../lib/focus';
  import { backupSignIn, locked, me, reloadMe, signedOut, syncState } from '../lib/stores';
  import { ACCOUNT_TEXT, accountMessage, needsStepUp, usernameBad, emailOtpProblem, cleanEmailOtp } from '../lib/account';
  import StepUpDialog from './StepUpDialog.svelte';
  import PasskeysCard from './PasskeysCard.svelte';
  import UpdatesCard from './UpdatesCard.svelte';
  import { OPT_OUT_URL, OPT_OUT_LINE, OPT_OUT_LABEL } from '../lib/optOut';
  import { currentSite } from '../lib/sites';
  import { TEAM_TEXT, asList, teamMessage, when, type Session, type Device } from '../lib/team';
  import ConfirmDialog from './ConfirmDialog.svelte';
  import RecoveryStep from './setup/RecoveryStep.svelte';
  import PhoneStep from './setup/PhoneStep.svelte';
  import PasswordField from '../components/PasswordField.svelte';
  import NewPasswordForm from '../ui/NewPasswordForm.svelte';
  import GatedButton from '../ui/GatedButton.svelte';

  /** Pressed too early: focus goes to the first field that needs attention (false: that field says it itself). */
  function fixFocus(): boolean | void {
    const id = !pwCur.length ? 'ap-cur' : firstFieldToFix(pwNew, pwAgain, { password: 'ap-new', again: 'ap-again' });
    const el = document.getElementById(pwCur.length > 0 && pwOtp.trim().length === 0 && id === 'ap-again' ? 'ap-otp' : id);
    el?.focus();
    if (id === 'ap-again' && pwAgain.length > 0 && pwAgain !== pwNew) return false;
  }
  import Icon from '../ui/Icon.svelte';
  import PageHeader from '../ui/PageHeader.svelte';

  /** Whether the website being worked on has the visit counter (no list of websites: the one website has it). */
  const hasCounter = $derived(!$currentSite || $currentSite.features.includes('stats'));

  let sessions = $state<Session[]>([]);
  let devices = $state<Device[]>([]);
  let listError = $state('');
  let listStatus = $state('');
  let confirm = $state<Device | null>(null);
  /** Backup OTPs not used yet (GET /v1/me), or null while unknown. */
  let backupLeft = $state<number | null>(null);

  // password change
  let pwCur = $state('');
  let pwNew = $state('');
  let pwAgain = $state('');
  let pwOtp = $state('');
  let pwBackup = $state(false);
  let pwErrors = $state<Record<string, string>>({});
  let pwError = $state('');
  let pwStatus = $state('');
  let pwBusy = $state(false);

  // new backup OTPs
  let rcPw = $state('');
  let rcOtp = $state('');
  let rcErrors = $state<Record<string, string>>({});
  let rcError = $state('');
  let rcStatus = $state('');
  let rcBusy = $state(false);
  let fresh = $state<string[] | null>(null);

  // a new authenticator
  let naPw = $state('');
  let naOtp = $state('');
  // svelte-ignore state_referenced_locally
  let naBackup = $state($backupSignIn);
  let naErrors = $state<Record<string, string>>({});
  let naError = $state('');
  let naStatus = $state('');
  let naBusy = $state(false);
  let naSetup = $state<{ secret: string; uri: string } | null>(null);

  // sign-in name
  let unName = $state('');
  let unPw = $state('');
  let unErrors = $state<Record<string, string>>({});
  let unError = $state('');
  let unStatus = $state('');
  let unBusy = $state(false);

  // email: the new address first, then the email OTP that went to it
  let emNew = $state('');
  let emPw = $state('');
  let emOtp = $state('');
  let emStage = $state<'form' | 'otp'>('form');
  let emErrors = $state<Record<string, string>>({});
  let emError = $state('');
  let emStatus = $state('');
  let emBusy = $state(false);

  // sign out everywhere else
  let othersAsk = $state(false);
  let othersStatus = $state('');
  let othersError = $state('');

  // the authenticator OTP window (5 minutes) is asked for when the server says so; the change is tried again after it
  let stepRetry = $state<(() => Promise<void>) | null>(null);
  let stepPurpose = $state<'email' | undefined>(undefined);

  /** Runs one account change; a missing step-up asks for the authenticator OTP and tries again. */
  async function attempt(run: () => ReturnType<typeof cms.call>, ok: (data: unknown) => Promise<void> | void, bad: (text: string) => void, purpose?: 'email') {
    const r = await safe(run);
    if (r.ok) return ok(r.data);
    if (needsStepUp(r)) {
      stepPurpose = purpose;
      stepRetry = () => attempt(run, ok, bad, purpose);
      return;
    }
    await syncState();
    bad(accountMessage(r));
  }

  /** Nothing typed here outlives its form: passwords, OTPs and the seed are dropped on cancel, lock and sign-out. */
  function dropSecrets() {
    unPw = '';
    emPw = '';
    emOtp = '';
    rcPw = '';
    rcOtp = '';
    naPw = '';
    naOtp = '';
    pwCur = '';
    pwNew = '';
    pwAgain = '';
    pwOtp = '';
    naSetup = null;
    fresh = null;
    stepRetry = null;
  }
  $effect(() => {
    if ($locked) dropSecrets();
  });
  onDestroy(dropSecrets);

  async function stepDone() {
    const again = stepRetry;
    stepRetry = null;
    if (again) await again();
  }
  function stepCancelled() {
    stepRetry = null;
    unPw = '';
    emPw = '';
    unBusy = false;
    emBusy = false;
  }

  async function saveUsername(e: SubmitEvent) {
    e.preventDefault();
    if (unBusy) return;
    unError = '';
    unStatus = '';
    const next: Record<string, string> = {};
    const b = usernameBad(unName);
    if (b) next.name = b;
    if (!unPw) next.pw = MESSAGES.passwordRequired;
    unErrors = next;
    if (Object.keys(next).length) return focusFirstError(next, ['name', 'pw'], (k) => `un-${k}`);
    unBusy = true;
    await attempt(
      () => cms.call('me.username', {}, { username: unName.trim().toLowerCase(), password: unPw }),
      async () => {
        unBusy = false;
        unPw = '';
        unName = '';
        unStatus = ACCOUNT_TEXT.usernameDone;
        await reloadMe();
      },
      (t) => {
        unBusy = false;
        unPw = '';
        unError = t;
      },
    );
  }

  async function startEmail(e: SubmitEvent) {
    e.preventDefault();
    if (emBusy) return;
    emError = '';
    emStatus = '';
    const next: Record<string, string> = {};
    const ep = emailProblem(emNew);
    if (ep) next.email = ep;
    if (!emPw) next.pw = MESSAGES.passwordRequired;
    emErrors = next;
    if (Object.keys(next).length) return focusFirstError(next, ['email', 'pw'], (k) => `em-${k}`);
    emBusy = true;
    await attempt(
      () => cms.call('me.email', {}, { newEmail: emNew.trim(), password: emPw }),
      async () => {
        emBusy = false;
        emPw = '';
        emStage = 'otp';
        emStatus = ACCOUNT_TEXT.emailSent;
        await tick();
        document.getElementById('em-otp')?.focus();
      },
      (t) => {
        emBusy = false;
        emPw = '';
        emError = t;
      },
      'email',
    );
  }

  async function confirmEmail(e: SubmitEvent) {
    e.preventDefault();
    if (emBusy) return;
    emError = '';
    const p = emailOtpProblem(emOtp);
    emErrors = p ? { otp: p } : {};
    if (p) return focusFirstError(emErrors, ['otp'], (k) => `em-${k}`);
    emBusy = true;
    const r = await safe(() => cms.call('me.emailConfirm', {}, { otp: cleanEmailOtp(emOtp) }));
    emBusy = false;
    emOtp = '';
    if (!r.ok) {
      await syncState();
      emError = accountMessage(r);
      if (r.error === 'otp_expired' || r.error === 'otp_too_many') emStage = 'form';
      await tick();
      document.getElementById(emStage === 'otp' ? 'em-otp' : 'em-email')?.focus();
      return;
    }
    emStage = 'form';
    emNew = '';
    emStatus = ACCOUNT_TEXT.emailDone;
    await reloadMe();
    await loadLists();
  }

  function emailBack() {
    emStage = 'form';
    emOtp = '';
    emError = '';
    emStatus = '';
  }

  async function endOthers() {
    othersAsk = false;
    othersStatus = '';
    othersError = '';
    await attempt(
      () => cms.call('me.endOthers'),
      async () => {
        othersStatus = ACCOUNT_TEXT.othersDone;
        await loadLists();
      },
      (t) => (othersError = t),
    );
  }

  const LOW = 3;

  async function loadLists() {
    const [s, d, m] = await Promise.all([safe(() => cms.call('me.sessions')), safe(() => cms.call('me.devices')), safe(() => cms.call('me.get'))]);
    if (m.ok) {
      const n = (m.data as { backupLeft?: unknown })?.backupLeft;
      backupLeft = typeof n === 'number' ? n : null;
    }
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
    if (r.error === 'sign_in_failed') return MESSAGES.wrongPassword;
    if (r.error === 'password_weak') return MESSAGES.weak;
    const o = otpMessage(r);
    if (o) return o;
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
    const p = passwordProblem(pwNew, pwAgain, $me?.username || $me?.email || '');
    if (p) next[p.field === 'password' ? 'new' : 'again'] = p.message;
    const o = pwBackup ? backupProblem(pwOtp) : totpProblem(pwOtp);
    if (o) next.otp = o;
    pwErrors = next;
    if (Object.keys(next).length) return focusFirstError(next, ['cur', 'new', 'again', 'otp'], (k) => `ap-${k}`);
    pwBusy = true;
    const otp = normalise(pwOtp);
    const r = await safe(() => (pwBackup ? cms.changePassword(pwCur, pwNew, undefined, otp) : cms.changePassword(pwCur, pwNew, otp)));
    pwBusy = false;
    pwCur = '';
    pwNew = '';
    pwAgain = '';
    pwOtp = '';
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
    const o = totpProblem(rcOtp);
    if (o) next.otp = o;
    rcErrors = next;
    if (Object.keys(next).length) return focusFirstError(next, ['pw', 'otp'], (k) => `ar-${k}`);
    rcBusy = true;
    const r = await safe(() => cms.call('me.recovery', {}, { password: rcPw, totp: normalise(rcOtp) }));
    rcBusy = false;
    rcPw = '';
    rcOtp = '';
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
    const afterNew = naStatus !== '';
    rcStatus = afterNew ? '' : 'New backup OTPs saved. The old ones no longer work.';
    await reloadMe();
    await loadLists();
    await tick();
    document.getElementById(afterNew ? 'na-title' : 'rc-title')?.focus();
    return null;
  }

  async function startNew(e: SubmitEvent) {
    e.preventDefault();
    if (naBusy) return;
    naError = '';
    naStatus = '';
    const next: Record<string, string> = {};
    if (!naPw) next.pw = MESSAGES.passwordRequired;
    const o = naBackup ? backupProblem(naOtp) : totpProblem(naOtp);
    if (o) next.otp = o;
    naErrors = next;
    if (Object.keys(next).length) return focusFirstError(next, ['pw', 'otp'], (k) => `na-${k}`);
    naBusy = true;
    const otp = normalise(naOtp);
    const r = await safe(() => cms.call('me.authenticatorReset', {}, naBackup ? { password: naPw, backup: otp } : { password: naPw, totp: otp }));
    naBusy = false;
    naPw = '';
    naOtp = '';
    const d = r.ok ? (r.data as { secret?: unknown; uri?: unknown }) : null;
    if (d && typeof d.secret === 'string' && typeof d.uri === 'string') {
      naSetup = { secret: d.secret, uri: d.uri };
      await tick();
      document.getElementById('step-title')?.focus();
      return;
    }
    if (!r.ok) await syncState();
    naError = r.ok ? MESSAGES.server : refusal(r);
    await tick();
    document.getElementById('na-pw')?.focus();
  }

  /** The new authenticator works: its backup OTPs replace the old ones and are shown once. */
  function newDone(codes: string[]) {
    naSetup = null;
    backupSignIn.set(false);
    naStatus = ACCOUNT_TEXT.authDone;
    fresh = codes;
  }

  async function newExpired() {
    naSetup = null;
    naError = MESSAGES.setupAgain;
    await tick();
    document.getElementById('na-pw')?.focus();
  }

  async function cancelNew() {
    naSetup = null;
    await tick();
    document.getElementById('na-title')?.focus();
  }

  async function toNew() {
    naBackup = true;
    await tick();
    document.getElementById('na-pw')?.focus();
  }

  onMount(loadLists);
</script>

{#if fresh || naSetup}
  <!-- the page keeps its H1 here too, so choosing Account again from the menu lands focus on it (never on <body>) -->
  <div class="account">
    <PageHeader title="Account & Security" subtitle={$me?.email} />
    {#if fresh}
      <div class="codes card">
        <RecoveryStep codes={fresh} onDone={codesSaved} />
      </div>
    {:else if naSetup}
      <div class="codes card">
        <PhoneStep title="Set up a new authenticator" initial={naSetup} confirmRoute="me.authenticatorConfirm" onDone={newDone} onExpired={newExpired} />
        <div class="actions"><button type="button" class="link-btn" onclick={cancelNew}>Cancel</button></div>
      </div>
    {/if}
  </div>
{:else}
  <div class="account">
    <PageHeader title="Account & Security" subtitle={$me?.email} />
    <p class="muted intro">Sign-in takes your password and a one-time password (OTP): authenticator, email on a new computer, or a backup.</p>

    {#if $backupSignIn}
      <div class="callout" role="status">
        <Icon name="circle-alert" />
        <p>You signed in with a backup OTP. If your phone is lost, set up a new authenticator now.</p>
        <button type="button" class="btn btn-secondary btn-sm" onclick={toNew}>Set up a new authenticator</button>
      </div>
    {/if}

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
        <p class="muted">Computers you signed in on. Removing one signs it out and asks for an email OTP next time.</p>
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

      <UpdatesCard />

      <!-- the visit counter is the first website's: someone working on a website without it is not told about it -->
      {#if hasCounter}
      <section class="card" aria-labelledby="oo-title" data-testid="opt-out">
        <h2 id="oo-title">Your own visits</h2>
        <p class="muted">To keep your own visits out of the site&rsquo;s counter, switch it off in this browser on the privacy page.</p>
        <p><a class="btn btn-secondary" href={OPT_OUT_URL} target="_blank" rel="noopener noreferrer">{OPT_OUT_LABEL}<span class="visually-hidden"> (opens the privacy page in the browser)</span></a></p>
        <p class="muted">{OPT_OUT_LINE}</p>
      </section>
      {/if}

      <section class="card" aria-labelledby="pw-title">
        <h2 id="pw-title">Change password</h2>
        <form novalidate onsubmit={changePassword} aria-describedby={pwError ? 'ap-form-error' : undefined}>
          <PasswordField id="ap-cur" label="Current password" autocomplete="current-password" bind:value={pwCur} error={pwErrors.cur}
            describe={pwError ? 'ap-form-error' : ''} />
          <NewPasswordForm idPrefix="ap" bind:password={pwNew} bind:again={pwAgain} errors={{ password: pwErrors.new, again: pwErrors.again }} />
          <div class="field">
            <label for="ap-otp">{pwBackup ? 'Backup OTP' : 'Authenticator OTP'}</label>
            <input id="ap-otp" class="otp" type="text" inputmode={pwBackup ? 'text' : 'numeric'} autocomplete="one-time-code"
              maxlength={pwBackup ? CAPS.backupOtp : CAPS.otp} spellcheck="false" bind:value={pwOtp}
              aria-invalid={pwErrors.otp ? 'true' : undefined} aria-describedby={describedBy(pwErrors.otp && 'ap-otp-error')} />
            {#if pwErrors.otp}<p class="field-error" id="ap-otp-error">{pwErrors.otp}</p>{/if}
          </div>
          <div class="swap">
            <button type="button" class="link-btn" onclick={() => { pwBackup = !pwBackup; pwOtp = ''; pwErrors = {}; }}>
              {pwBackup ? 'Use the authenticator OTP instead' : 'Use a backup OTP instead'}
            </button>
          </div>
          <GatedButton block={false} enabled={(pwCur.length > 0 && pwOtp.trim().length > 0 && canCreate(pwNew, pwAgain)) || pwBusy} busy={pwBusy} describedBy="ap-rules-summary" onblocked={fixFocus}>
            {#if pwBusy}<Loader label="Checking…" size="sm" inline status={false} />{:else}Change password{/if}
          </GatedButton>
          <p class="status" role="status">{pwStatus}</p>
          {#if pwError}<p class="form-error" id="ap-form-error" role="alert">{pwError}</p>{/if}
        </form>
      </section>

      <section class="card" aria-labelledby="rc-title">
        <h2 id="rc-title" tabindex="-1">Backup OTPs</h2>
        {#if backupLeft !== null}
          <p class="left" class:low={backupLeft <= LOW} data-testid="backup-left">
            {#if backupLeft <= LOW}<Icon name="circle-alert" size={16} />{/if}
            Backup OTPs left: {backupLeft}{#if backupLeft <= LOW}. Make new ones soon.{/if}
          </p>
        {/if}
        <p class="muted">New backup OTPs replace all the old ones. They are shown once.</p>
        <form novalidate onsubmit={newCodes} aria-describedby={rcError ? 'ar-form-error' : undefined}>
          <PasswordField id="ar-pw" label="Current password" autocomplete="current-password" bind:value={rcPw} error={rcErrors.pw}
            describe={rcError ? 'ar-form-error' : ''} />
          <div class="field">
            <label for="ar-otp">Authenticator OTP</label>
            <input id="ar-otp" class="otp" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="7" spellcheck="false" bind:value={rcOtp}
              aria-invalid={rcErrors.otp ? 'true' : undefined} aria-describedby={describedBy(rcErrors.otp && 'ar-otp-error')} />
            {#if rcErrors.otp}<p class="field-error" id="ar-otp-error">{rcErrors.otp}</p>{/if}
          </div>
          <button class="btn btn-primary" type="submit" disabled={rcBusy}>{#if rcBusy}<Loader label="Checking…" size="sm" inline status={false} />{:else}Make new backup OTPs{/if}</button>
          <p class="status" role="status">{rcStatus}</p>
          {#if rcError}<p class="form-error" id="ar-form-error" role="alert">{rcError}</p>{/if}
        </form>
      </section>

      <section class="card" aria-labelledby="un-title" data-testid="username-card">
        <h2 id="un-title">Sign-in name</h2>
        <p class="muted">Your sign-in name is <strong>{$me?.username || 'not set (you sign in with your email)'}</strong>. A new one works at once, and the old one becomes free for others.</p>
        <form novalidate onsubmit={saveUsername} aria-describedby={unError ? 'un-form-error' : undefined}>
          <div class="field">
            <label for="un-name">New sign-in name</label>
            <input id="un-name" type="text" maxlength={CAPS.username} autocomplete="off" autocapitalize="off" spellcheck="false" bind:value={unName}
              aria-invalid={unErrors.name ? 'true' : undefined} aria-describedby={describedBy('un-hint', unErrors.name && 'un-name-error')} />
            <p class="hint" id="un-hint">3 to 30 letters, digits, dots, underscores or hyphens.</p>
            {#if unErrors.name}<p class="field-error" id="un-name-error">{unErrors.name}</p>{/if}
          </div>
          <PasswordField id="un-pw" label="Current password" autocomplete="current-password" bind:value={unPw} error={unErrors.pw}
            describe={unError ? 'un-form-error' : ''} />
          <button class="btn btn-primary" type="submit" disabled={unBusy}>{#if unBusy}<Loader label="Saving…" size="sm" inline status={false} />{:else}Change sign-in name{/if}</button>
          <p class="status" role="status">{unStatus}</p>
          {#if unError}<p class="form-error" id="un-form-error" role="alert">{unError}</p>{/if}
        </form>
      </section>

      <section class="card" aria-labelledby="em-title" data-testid="email-card">
        <h2 id="em-title" tabindex="-1">Email</h2>
        <p class="muted">Your email is <strong>{$me?.email}</strong>. A one-time password (OTP) goes to the new address only. Changing it ends your other sessions.</p>
        {#if emStage === 'form'}
          <form novalidate onsubmit={startEmail} aria-describedby={emError ? 'em-form-error' : undefined}>
            <div class="field">
              <label for="em-email">New email</label>
              <input id="em-email" type="email" autocomplete="off" spellcheck="false" bind:value={emNew}
                aria-invalid={emErrors.email ? 'true' : undefined} aria-describedby={describedBy(emErrors.email && 'em-email-error')} />
              {#if emErrors.email}<p class="field-error" id="em-email-error">{emErrors.email}</p>{/if}
            </div>
            <PasswordField id="em-pw" label="Current password" autocomplete="current-password" bind:value={emPw} error={emErrors.pw}
              describe={emError ? 'em-form-error' : ''} />
            <button class="btn btn-primary" type="submit" disabled={emBusy}>{#if emBusy}<Loader label="Sending…" size="sm" inline status={false} />{:else}Send an email OTP{/if}</button>
            <p class="status" role="status">{emStatus}</p>
            {#if emError}<p class="form-error" id="em-form-error" role="alert">{emError}</p>{/if}
          </form>
        {:else}
          <form novalidate onsubmit={confirmEmail} aria-describedby={emError ? 'em-form-error' : undefined}>
            <p class="status" role="status">{emStatus}</p>
            <div class="field">
              <label for="em-otp">Email OTP</label>
              <input id="em-otp" class="otp" type="text" inputmode="text" autocomplete="one-time-code" maxlength={CAPS.otp + 4} spellcheck="false" bind:value={emOtp}
                aria-invalid={emErrors.otp ? 'true' : undefined} aria-describedby={describedBy(emErrors.otp && 'em-otp-error')} />
              {#if emErrors.otp}<p class="field-error" id="em-otp-error">{emErrors.otp}</p>{/if}
            </div>
            <div class="actions tight">
              <button class="btn btn-primary" type="submit" disabled={emBusy}>{#if emBusy}<Loader label="Checking…" size="sm" inline status={false} />{:else}Confirm the new email{/if}</button>
              <button type="button" class="link-btn" onclick={emailBack}>Use a different address</button>
            </div>
            {#if emError}<p class="form-error" id="em-form-error" role="alert">{emError}</p>{/if}
          </form>
        {/if}
      </section>

      <PasskeysCard />

      <section class="card" aria-labelledby="ot-title" data-testid="others-card">
        <h2 id="ot-title">Sign out everywhere else</h2>
        <p class="muted">Ends every other session of your account. This computer stays signed in.</p>
        <button type="button" class="btn btn-secondary" onclick={() => (othersAsk = true)}>Sign out everywhere else</button>
        <p class="status" role="status">{othersStatus}</p>
        {#if othersError}<p class="form-error" role="alert">{othersError}</p>{/if}
      </section>

      <section class="card" aria-labelledby="na-title">
        <h2 id="na-title" tabindex="-1">Set up a new authenticator</h2>
        <p class="muted">For a new or lost phone. The old authenticator stops working, and new backup OTPs are made.</p>
        <form novalidate onsubmit={startNew} aria-describedby={naError ? 'na-form-error' : undefined}>
          <PasswordField id="na-pw" label="Current password" autocomplete="current-password" bind:value={naPw} error={naErrors.pw}
            describe={naError ? 'na-form-error' : ''} />
          <div class="field">
            <label for="na-otp">{naBackup ? 'Backup OTP' : 'Authenticator OTP from the old phone'}</label>
            <input id="na-otp" class="otp" type="text" inputmode={naBackup ? 'text' : 'numeric'} autocomplete="one-time-code"
              maxlength={naBackup ? CAPS.backupOtp : CAPS.otp} spellcheck="false" bind:value={naOtp}
              aria-invalid={naErrors.otp ? 'true' : undefined} aria-describedby={describedBy(naErrors.otp && 'na-otp-error')} />
            {#if naErrors.otp}<p class="field-error" id="na-otp-error">{naErrors.otp}</p>{/if}
          </div>
          <div class="swap">
            <button type="button" class="link-btn" onclick={() => { naBackup = !naBackup; naOtp = ''; naErrors = {}; }}>
              {naBackup ? 'I still have the old phone' : 'Use a backup OTP instead'}
            </button>
          </div>
          <button class="btn btn-primary" type="submit" disabled={naBusy}>{#if naBusy}<Loader label="Checking…" size="sm" inline status={false} />{:else}Continue{/if}</button>
          <p class="status" role="status">{naStatus}</p>
          {#if naError}<p class="form-error" id="na-form-error" role="alert">{naError}</p>{/if}
        </form>
      </section>
    </div>
  </div>
{/if}

{#if stepRetry}
  <StepUpDialog purpose={stepPurpose} onDone={stepDone} onCancel={stepCancelled} />
{/if}

{#if othersAsk}
  <ConfirmDialog title={ACCOUNT_TEXT.othersTitle} text={ACCOUNT_TEXT.othersText} confirmLabel="Sign out the others" onConfirm={endOthers} onCancel={() => (othersAsk = false)} />
{/if}

{#if confirm}
  <ConfirmDialog
    title={confirm.current ? 'Remove this computer?' : 'Remove that computer?'}
    text={confirm.current ? 'This app is signed out at once. Signing in again asks for an email OTP and sends you an alert.' : `“${confirm.name || 'Unnamed computer'}” is signed out. A new sign-in from it sends you an alert.`}
    confirmLabel="Remove" onConfirm={() => answer(true)} onCancel={() => answer(false)} />
{/if}

<style>
  .account { display: grid; gap: 1.5rem; max-width: 76rem; }
  .account > :global(.ph) { margin-bottom: 0; }
  .intro { margin: -0.75rem 0 0; max-width: 60rem; }
  .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1.5rem; align-items: start; }
  .items { margin: 0.5rem 0 0; padding: 0; list-style: none; display: grid; gap: 0.5rem; }
  .items li { display: grid; gap: 0.25rem; padding: 0.75rem 0.75rem; border: 1px solid var(--line-soft); border-radius: var(--radius-sm); justify-items: start; }
  .dev { font-weight: 500; color: var(--text); overflow-wrap: anywhere; }
  .card .muted { margin: 0 0 0.75rem; }
  .card .status { margin-top: 0.75rem; }
  .codes { max-width: 46rem; }
  .codes :global(h2) { font-size: 1.35rem; }
  .otp { font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; letter-spacing: 0.1em; }
  .swap { margin: -0.5rem 0 1rem; }
  .left { display: flex; align-items: center; gap: 0.5rem; margin: 0 0 0.5rem; font-weight: 500; color: var(--text); }
  .left.low { color: var(--t-warn); }
  .callout {
    display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 1rem; padding: 0.75rem 1rem;
    color: var(--text); background: var(--t-warn-bg); border: 1px solid var(--t-warn); border-radius: var(--radius-sm);
  }
  .callout p { margin: 0; flex: 1 1 20rem; font-weight: 500; }
  .callout :global(.icon) { color: var(--t-warn); }
  @media (max-width: 70rem) { .grid { grid-template-columns: 1fr; } }
</style>
