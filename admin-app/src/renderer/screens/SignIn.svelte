<script lang="ts">
  // Sign in (email, password, then a phone or recovery code only when the server asks), or accept an invite
  // (email, invite code, a new password twice). Passwords live only in this component and are cleared after use.
  import { tick } from 'svelte';
  import { cms, safe } from '../lib/cms';
  import { asMe, emailProblem, passwordProblem, signInMessage, MESSAGES, MIN_PASSWORD } from '../lib/forms';
  import { describedBy, focusFirstError } from '../lib/focus';
  import { route, syncState, notice } from '../lib/stores';

  let mode = $state<'signin' | 'invite'>('signin');
  let email = $state('');
  let password = $state('');
  let again = $state('');
  let invite = $state('');
  let code = $state('');
  let needCode = $state(false);
  let useRecovery = $state(false);
  let errors = $state<Record<string, string>>({});
  let formError = $state('');
  let busy = $state(false);

  const ORDER = ['email', 'invite', 'password', 'again', 'code'];
  const idOf = (k: string) => `si-${k}`;

  async function show(next: Record<string, string>) {
    errors = next;
    await focusFirstError(next, ORDER, idOf);
  }

  async function switchMode(next: 'signin' | 'invite') {
    mode = next;
    password = '';
    again = '';
    code = '';
    needCode = false;
    useRecovery = false;
    errors = {};
    formError = '';
    notice.set('');
    await tick();
    document.getElementById(idOf('email'))?.focus();
  }

  async function toggleRecovery() {
    useRecovery = !useRecovery;
    code = '';
    errors = {};
    await tick();
    document.getElementById(idOf('code'))?.focus();
  }

  async function signIn(e: SubmitEvent) {
    e.preventDefault();
    if (busy) return;
    formError = '';
    const f: Record<string, string> = {};
    const eBad = emailProblem(email);
    if (eBad) f.email = eBad;
    if (!password) f.password = MESSAGES.passwordRequired;
    if (needCode && !code.trim()) f.code = useRecovery ? MESSAGES.recoveryRequired : MESSAGES.codeRequired;
    else if (needCode && !useRecovery && !/^\d{6}$/.test(code.trim())) f.code = MESSAGES.codeShape;
    if (Object.keys(f).length) {
      if (!needCode) password = ''; // waiting for a code, the password already given is kept for that one try
      return show(f);
    }
    errors = {};
    busy = true;
    const c = code.trim();
    const r = await safe(() =>
      cms.deriveAndLogin(email.trim(), password, needCode && !useRecovery ? c : undefined, needCode && useRecovery ? c : undefined),
    );
    busy = false;
    if (r.ok) {
      password = '';
      code = '';
      const m = asMe((r.data as { me?: unknown })?.me);
      if (m) route(m);
      else formError = MESSAGES.server;
      return;
    }
    if (r.error === 'code_needed' && !needCode) {
      needCode = true;
      await tick();
      document.getElementById(idOf('code'))?.focus();
      return;
    }
    const withCode = needCode;
    password = '';
    code = '';
    needCode = false;
    useRecovery = false;
    formError = signInMessage(r, withCode);
    await syncState();
    await tick();
    document.getElementById(idOf('password'))?.focus();
  }

  async function accept(e: SubmitEvent) {
    e.preventDefault();
    if (busy) return;
    formError = '';
    const f: Record<string, string> = {};
    const eBad = emailProblem(email);
    if (eBad) f.email = eBad;
    if (!invite.trim()) f.invite = MESSAGES.inviteRequired;
    const p = passwordProblem(password, again, email.trim());
    if (p) f[p.field] = p.message;
    if (Object.keys(f).length) {
      password = '';
      again = '';
      return show(f);
    }
    errors = {};
    busy = true;
    const pw = password;
    password = '';
    again = '';
    const r = await safe(() => cms.acceptInvite(email.trim(), invite.trim(), pw));
    busy = false;
    if (r.ok) {
      const m = asMe((r.data as { me?: unknown })?.me);
      if (m) route(m);
      else formError = MESSAGES.server;
      return;
    }
    formError = signInMessage(r, false);
    await syncState();
    await tick();
    document.getElementById(idOf(r.error === 'invite_invalid' ? 'invite' : 'password'))?.focus();
  }
</script>

<main class="screen">
  <section class="panel" aria-labelledby="si-title">
    <p class="brand">Mayobe Bros Admin</p>
    {#if mode === 'signin'}
      <h1 id="si-title">Sign in</h1>
      {#if $notice}<p class="lead" role="status">{$notice}</p>{/if}
      <form novalidate onsubmit={signIn} aria-describedby={formError ? 'si-form-error' : undefined}>
        <div class="field">
          <label for="si-email">Email</label>
          <input id="si-email" type="email" autocomplete="username" bind:value={email} disabled={needCode}
            aria-invalid={errors.email ? 'true' : undefined} aria-describedby={describedBy(errors.email && 'si-email-error')} />
          {#if errors.email}<p class="field-error" id="si-email-error">{errors.email}</p>{/if}
        </div>
        <div class="field">
          <label for="si-password">Password</label>
          <input id="si-password" type="password" autocomplete="current-password" bind:value={password} disabled={needCode}
            aria-invalid={errors.password ? 'true' : undefined}
            aria-describedby={describedBy(errors.password && 'si-password-error', formError && 'si-form-error')} />
          {#if errors.password}<p class="field-error" id="si-password-error">{errors.password}</p>{/if}
        </div>
        {#if needCode}
          <div class="field">
            {#if useRecovery}
              <label for="si-code">Recovery code</label>
              <input id="si-code" type="text" autocomplete="off" spellcheck="false" bind:value={code}
                aria-invalid={errors.code ? 'true' : undefined} aria-describedby={describedBy('si-code-hint', errors.code && 'si-code-error')} />
              <p class="hint" id="si-code-hint">One of the codes you saved, like ABCD-EFGH. Each works once.</p>
            {:else}
              <label for="si-code">Phone code</label>
              <input id="si-code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" bind:value={code}
                aria-invalid={errors.code ? 'true' : undefined} aria-describedby={describedBy('si-code-hint', errors.code && 'si-code-error')} />
              <p class="hint" id="si-code-hint">The 6 digits your authenticator app shows now.</p>
            {/if}
            {#if errors.code}<p class="field-error" id="si-code-error">{errors.code}</p>{/if}
            <div><button type="button" class="link-btn" onclick={toggleRecovery}>{useRecovery ? 'Use a phone code' : 'Use a recovery code'}</button></div>
          </div>
        {/if}
        <button class="btn btn-primary btn-block" type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        {#if formError}<p class="form-error" id="si-form-error" role="alert">{formError}</p>{/if}
      </form>
      <div class="actions">
        <button type="button" class="link-btn" onclick={() => switchMode('invite')}>I have an invite</button>
      </div>
    {:else}
      <h1 id="si-title">Accept your invite</h1>
      <p class="lead">Use the code from your invite and choose a password. Step 1 of setup.</p>
      <form novalidate onsubmit={accept} aria-describedby={formError ? 'si-form-error' : undefined}>
        <div class="field">
          <label for="si-email">Email</label>
          <input id="si-email" type="email" autocomplete="username" bind:value={email}
            aria-invalid={errors.email ? 'true' : undefined} aria-describedby={describedBy(errors.email && 'si-email-error')} />
          {#if errors.email}<p class="field-error" id="si-email-error">{errors.email}</p>{/if}
        </div>
        <div class="field">
          <label for="si-invite">Invite code</label>
          <input id="si-invite" type="text" autocomplete="off" spellcheck="false" bind:value={invite}
            aria-invalid={errors.invite ? 'true' : undefined} aria-describedby={describedBy(errors.invite && 'si-invite-error')} />
          {#if errors.invite}<p class="field-error" id="si-invite-error">{errors.invite}</p>{/if}
        </div>
        <div class="field">
          <label for="si-password">New password</label>
          <input id="si-password" type="password" autocomplete="new-password" bind:value={password}
            aria-invalid={errors.password ? 'true' : undefined}
            aria-describedby={describedBy('si-password-hint', errors.password && 'si-password-error')} />
          <p class="hint" id="si-password-hint">At least {MIN_PASSWORD} characters. Not a common password, not your email name.</p>
          {#if errors.password}<p class="field-error" id="si-password-error">{errors.password}</p>{/if}
        </div>
        <div class="field">
          <label for="si-again">New password again</label>
          <input id="si-again" type="password" autocomplete="new-password" bind:value={again}
            aria-invalid={errors.again ? 'true' : undefined} aria-describedby={describedBy(errors.again && 'si-again-error')} />
          {#if errors.again}<p class="field-error" id="si-again-error">{errors.again}</p>{/if}
        </div>
        <button class="btn btn-primary btn-block" type="submit" disabled={busy}>{busy ? 'Checking…' : 'Accept invite'}</button>
        {#if formError}<p class="form-error" id="si-form-error" role="alert">{formError}</p>{/if}
      </form>
      <div class="actions">
        <button type="button" class="link-btn" onclick={() => switchMode('signin')}>Back to sign in</button>
      </div>
    {/if}
  </section>
</main>
