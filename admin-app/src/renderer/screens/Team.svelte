<script lang="ts">
  import { CAPS } from '../../shared/caps';
  // The owner's Team screen: everyone's account (name, email, role, setup, last seen), inviting a person (the invitation key is
  // shown once with Copy; a username is asked for), and per person: role, switch off or on, reset (a temporary password, shown
  // once with Copy and emailed to the person), unlock, sessions with "Sign out
  // everywhere", and computers with Remove. Device names are typed by people: shown as text only.
  import { onMount, onDestroy, tick } from 'svelte';
  import { cms, safe, type Fail } from '../lib/cms';
  import { emailProblem } from '../lib/forms';
  import { describedBy, focusFirstError } from '../lib/focus';
  import { me, syncState, openPage, locked } from '../lib/stores';
  import {
    TEAM_TEXT, asTeam, asList, inviteMessage, teamMessage, usernameProblem, resetResult, emailedLine, SHOWN_MS, when, day, type Member, type Session, type Device,
  } from '../lib/team';
  import ConfirmDialog from './ConfirmDialog.svelte';
  import TeamPasskeys from './TeamPasskeys.svelte';
  import StepUpDialog from './StepUpDialog.svelte';
  import Dialog from '../ui/Dialog.svelte';
  import { ACCOUNT_TEXT, accountMessage, needsStepUp, identityChanges, identityProblems, namesMatch, deleteBlock, emailOtpProblem, cleanEmailOtp } from '../lib/account';
  import PageHeader from '../ui/PageHeader.svelte';
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';
  import Loader from '../ui/Loader.svelte';
  import { reveal } from '../lib/reveal';
  import { waitFlag } from '../lib/loading';
  import type { IconName } from '../ui/icons';
  import { ROLE_THEMES, type Role } from '../theme/tokens';

  // The role hierarchy (old panel's Team Management cards): what each role may do in this app (the main spec's roles),
  // each card in its role's colour whatever the signed-in theme.
  const ROLES: { id: Role; name: string; icon: IconName; text: string; can: string[] }[] = [
    { id: 'owner', name: 'Owner', icon: 'crown', text: 'Full access. Only one.', can: ['Publish, unpublish and delete posts', 'Invite people and manage their accounts', 'See the activity log'] },
    { id: 'admin', name: 'Admin', icon: 'shield', text: 'Runs the content with the owner.', can: ['Publish, unpublish and delete posts', 'Write and edit drafts'] },
    { id: 'publisher', name: 'Publisher', icon: 'pen-line', text: 'Writes for the site.', can: ['Write and edit their own drafts', 'See published posts, not other people’s drafts'] },
  ];
  const ROLE_ICON: Record<string, IconName> = { owner: 'crown', admin: 'shield', publisher: 'pen-line' };
  const roleOf = (r: string): Role => (r === 'owner' || r === 'admin' ? r : 'publisher');
  const countOf = (r: Role) => team.filter((m) => roleOf(m.role) === r).length;

  let team = $state<Member[]>([]);
  let loadError = $state('');
  let loading = $state(true);
  const wait = waitFlag(); // the logo loader keeps its minimum time, then the people rise in
  const waitShown = wait.shown;
  $effect.pre(() => wait.set(loading));

  // invite
  let email = $state('');
  let username = $state('');
  let name = $state('');
  let role = $state<'publisher' | 'admin'>('publisher');
  let errors = $state<Record<string, string>>({});
  let formError = $state('');
  let inviting = $state(false);
  /** The invitation key or temporary password shown once (after an invite or a reset). `emailed`: the reset's email went out. */
  let shown = $state<{ code: string; who: string; name: string; username?: string; invite: boolean; emailed?: boolean } | null>(null);
  let copyStatus = $state('');

  // the person opened below the list
  let openId = $state<number | null>(null);
  // the owner's own row: ending sessions or removing computers from here would sign this app out; Account does it
  // an address may wrap only at the @ (and only if it still does not fit, anywhere)
  const at = (e: string) => { const i = e.lastIndexOf('@'); return i < 0 ? e.length : i; };
  const emailHead = (e: string) => e.slice(0, at(e));
  const emailTail = (e: string) => e.slice(at(e));
  let sessions = $state<Session[]>([]);
  let devices = $state<Device[]>([]);
  let newRole = $state<'publisher' | 'admin'>('publisher');
  let status = $state('');
  let actError = $state('');
  let acting = $state(false);
  let confirm = $state<{ title: string; text: string; label: string; run: () => Promise<void> } | null>(null);

  const open = $derived(team.find((m) => m.id === openId) ?? null);
  const self = $derived(open != null && open.id === $me?.id);
  const ORDER = ['email', 'username', 'name', 'role'];
  const idOf = (k: string) => `ti-${k}`;

  async function failed(r: Fail): Promise<string> {
    await syncState(); // a 401 has signed out already; anything else stays here
    return (r.status === 409 && r.error === 'inactive') || r.status === 404 ? teamMessage(r) : accountMessage(r);
  }

  // a change of a person's details needs a fresh authenticator OTP of the owner (5 minutes); the change is tried again after it
  let stepRetry = $state<(() => Promise<void>) | null>(null);
  let stepPurpose = $state<'email' | 'authreset' | 'delete' | undefined>(undefined);
  async function stepDone() {
    const again = stepRetry;
    stepRetry = null;
    if (again) await again();
  }

  async function load() {
    const r = await safe(() => cms.call('team.list'));
    loading = false;
    if (!r.ok) {
      loadError = await failed(r);
      return;
    }
    const t = asTeam(r.data);
    if (!t) {
      loadError = TEAM_TEXT.loadFailed;
      return;
    }
    loadError = '';
    team = t;
  }

  async function loadPerson(id: number) {
    const params = { userId: String(id) };
    const [s, d] = await Promise.all([safe(() => cms.call('team.sessions', params)), safe(() => cms.call('team.devices', params))]);
    if (openId !== id) return;
    if (!s.ok || !d.ok) {
      actError = await failed((!s.ok ? s : d) as Fail);
      return;
    }
    sessions = asList<Session>(s.data, 'sessions') ?? [];
    devices = asList<Device>(d.data, 'devices') ?? [];
  }

  async function manage(m: Member) {
    if (openId === m.id) {
      openId = null;
      return;
    }
    openId = m.id;
    newRole = m.role === 'admin' ? 'admin' : 'publisher';
    status = '';
    actError = '';
    sessions = [];
    devices = [];
    await tick();
    document.getElementById('person-title')?.focus();
    await loadPerson(m.id);
  }

  async function invite(e: SubmitEvent) {
    e.preventDefault();
    if (inviting) return;
    formError = '';
    const next: Record<string, string> = {};
    const ep = emailProblem(email);
    if (ep) next.email = ep;
    const up = usernameProblem(username);
    if (up) next.username = up;
    const n = name.trim();
    if ([...n].length < 2 || [...n].length > 60) next.name = TEAM_TEXT.nameRequired;
    errors = next;
    if (Object.keys(next).length) return focusFirstError(next, ORDER, idOf);
    inviting = true;
    const r = await safe(() => cms.call('team.invite', {}, { email: email.trim(), name: n, role, username: username.trim().toLowerCase() }));
    inviting = false;
    if (!r.ok) {
      const m = inviteMessage(r);
      await syncState();
      if ('fields' in m) {
        errors = m.fields;
        return focusFirstError(m.fields, ORDER, idOf);
      }
      formError = m.form;
      return;
    }
    const code = (r.data as { code?: unknown })?.code;
    if (typeof code !== 'string') {
      formError = TEAM_TEXT.loadFailed;
      return;
    }
    await showCode({ code, who: email.trim(), name: n, username: username.trim().toLowerCase(), invite: true });
    email = '';
    username = '';
    name = '';
    role = 'publisher';
    await load();
  }

  // A secret shown on screen goes away after 60 seconds, when the app locks and when this page is left: the text is removed from
  // the page itself (shown = null removes the element), not hidden by CSS.
  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  function hideShown() {
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = null;
    shown = null;
    copyStatus = '';
  }
  $effect(() => {
    if ($locked) hideShown();
  });
  onDestroy(hideShown);

  async function showCode(c: NonNullable<typeof shown>) {
    shown = c;
    copyStatus = '';
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(hideShown, SHOWN_MS);
    await tick();
    document.getElementById('code-title')?.focus();
  }

  async function copy() {
    if (!shown) return;
    try {
      await cms.copyText(shown.code, true);
      copyStatus = TEAM_TEXT.copied;
    } catch {
      copyStatus = TEAM_TEXT.notCopied;
    }
  }

  // Unlock from the row: clears an account lock (wrong tries by others) and the lock after 100 wrong OTPs
  let unlocking = $state<number | null>(null);
  let rowStatus = $state('');
  let rowError = $state('');

  async function unlock(m: Member) {
    if (unlocking != null) return;
    unlocking = m.id;
    rowStatus = TEAM_TEXT.unlocking;
    rowError = '';
    const r = await safe(() => cms.call('team.unlock', { userId: String(m.id) }));
    unlocking = null;
    if (!r.ok) {
      rowStatus = '';
      rowError = await failed(r);
      return;
    }
    rowStatus = `${m.name}: ${TEAM_TEXT.unlocked}`;
    await load();
  }

  /** Runs one change on the open person; the list and the person are read again afterwards. */
  async function act(run: () => ReturnType<typeof cms.call>, ok: string, after?: (data: unknown) => Promise<void>, purpose?: 'email' | 'authreset' | 'delete') {
    if (acting || openId == null) return;
    acting = true;
    status = '';
    actError = '';
    const id = openId;
    const r = await safe(run);
    acting = false;
    if (!r.ok) {
      if (needsStepUp(r)) {
        stepPurpose = purpose;
        stepRetry = () => act(run, ok, after, purpose);
        return;
      }
      actError = await failed(r);
      return;
    }
    status = ok;
    await after?.(r.data);
    await load();
    if (openId === id) await loadPerson(id);
    await tick();
    // the pressed button may be gone (Switch off becomes Switch on): focus stays with the person
    if (document.activeElement === document.body) document.getElementById('person-title')?.focus();
  }

  const uid = () => ({ userId: String(openId) });

  function saveRole() {
    void act(() => cms.call('team.patch', uid(), { role: newRole }), TEAM_TEXT.roleSaved);
  }

  function ask(title: string, text: string, label: string, run: () => Promise<void>) {
    confirm = { title, text, label, run };
  }

  function switchOff() {
    if (!open) return;
    ask(`Switch off ${open.name}?`, 'They are signed out at once and cannot sign in until you switch the account on again.', 'Switch off',
      () => act(() => cms.call('team.patch', uid(), { active: false }), TEAM_TEXT.switchedOff));
  }

  function switchOn() {
    void act(() => cms.call('team.patch', uid(), { active: true }), TEAM_TEXT.switchedOn);
  }

  function reset() {
    if (!open) return;
    const who = open.email;
    const name = open.name;
    ask(`Reset ${open.name}?`, 'Their password, authenticator and backup one-time passwords (OTPs) are cleared and they are signed out. A temporary password is made, emailed to them and shown to you once. They use it to create a new password. Their profile and drafts stay.', 'Reset password',
      () => act(() => cms.call('team.reset', uid()), TEAM_TEXT.resetDone, async (data) => {
        const t = resetResult(data);
        if (t) await showCode({ code: t.temp, who, name, invite: false, emailed: t.emailed });
        else {
          status = '';
          actError = TEAM_TEXT.resetNoTemp;
        }
      }));
  }

  function endAll() {
    void act(() => cms.call('team.endSessions', uid()), TEAM_TEXT.sessionsEnded);
  }

  function removeDevice(d: Device) {
    ask('Remove this computer?', `“${d.name || 'Unnamed computer'}” is signed out. A new sign-in from it sends an alert again.`, 'Remove',
      () => act(() => cms.call('team.removeDevice', { ...uid(), deviceId: String(d.id) }), TEAM_TEXT.deviceRemoved));
  }

  async function answer(ok: boolean) {
    const c = confirm;
    confirm = null;
    if (ok && c) await c.run();
  }

  // Edit details (name, username, email) of the open person
  let editing = $state(false);
  let ed = $state({ name: '', username: '', email: '' });
  let edErrors = $state<Record<string, string>>({});
  const ED_ORDER = ['name', 'username', 'email'];
  const edId = (k: string) => `ed-${k}`;

  function startEdit() {
    if (!open) return;
    ed = { name: open.name, username: open.username ?? '', email: open.email };
    edErrors = {};
    editing = true;
    status = '';
    actError = '';
    void tick().then(() => document.getElementById('ed-name')?.focus());
  }
  function stopEdit() {
    editing = false;
    edErrors = {};
  }
  function saveEdit(e: SubmitEvent) {
    e.preventDefault();
    if (!open || acting) return;
    const p = identityProblems(ed);
    edErrors = p;
    if (Object.keys(p).length) return focusFirstError(p, ED_ORDER, edId);
    const changes = identityChanges(open, ed);
    if (!Object.keys(changes).length) {
      status = ACCOUNT_TEXT.identityNone;
      editing = false;
      return;
    }
    const { email, ...rest } = changes;
    const startEmail = () => act(() => cms.call('team.identity', uid(), { email }), ACCOUNT_TEXT.emailPendingOwner, async (data) => {
      if ((data as { emailPending?: boolean } | null)?.emailPending) { pendingEmail = true; pendingOtp = ''; }
      editing = false;
    }, 'email');
    if (Object.keys(rest).length) {
      void act(() => cms.call('team.identity', uid(), rest), ACCOUNT_TEXT.identitySaved, async () => {
        editing = false;
        if (email) await startEmail();
      });
    } else void startEmail();
  }

  // the owner's email change for a member: the member reads the OTP from their NEW address, the owner types it here
  let pendingEmail = $state(false);
  let pendingOtp = $state('');
  let pendingError = $state('');
  async function confirmEmail(e: SubmitEvent) {
    e.preventDefault();
    if (!open || acting) return;
    const o = cleanEmailOtp(pendingOtp);
    const p = emailOtpProblem(pendingOtp);
    if (p) { pendingError = p; return; }
    pendingError = '';
    acting = true;
    const r = await safe(() => cms.call('team.emailConfirm', uid(), { otp: o }));
    acting = false;
    pendingOtp = '';
    if (!r.ok) {
      pendingError = await failed(r);
      if (r.error === 'otp_expired' || r.error === 'otp_too_many') pendingEmail = false;
      return;
    }
    pendingEmail = false;
    status = ACCOUNT_TEXT.identitySaved;
    await load();
    if (openId != null) await loadPerson(openId);
  }

  function resetAuthenticator() {
    if (!open) return;
    ask(`Reset the authenticator of ${open.name}?`, 'Their authenticator and backup one-time passwords (OTPs) are removed and they are signed out. Their password stays. They turn on a new authenticator the next time they sign in.', 'Reset authenticator',
      () => act(() => cms.call('team.authenticatorReset', uid()), ACCOUNT_TEXT.authResetDone, undefined, 'authreset'));
  }

  // Delete: only a switched-off person who published nothing; the person's name is typed to confirm
  let deleting = $state<Member | null>(null);
  let delTyped = $state('');
  let delBusy = $state(false);
  let delError = $state('');
  const delBlock = $derived(open ? deleteBlock(open, $me?.id) : null);
  function askDelete() {
    if (!open || delBlock) return;
    deleting = open;
    delTyped = '';
    delError = '';
  }
  function cancelDelete() {
    deleting = null;
    delTyped = '';
    delError = '';
  }
  async function doDelete(e: Event) {
    e.preventDefault();
    const m = deleting;
    if (!m || delBusy || !namesMatch(delTyped, m.name)) return;
    delBusy = true;
    delError = '';
    const r = await safe(() => cms.call('team.delete', { userId: String(m.id) }));
    delBusy = false;
    if (!r.ok) {
      if (needsStepUp(r)) {
        stepPurpose = 'delete';
        stepRetry = () => doDelete(e);
        return;
      }
      delError = await failed(r);
      return;
    }
    deleting = null;
    delTyped = '';
    openId = null;
    editing = false;
    rowStatus = `${m.name}: ${ACCOUNT_TEXT.deleteDone}`;
    await load();
  }

  $effect(() => {
    // a person who is not the one open any more takes the form with them
    if (openId == null) { editing = false; pendingEmail = false; pendingOtp = ''; }
  });
  $effect(() => {
    if ($locked) {
      pendingOtp = '';
      delTyped = '';
      stepRetry = null;
    }
  });

  onMount(load);
</script>

<div class="team">
  <PageHeader eyebrow="Configuration" title="Team" subtitle="Everyone who can sign in to the admin app. Only you see this page.">
    {#snippet actions()}
      <Button variant="secondary" icon="refresh-cw" aria-disabled={loading ? 'true' : undefined} aria-busy={loading ? 'true' : undefined}
        onclick={() => { if (!loading) load(); }}>Refresh</Button>
    {/snippet}
  </PageHeader>

  <section aria-labelledby="roles-title">
    <h2 id="roles-title" class="section-label">Roles and what they may do</h2>
    <ul class="roles">
      {#each ROLES as r, i (r.id)}
        <li class="rcard role-{r.id}" style:--rc-l={ROLE_THEMES[r.id].light.focus} style:--rc-d={ROLE_THEMES[r.id].dark.focus} style:--i={i}>
          <div class="rtop">
            <span class="rtile"><Icon name={r.icon} size={20} /></span>
            <div class="rname">
              <h3>{r.name}</h3>
              {#if !loading && !loadError}
                <p class="rcount" title="Counted from the people listed below">{countOf(r.id) === 1 ? '1 person' : `${countOf(r.id)} people`}</p>
              {/if}
            </div>
          </div>
          <p class="rtext">{r.text}</p>
          <ul class="can" aria-label="{r.name} may">
            {#each r.can as c (c)}<li><Icon name="check" size={15} />{c}</li>{/each}
          </ul>
        </li>
      {/each}
    </ul>
  </section>

  {#if shown}
    <section class="card code-card" aria-labelledby="code-title">
      <h2 id="code-title" tabindex="-1">{shown.invite ? 'Invitation key' : 'Temporary password'} for {shown.invite ? shown.who : shown.name}</h2>
      {#if shown.invite && shown.username}<p class="note" data-testid="invite-username">Username: <strong>{shown.username}</strong>. Tell them this with the key.</p>{/if}
      <p class="code" data-testid={shown.invite ? 'invite-code' : 'temp-password'}>{shown.code}</p>
      <div class="actions tight">
        <button type="button" class="btn btn-secondary" onclick={copy}>Copy</button>
        <p class="status" role="status">{copyStatus}</p>
      </div>
      <p class="note">{shown.invite ? TEAM_TEXT.codeOnce : TEAM_TEXT.tempOnce}</p>
      {#if shown.invite}<p class="note">{TEAM_TEXT.verifyAddress}</p>{:else}<p class="note" data-testid="temp-emailed">{shown.emailed ? emailedLine(shown.name) : TEAM_TEXT.notEmailed}</p>{/if}
      <div class="actions tight">
        <button type="button" class="link-btn" onclick={hideShown}>{shown.invite ? 'Done, hide the key' : 'Done, hide the password'}</button>
      </div>
    </section>
  {/if}

  <div class="grid">
    <section class="card" aria-labelledby="people-title">
      <h2 id="people-title">People</h2>
      {#if loading || ($waitShown && !loadError)}
        <Loader label="Loading…" shown={$waitShown} />
      {:else if loadError}
        <p class="form-error" role="alert">{loadError}</p>
        <div class="actions tight"><button type="button" class="btn btn-secondary" onclick={load}>Try again</button></div>
      {:else}
        <table class="table">
          <thead>
            <tr><th scope="col">Name</th><th scope="col">Role</th><th scope="col">Setup</th><th scope="col">Last seen</th><th scope="col">Computers</th><th scope="col">Account</th><th scope="col"><span class="visually-hidden">Actions</span></th></tr>
          </thead>
          <tbody use:reveal>
            {#each team as m (m.id)}
              <tr class:sel={m.id === openId}>
                <td><span class="name" title={m.name}>{m.name}</span>{#if m.username}<span class="muted uname" data-testid="member-username">{m.username}</span>{/if}<span class="muted email">{emailHead(m.email)}<wbr />{emailTail(m.email)}</span></td>
                <td class="cap nowrap"><span class="role role-{roleOf(m.role)}" style:--rc-l={ROLE_THEMES[roleOf(m.role)].light.focus}
                  style:--rc-d={ROLE_THEMES[roleOf(m.role)].dark.focus}><Icon name={ROLE_ICON[roleOf(m.role)]} size={15} />{m.role}</span></td>
                <td class="nowrap">{m.setupDone ? 'Done' : 'Not yet'}</td>
                <td class="nowrap" title={m.lastSeen == null ? undefined : when(m.lastSeen)}>{day(m.lastSeen)}</td>
                <td class="nowrap" data-testid="device-count">{m.deviceCount ?? 0}</td>
                <td class="nowrap">
                  <span class="tag" class:on={m.active} class:off={!m.active}>{m.active ? 'On' : 'Switched off'}</span>
                  {#if m.locked}<span class="tag off locked" data-testid="locked-tag">Locked</span>{/if}
                </td>
                <td><div class="row-acts">
                  {#if m.locked && m.id !== $me?.id}
                    <button type="button" class="btn btn-secondary btn-sm" disabled={unlocking != null} onclick={() => unlock(m)}>
                      {#if unlocking === m.id}<Loader label="Unlocking…" size="sm" inline status={false} />{:else}Unlock{/if}<span class="visually-hidden"> {m.name}</span></button>
                  {/if}
                  <button type="button" class="btn btn-secondary btn-sm" aria-expanded={m.id === openId} aria-controls="person"
                    onclick={() => manage(m)}>{m.id === openId ? 'Close' : 'Manage'}<span class="visually-hidden"> {m.name}</span></button>
                </div></td>
              </tr>
            {/each}
          </tbody>
        </table>
        <p class="status" role="status" data-testid="unlock-status">{rowStatus}</p>
        {#if rowError}<p class="form-error" role="alert">{rowError}</p>{/if}
      {/if}
    </section>

    <section class="card" aria-labelledby="invite-title">
      <h2 id="invite-title">Invite a person</h2>
      <form novalidate onsubmit={invite} aria-describedby={formError ? 'ti-form-error' : undefined}>
        <div class="field">
          <label for="ti-email">Email</label>
          <input id="ti-email" type="email" autocomplete="off" bind:value={email}
            aria-invalid={errors.email ? 'true' : undefined} aria-describedby={describedBy(errors.email && 'ti-email-error')} />
          {#if errors.email}<p class="field-error" id="ti-email-error">{errors.email}</p>{/if}
        </div>
        <div class="field">
          <label for="ti-username">Username</label>
          <input id="ti-username" type="text" maxlength={CAPS.username} autocomplete="off" autocapitalize="off" spellcheck="false" bind:value={username}
            aria-invalid={errors.username ? 'true' : undefined} aria-describedby={describedBy('ti-username-hint', errors.username && 'ti-username-error')} />
          <p class="hint" id="ti-username-hint">What they sign in with. Letters, digits, dots, underscores or hyphens.</p>
          {#if errors.username}<p class="field-error" id="ti-username-error">{errors.username}</p>{/if}
        </div>
        <div class="field">
          <label for="ti-name">Name</label>
          <input id="ti-name" type="text" autocomplete="off" bind:value={name}
            aria-invalid={errors.name ? 'true' : undefined} aria-describedby={describedBy('ti-name-hint', errors.name && 'ti-name-error')} />
          <p class="hint" id="ti-name-hint">As it will appear on their articles.</p>
          {#if errors.name}<p class="field-error" id="ti-name-error">{errors.name}</p>{/if}
        </div>
        <div class="field">
          <label for="ti-role">Role</label>
          <select id="ti-role" bind:value={role} aria-invalid={errors.role ? 'true' : undefined}
            aria-describedby={describedBy('ti-role-hint', errors.role && 'ti-role-error')}>
            <option value="publisher">Publisher</option>
            <option value="admin">Admin</option>
          </select>
          <p class="hint" id="ti-role-hint">Publishers write drafts. Admins also publish and unpublish.</p>
          {#if errors.role}<p class="field-error" id="ti-role-error">{errors.role}</p>{/if}
        </div>
        <button class="btn btn-primary btn-block" type="submit" disabled={inviting}>{#if inviting}<Loader label="Inviting…" size="sm" inline status={false} />{:else}Invite{/if}</button>
        {#if formError}<p class="form-error" id="ti-form-error" role="alert">{formError}</p>{/if}
      </form>
    </section>
  </div>

  {#if open}
    <section class="card person" id="person" aria-labelledby="person-title">
      <h2 id="person-title" tabindex="-1">{open.name}</h2>
      <p class="muted">{open.email}{#if open.username} · {open.username}{/if}</p>
      <p class="status" role="status">{status}</p>
      {#if actError}<p class="form-error" role="alert">{actError}</p>{/if}

      {#if open.role !== 'owner'}
        <div class="rows">
          <div class="row">
            <div class="field inline">
              <label for="tp-role">Role</label>
              <select id="tp-role" bind:value={newRole}>
                <option value="publisher">Publisher</option>
                <option value="admin">Admin</option>
              </select>
            </div>
            <button type="button" class="btn btn-secondary" disabled={acting || newRole === open.role} onclick={saveRole}>Save role</button>
          </div>
          <div class="row">
            {#if open.active}
              <button type="button" class="btn btn-danger" disabled={acting} onclick={switchOff}>Switch off</button>
            {:else}
              <button type="button" class="btn btn-secondary" disabled={acting} onclick={switchOn}>Switch on</button>
            {/if}
            <button type="button" class="btn btn-danger" disabled={acting || !open.active} onclick={reset}>Reset password</button>
            {#if !open.active}<p class="muted">Switch the account on to reset it.</p>{/if}
          </div>
          <div class="row">
            <button type="button" class="btn btn-secondary" disabled={acting || editing} onclick={startEdit}>Edit details</button>
            <button type="button" class="btn btn-danger" disabled={acting || !open.active} onclick={resetAuthenticator}>Reset authenticator</button>
            <button type="button" class="btn btn-danger" aria-disabled={delBlock ? 'true' : undefined} aria-describedby={delBlock ? 'del-why' : undefined}
              onclick={() => { if (!delBlock) askDelete(); }}>Delete</button>
            {#if delBlock}<p class="muted" id="del-why">{delBlock}</p>{/if}
          </div>
          {#key open.id}<TeamPasskeys userId={open.id} name={open.name} />{/key}
          {#if pendingEmail}
            <form class="edit" novalidate onsubmit={confirmEmail} aria-label="Confirm the new email of {open.name}">
              <div class="field">
                <label for="pe-otp">{ACCOUNT_TEXT.emailConfirmLabel}</label>
                <input id="pe-otp" type="text" autocomplete="off" spellcheck="false" bind:value={pendingOtp} aria-invalid={pendingError ? 'true' : undefined}
                  aria-describedby={describedBy('pe-hint', pendingError && 'pe-error')} />
                <p class="hint" id="pe-hint">{ACCOUNT_TEXT.emailPendingOwner}</p>
                {#if pendingError}<p class="field-error" id="pe-error" role="alert">{pendingError}</p>{/if}
              </div>
              <div class="actions tight">
                <button class="btn btn-primary" type="submit" disabled={acting}>Change email</button>
                <button type="button" class="link-btn" onclick={() => { pendingEmail = false; pendingOtp = ''; pendingError = ''; }}>Cancel</button>
              </div>
            </form>
          {/if}
          {#if editing}
            <form class="edit" novalidate onsubmit={saveEdit} aria-label="Edit details of {open.name}">
              <div class="field">
                <label for="ed-name">Name</label>
                <input id="ed-name" type="text" autocomplete="off" bind:value={ed.name} aria-invalid={edErrors.name ? 'true' : undefined}
                  aria-describedby={describedBy(edErrors.name && 'ed-name-error')} />
                {#if edErrors.name}<p class="field-error" id="ed-name-error">{edErrors.name}</p>{/if}
              </div>
              <div class="field">
                <label for="ed-username">Username</label>
                <input id="ed-username" type="text" maxlength={CAPS.username} autocomplete="off" autocapitalize="off" spellcheck="false" bind:value={ed.username}
                  aria-invalid={edErrors.username ? 'true' : undefined} aria-describedby={describedBy('ed-username-hint', edErrors.username && 'ed-username-error')} />
                <p class="hint" id="ed-username-hint">{ACCOUNT_TEXT.identityUsernameNote}</p>
                {#if edErrors.username}<p class="field-error" id="ed-username-error">{edErrors.username}</p>{/if}
              </div>
              <div class="field">
                <label for="ed-email">Email</label>
                <input id="ed-email" type="email" autocomplete="off" bind:value={ed.email} aria-invalid={edErrors.email ? 'true' : undefined}
                  aria-describedby={describedBy('ed-email-hint', edErrors.email && 'ed-email-error')} />
                <p class="hint" id="ed-email-hint">{ACCOUNT_TEXT.identityEmailNote}</p>
                {#if edErrors.email}<p class="field-error" id="ed-email-error">{edErrors.email}</p>{/if}
              </div>
              <div class="actions tight">
                <button class="btn btn-primary" type="submit" disabled={acting}>{#if acting}<Loader label="Saving…" size="sm" inline status={false} />{:else}Save details{/if}</button>
                <button type="button" class="link-btn" onclick={stopEdit}>Cancel</button>
              </div>
            </form>
          {/if}
        </div>
      {:else}
        <p class="muted">This is your own account. Change your password, authenticator and backup one-time passwords (OTPs), end sessions and remove computers on the Account page.</p>
        <div class="actions tight"><button type="button" class="btn btn-secondary" onclick={() => openPage('account')}>Open Account</button></div>
      {/if}

      <div class="lists">
        <div>
          <h3>Sessions</h3>
          {#if sessions.length}
            <ul class="items" aria-label="Sessions of {open.name}">
              {#each sessions as s (s.id)}
                <li><span class="dev">{s.device || 'Unnamed computer'}</span><span class="muted">Started {when(s.created_at)}. Last used {when(s.seen_at)}.</span></li>
              {/each}
            </ul>
            {#if !self}<div class="actions tight"><button type="button" class="btn btn-secondary" disabled={acting} onclick={endAll}>Sign out everywhere</button></div>{/if}
          {:else}
            <p class="muted">Not signed in anywhere.</p>
          {/if}
        </div>
        <div>
          <h3>Computers</h3>
          {#if devices.length}
            <ul class="items" aria-label="Computers of {open.name}">
              {#each devices as d (d.id)}
                <li>
                  <span class="dev">{d.name || 'Unnamed computer'}{#if d.current} <span class="tag">This computer</span>{/if}</span>
                  <span class="muted">First used {when(d.firstAt)}. Last used {when(d.lastAt)}.</span>
                  {#if !self}<button type="button" class="btn btn-secondary btn-sm" disabled={acting} onclick={() => removeDevice(d)}>Remove<span class="visually-hidden"> {d.name}</span></button>{/if}
                </li>
              {/each}
            </ul>
          {:else}
            <p class="muted">No computers.</p>
          {/if}
        </div>
      </div>
    </section>
  {/if}
</div>

{#if stepRetry}
  <StepUpDialog purpose={stepPurpose} onDone={stepDone} onCancel={() => { stepRetry = null; delBusy = false; }} />
{/if}

{#if deleting}
  <Dialog title="Delete {deleting.name}?" describedBy="del-text" onCancel={cancelDelete} canCancel={() => !delBusy}
    initial={() => document.getElementById('del-typed') ?? undefined}>
    <form novalidate onsubmit={doDelete} id="del-form">
      <p id="del-text" class="del-text">The account of {deleting.name} is deleted for good. They cannot sign in again, and their drafts and pictures are removed. Posts they did not publish are not affected. This cannot be undone. Type their name to confirm.</p>
      <div class="field">
        <label for="del-typed">Type “{deleting.name}”</label>
        <input id="del-typed" type="text" autocomplete="off" spellcheck="false" bind:value={delTyped} aria-describedby={describedBy('del-text', delError && 'del-error')} />
        {#if delError}<p class="field-error" id="del-error" role="alert">{delError}</p>{/if}
      </div>
    </form>
    {#snippet actions()}
      <Button variant="secondary" onclick={cancelDelete}>Cancel</Button>
      <Button variant="danger" type="submit" form="del-form" aria-disabled={namesMatch(delTyped, deleting?.name ?? '') && !delBusy ? undefined : 'true'}>
        {#if delBusy}<Loader label="Deleting…" size="sm" inline status={false} />{:else}Delete account{/if}
      </Button>
    {/snippet}
  </Dialog>
{/if}

{#if confirm}
  <ConfirmDialog title={confirm.title} text={confirm.text} confirmLabel={confirm.label}
    onConfirm={() => answer(true)} onCancel={() => answer(false)} />
{/if}

<style>
  .team { display: grid; gap: 1.5rem; max-width: 76rem; container: team / inline-size; }
  .team > :global(.ph) { margin-bottom: 0; }
  .team h2.section-label { /* beats the Shell's .page h2 */
    display: flex; align-items: center; gap: 0.75rem; margin: 0 0 0.75rem; font-size: 0.75rem; font-weight: 700; letter-spacing: 0.1em;
    text-transform: uppercase; color: var(--t-text-muted);
  }
  .team h2.section-label::after { content: ''; flex: 1; height: 1px; background: var(--t-hairline); }
  /* each card in its role's colour (the focus colour of that role's theme, light or dark: made for 3:1 on every surface;
     the accents fell under 3:1 on another role's dark page): icons and the top line only */
  .roles { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 1rem; margin: 0; padding: 0; list-style: none; }
  .rcard, .role { --rc: var(--rc-l); }
  :global(:root[data-mode='dark']) .rcard, :global(:root[data-mode='dark']) .role { --rc: var(--rc-d); }
  .rcard {
    position: relative; overflow: hidden; display: grid; align-content: start; gap: 0.6rem; padding: 1.15rem 1.2rem 1.1rem; min-width: 0;
    border-radius: var(--radius); background: var(--t-surface); backdrop-filter: var(--t-glass-blur);
    border: 1px solid var(--t-glass-edge); box-shadow: var(--t-glass-shadow);
  }
  .rcard::before { content: ''; position: absolute; inset: 0 0 auto; height: 3px; background: var(--rc); }
  @media (prefers-reduced-transparency: reduce) { .rcard { background: var(--t-surface-strong); backdrop-filter: none; } }
  @media (prefers-reduced-motion: no-preference) {
    .rcard { animation: team-card-in 0.4s ease-out backwards; animation-delay: calc(var(--i) * 50ms); }
  }
  @keyframes team-card-in { from { opacity: 0; transform: translateY(14px); } }
  .rtop { display: flex; align-items: center; gap: 0.75rem; }
  .rtile {
    display: grid; place-items: center; width: 2.6rem; height: 2.6rem; flex: none; border-radius: 12px; color: var(--rc);
    background: color-mix(in srgb, var(--rc) 12%, transparent); border: 1px solid color-mix(in srgb, var(--rc) 45%, transparent);
  }
  .rname { min-width: 0; }
  .rname h3 { margin: 0; font-size: 1.05rem; line-height: 1.25; }
  .rcount { margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); font-variant-numeric: tabular-nums; }
  .rtext { margin: 0; color: var(--t-text-muted); font-size: 0.9rem; }
  .can { margin: 0; padding: 0; list-style: none; display: grid; gap: 0.35rem; font-size: 0.875rem; color: var(--t-text); }
  .can li { display: flex; align-items: flex-start; gap: 0.45rem; }
  .can :global(.icon) { margin-top: 0.15rem; color: var(--rc); }
  .role { display: inline-flex; align-items: center; gap: 0.35rem; font-weight: 600; color: var(--t-text); }
  .role :global(.icon) { color: var(--rc); }
  @media (max-width: 62rem) { .roles { grid-template-columns: 1fr; } }
  .grid { display: grid; grid-template-columns: minmax(0, 1fr) 20rem; gap: 1.5rem; align-items: start; }
  /* a long name: two lines at most, the whole name in the tooltip (Task 9 fix round 1) */
  .name { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; font-weight: 700; color: var(--text); }
  .cap { text-transform: capitalize; }
  .email { overflow-wrap: anywhere; }
  .uname { display: block; font-weight: 600; }
  tr.sel td { background: var(--bg-alt); }
  .code-card { border-color: var(--btn-bg); }
  .row-acts { display: flex; flex-wrap: wrap; gap: 0.4rem; justify-content: flex-end; }
  .locked { margin-left: 0.3rem; }
  .code {
    margin: 0.5rem 0 0; font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; font-size: 1.6rem;
    letter-spacing: 0.12em; color: var(--text); user-select: all;
  }
  .note { margin: 0.6rem 0 0; color: var(--text-2); }
  .actions.tight { margin-top: 0.75rem; }
  .person h3 { margin: 0 0 0.5rem; font-size: 1rem; }
  .person .muted { margin: 0; }
  .rows { display: grid; gap: 0.75rem; margin: 1rem 0 1.5rem; }
  .row { display: flex; flex-wrap: wrap; align-items: end; gap: 0.75rem; }
  .field.inline { margin: 0; min-width: 12rem; }
  /* a button that is only advised against keeps readable colours (4.5:1); the dashed edge and the reason beside it say it will not act */
  .btn[aria-disabled='true'] { border-style: dashed; cursor: not-allowed; }
  .edit { display: grid; gap: 0.25rem; max-width: 34rem; margin-top: 0.5rem; }
  .del-text { margin: 0 0 1rem; color: var(--t-text); overflow-wrap: anywhere; }
  .lists { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 2rem; }
  .items { margin: 0; padding: 0; list-style: none; display: grid; gap: 0.6rem; }
  .items li { display: grid; gap: 0.2rem; padding: 0.65rem 0.8rem; border: 1px solid var(--line-soft); border-radius: 8px; justify-items: start; }
  .dev { font-weight: 600; color: var(--text); overflow-wrap: anywhere; }
  /* by the page's own width (the sidebar takes 256 px): at 1280 px the people table was squeezed beside the invite form,
     a name and a date one word a line (look pass of Plan 1b Task 9) */
  @container team (max-width: 64rem) { .grid, .lists { grid-template-columns: 1fr; } }
</style>
