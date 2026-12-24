<script lang="ts">
  // One dialog for every change on Settings: set or change a key (tested first), remove it from the app, put the earlier value
  // back, and the same for a plain setting (a text field, or a short list of answers for a setting that is a choice: the Claude
  // model, who can use the AI tools). A change asks for the authenticator one-time password (OTP) first when
  // the last one is more than 5 minutes old (the server decides: a 403 sends the person back here). The value lives only in this
  // component, while it is open: it is wiped on cancel, on success, when the app locks and when the dialog goes away, and it is
  // never put in a title, a label or an error. The server never sends a value back.
  import { tick, onDestroy } from 'svelte';
  import Dialog from '../ui/Dialog.svelte';
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';
  import Loader from '../ui/Loader.svelte';
  import { cms, safe } from '../lib/cms';
  import { syncState, locked } from '../lib/stores';
  import { describedBy } from '../lib/focus';
  import { totpProblem, normalise } from '../lib/otp';
  import { CAPS } from '../../shared/caps';
  import { plainValueOk, type PlainName } from '../../shared/vault';
  import {
    LABEL, HELP, CONN_TEXT, asConnections, outcomeOf, describeTest, fileProblem, changedText, hintText, sourceText, labelIn, choicesOf, inUse, valueText,
    type Connections, type SecretRow, type PlainRow, type Action, type Target,
  } from '../lib/connections';

  let { action, target, current, stepUpActive, maxLen, onStepUp, onDone, onCancel }: {
    action: Action;
    target: Target;
    current: SecretRow | PlainRow;
    /** Whether the page knew of a fresh authenticator OTP when it opened this (the server has the last word). */
    stepUpActive: boolean;
    /** The longest value the server takes for this name. */
    maxLen: number;
    /** The authenticator OTP was accepted: the server's time until which changes stay open. */
    onStepUp: (until: number) => void;
    /** The change went through: the new list (null when it could not be read: the page asks again) and a sentence. */
    onDone: (list: Connections | null, text: string) => void;
    onCancel: () => void;
  } = $props();

  const uid = `cdlg-${Math.random().toString(36).slice(2, 8)}`;
  const label = $derived(LABEL[target.name]);
  const isSecret = $derived(target.kind === 'secret');
  const isKeyFile = $derived(target.name === 'GOOGLE_SA_KEY');
  // a setting that is a choice shows its answers; one with a default (the AI settings) is always "in use", so it is changed, never set
  // svelte-ignore state_referenced_locally
  const choices = target.kind === 'plain' ? choicesOf(target.name) : null;
  // svelte-ignore state_referenced_locally
  const plainNow = 'value' in current ? inUse(current) : '';
  // svelte-ignore state_referenced_locally
  const hasDefault = 'default' in current && current.default !== '';
  // svelte-ignore state_referenced_locally
  const startOtp = !stepUpActive;

  let dlg: Dialog | undefined = $state();
  let phase = $state<'otp' | 'form' | 'failed'>(startOtp ? 'otp' : 'form');
  let busy = $state(false);
  let busyText = $state('');
  let otp = $state('');
  // svelte-ignore state_referenced_locally
  let value = $state(hasDefault && action === 'change' ? plainNow : ''); // an AI setting starts on the answer in use (never a secret)
  let shown = $state(false);
  let otpError = $state('');
  let fieldError = $state('');
  let formError = $state('');
  let note = $state('');
  let failed = $state<{ message: string; canSaveAnyway: boolean } | null>(null);
  let first: HTMLElement | undefined = $state();
  let fileEl: HTMLInputElement | undefined = $state();

  const title = $derived(
    action === 'remove'
      ? hasDefault ? `Use the default for ${labelIn(target.name)}` : `Remove ${label} from the app`
      : action === 'restore' ? `Put back the earlier ${label}`
        : hasDefault || (current.set && current.source === 'vault') ? `Change ${labelIn(target.name)}` : `Set ${label}`,
  );

  /** Everything typed or pasted is dropped. */
  function wipe() {
    value = '';
    otp = '';
    shown = false;
    failed = null;
  }
  $effect(() => {
    if ($locked) wipe();
  });
  onDestroy(wipe);

  function cancel() {
    wipe();
    onCancel();
  }

  async function focus(id: string) {
    await tick();
    document.getElementById(id)?.focus();
  }

  /** A 401 that ended the session has signed the app out already: look at the state before showing a sentence. */
  const oops = (): Promise<void> => syncState();

  // --- step 1: the authenticator OTP ---
  async function confirmOtp(e: Event) {
    e.preventDefault();
    if (busy) return;
    const problem = totpProblem(otp);
    if (problem) {
      otpError = problem;
      void focus(`${uid}-otp`);
      return;
    }
    otpError = '';
    busy = true;
    busyText = 'Checking';
    const r = await safe(() => cms.call('settings.stepUp', {}, { otp: normalise(otp) }));
    busy = false;
    if (!r.ok) {
      await oops();
      const o = outcomeOf(r);
      otpError = o.kind === 'error' ? o.text : CONN_TEXT.generic;
      void focus(`${uid}-otp`);
      return;
    }
    otp = '';
    note = '';
    const until = (r.data as { until?: unknown } | null)?.until;
    if (typeof until === 'number' && Number.isFinite(until)) onStepUp(until);
    phase = 'form';
    void focus(action === 'change' ? `${uid}-value` : `${uid}-go`);
  }

  // --- step 2: the change ---
  function call(skipTest: boolean) {
    const p = { [isSecret ? 'secret' : 'plain']: target.name };
    if (action === 'remove') return safe(() => cms.call(isSecret ? 'settings.delete' : 'settings.deletePlain', p));
    if (action === 'restore') return safe(() => cms.call('settings.restore', p));
    const body = isSecret ? { value, ...(skipTest ? { test: 'skip_after_fail' } : {}) } : { value };
    return safe(() => cms.call(isSecret ? 'settings.put' : 'settings.putPlain', p, body));
  }

  function doneText(data: unknown, skipTest: boolean): string {
    if (action === 'remove') return hasDefault ? `${label}: the default is in use again.` : `${label} was removed from the app.`;
    if (action === 'restore') return `The earlier ${label} is back in use.`;
    if (choices) return `${label}: ${valueText(target.name as PlainName, value)}.`;
    if (!isSecret) return `${label} was saved.`;
    if (skipTest) return `${label} was saved without a passing test.`;
    const t = describeTest((data as { test?: unknown } | null)?.test);
    if (t?.kind === 'pending') return `${label} was saved. ${t.lines[0]}`;
    return `${label} was saved. It passed its test.`;
  }

  async function run(skipTest = false) {
    if (busy) return;
    fieldError = '';
    formError = '';
    if (action === 'change') {
      if (!value.trim()) {
        fieldError = CONN_TEXT.valueRequired;
        void focus(`${uid}-value`);
        return;
      }
      // an AI model name with a wrong shape is told here, before anything is sent
      if (target.kind === 'plain' && !plainValueOk(target.name, value)) {
        fieldError = choices ? CONN_TEXT.badSetting : CONN_TEXT.badModel;
        void focus(`${uid}-value`);
        return;
      }
    }
    busy = true;
    busyText = action === 'change' && isSecret && !skipTest ? 'Testing the key' : action === 'remove' ? 'Removing' : action === 'restore' ? 'Putting it back' : 'Saving';
    const r = await call(skipTest);
    busy = false;
    if (r.ok) {
      const text = doneText(r.data, skipTest);
      const list = asConnections(r.data);
      wipe();
      dlg?.close(false);
      onDone(list, text);
      return;
    }
    await oops();
    const o = outcomeOf(r);
    if (o.kind === 'step_up') {
      otp = '';
      otpError = '';
      note = 'The last authenticator OTP is more than 5 minutes old. Enter a new one to go on.';
      phase = 'otp';
      void focus(`${uid}-otp`);
    } else if (o.kind === 'failed_test') {
      failed = { message: o.message, canSaveAnyway: o.canSaveAnyway };
      phase = 'failed';
      void focus(`${uid}-failed`);
    } else if (o.field) {
      fieldError = o.text;
      void focus(`${uid}-value`);
    } else {
      formError = o.text;
    }
  }
  function submit(e: Event) {
    e.preventDefault();
    void run(false);
  }

  function backToValue() {
    failed = null;
    phase = 'form';
    void focus(`${uid}-value`);
  }

  // --- the key file (Google) ---
  async function picked() {
    const f = fileEl?.files?.[0];
    if (!f) return;
    fieldError = '';
    const problem = fileProblem(f);
    if (problem) {
      fieldError = problem;
      if (fileEl) fileEl.value = '';
      return;
    }
    try {
      value = await f.text();
      shown = false;
    } catch {
      fieldError = CONN_TEXT.fileRead;
    }
    if (fileEl) fileEl.value = '';
    void focus(`${uid}-value`);
  }

  const lead = $derived(
    action === 'remove'
      ? hasDefault
        ? `The saved choice is dropped. The default is used again: ${valueText(target.name as PlainName, 'default' in current ? current.default : '')}.`
        : current.source === 'vault'
        ? 'The app stops using the saved value. The server’s own value, if it has one, is used again.'
        : 'Nothing is saved in the app for this one.'
      : action === 'restore'
        ? 'The earlier value is used again. The one in use now is kept as the earlier one, so you can swap back.'
        : isKeyFile
          ? 'Paste the key file or choose it from your computer. It is tested before it is saved.'
          : isSecret
            ? 'Paste the new value. It is tested before it is saved.'
            : choices ? HELP[target.name] : 'Type the new value.',
  );
  const goLabel = $derived(action === 'remove' ? (hasDefault ? 'Use the default' : 'Remove') : action === 'restore' ? 'Put back' : isSecret ? 'Test and save' : 'Save');
</script>

<Dialog bind:this={dlg} {title} titleId="{uid}-title" describedBy="{uid}-lead" onCancel={cancel} class="cd" initial={() => first ?? document.getElementById(`${uid}-value`) ?? undefined}>
  {#if startOtp && phase !== 'failed'}<p class="step" data-testid="dialog-step">Step {phase === 'otp' ? 1 : 2} of 2: {phase === 'otp' ? 'confirm it is you' : action === 'change' ? 'the value' : 'the change'}</p>{/if}
  {#if phase === 'otp'}
    <form id="{uid}-form" novalidate onsubmit={confirmOtp} aria-describedby={otpError ? `${uid}-otp-error` : undefined}>
      <p class="lead" id="{uid}-lead">Enter the one-time password (OTP) from your authenticator app. It opens changes for 5 minutes.</p>
      {#if note}<p class="note" role="status">{note}</p>{/if}
      <div class="field">
        <label for="{uid}-otp">Authenticator OTP</label>
        <input id="{uid}-otp" bind:this={first} class="otp-input" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="8" spellcheck="false"
          bind:value={otp} disabled={busy} aria-invalid={otpError ? 'true' : undefined} aria-describedby={describedBy(otpError && `${uid}-otp-error`)} />
        {#if otpError}<p class="field-error" id="{uid}-otp-error">{otpError}</p>{/if}
      </div>
    </form>
  {:else if phase === 'failed' && failed}
    <p class="lead" id="{uid}-lead">The value was not saved.</p>
    <div class="bad" id="{uid}-failed" tabindex="-1" role="alert" bind:this={first}>
      <Icon name="circle-alert" size={18} />
      <div>
        <p class="bad-title">It did not pass its test.</p>
        <p class="bad-text">{failed.message}</p>
      </div>
    </div>
    {#if failed.canSaveAnyway}
      <p class="muted">You can still save it. Anything that uses it may stop working until it is fixed. The email about the change says its test failed.</p>
    {:else}
      <p class="muted" data-testid="refused-final">{CONN_TEXT.refusedFinal}</p>
    {/if}
  {:else}
    <form id="{uid}-form" novalidate onsubmit={submit} aria-describedby={describedBy(formError && `${uid}-form-error`)}>
      <p class="lead" id="{uid}-lead">{lead}</p>
      {#if action === 'change' && choices}
        <fieldset class="choices" aria-describedby={describedBy(fieldError && `${uid}-value-error`)}>
          <legend class="visually-hidden">{LABEL[target.name]}</legend>
          {#each choices as c (c.value)}
            <label class="choice" class:on={value === c.value}>
              <input type="radio" name="{uid}-choice" id={value === c.value ? `${uid}-value` : undefined} value={c.value} checked={value === c.value} disabled={busy} onchange={() => (value = c.value)} />
              <span class="choice-text">{c.label}{#if 'default' in current && current.default === c.value}<span class="choice-note">Default</span>{/if}</span>
            </label>
          {/each}
          {#if fieldError}<p class="field-error" id="{uid}-value-error">{fieldError}</p>{/if}
        </fieldset>
      {:else if action === 'change'}
        <div class="field">
          <label for="{uid}-value">{isKeyFile ? 'Key file' : isSecret ? 'New value' : LABEL[target.name]}</label>
          {#if isKeyFile}
            <textarea id="{uid}-value" bind:this={first} class="area" class:masked={!shown} bind:value maxlength={maxLen || CAPS.secretValue} rows="6"
              autocomplete="off" spellcheck="false" autocapitalize="off" disabled={busy} aria-invalid={fieldError ? 'true' : undefined}
              aria-describedby={describedBy(`${uid}-help`, `${uid}-clip`, fieldError && `${uid}-value-error`)}></textarea>
          {:else if isSecret}
            <div class="pw">
              <input id="{uid}-value" bind:this={first} type={shown ? 'text' : 'password'} bind:value maxlength={maxLen || CAPS.secretValue} autocomplete="off"
                spellcheck="false" autocapitalize="off" disabled={busy} aria-invalid={fieldError ? 'true' : undefined}
                aria-describedby={describedBy(`${uid}-help`, `${uid}-clip`, fieldError && `${uid}-value-error`)} />
              <button type="button" class="eye" aria-label="Show the value" aria-pressed={shown} aria-controls="{uid}-value"
                onmousedown={(e) => e.preventDefault()} onclick={() => (shown = !shown)}><Icon name={shown ? 'eye-off' : 'eye'} /></button>
            </div>
          {:else}
            <input id="{uid}-value" bind:this={first} type="text" bind:value maxlength={CAPS.plainValue} autocomplete="off" spellcheck="false" autocapitalize="off"
              disabled={busy} aria-invalid={fieldError ? 'true' : undefined} aria-describedby={describedBy(`${uid}-help`, fieldError && `${uid}-value-error`)} />
          {/if}
          <p class="hint" id="{uid}-help">{HELP[target.name]}</p>
          {#if isSecret}<p class="hint" id="{uid}-clip" data-testid="clipboard-note">{CONN_TEXT.clipboard}</p>{/if}
          {#if fieldError}<p class="field-error" id="{uid}-value-error">{fieldError}</p>{/if}
        </div>
        {#if isKeyFile}
          <div class="file">
            <input bind:this={fileEl} class="visually-hidden" id="{uid}-file" type="file" accept=".json,application/json" tabindex="-1" aria-label="Key file from your computer" onchange={picked} />
            <Button variant="secondary" size="sm" icon="upload" disabled={busy} onclick={() => fileEl?.click()}>Choose the key file</Button>
            <label class="check show"><input type="checkbox" bind:checked={shown} />Show the file</label>
          </div>
        {/if}
      {:else}
        <dl class="facts">
          <div><dt>Now</dt><dd>{#if hasDefault}{valueText(target.name as PlainName, plainNow)}{:else}{sourceText(current) || 'Not set'}{/if}{#if isSecret && 'hint' in current && current.hint}. {hintText(current.hint)}{/if}</dd></div>
          {#if changedText(current)}<div><dt>Last change</dt><dd>{changedText(current)}</dd></div>{/if}
        </dl>
      {/if}
      {#if formError}<p class="form-error" id="{uid}-form-error" role="alert">{formError}</p>{/if}
    </form>
  {/if}

  {#snippet actions()}
    {#if busy}
      <Loader label={busyText} size="sm" inline />
    {:else if phase === 'otp'}
      <Button variant="secondary" onclick={() => dlg?.close(true)}>Cancel</Button>
      <Button variant="primary" type="submit" form="{uid}-form">Continue</Button>
    {:else if phase === 'failed'}
      <Button variant="secondary" onclick={() => dlg?.close(true)}>Cancel</Button>
      {#if failed?.canSaveAnyway}<Button variant="danger" onclick={() => run(true)}>Save anyway</Button>{/if}
      <Button variant="primary" onclick={backToValue}>Change the value</Button>
    {:else}
      <Button variant="secondary" onclick={() => dlg?.close(true)}>Cancel</Button>
      <Button id="{uid}-go" variant={action === 'remove' && !hasDefault ? 'danger' : 'primary'} type="submit" form="{uid}-form">{goLabel}</Button>
    {/if}
  {/snippet}
</Dialog>

<style>
  :global(dialog.ui-dialog.cd) { width: min(34rem, calc(100vw - 2rem)); }
  .step { margin: 0 0 0.5rem; font-size: 0.8125rem; color: var(--t-text-muted); }
  .lead { margin: 0 0 1rem; color: var(--t-text); }
  .note { margin: 0 0 1rem; padding: 0.5rem 0.75rem; border-radius: var(--radius-sm); color: var(--t-text); background: var(--t-warn-bg); border: 1px solid var(--t-warn); font-size: 0.9rem; }
  .muted { margin: 1rem 0 0; color: var(--t-text-muted); font-size: 0.9rem; }
  .otp-input { max-width: 12rem; font-variant-numeric: tabular-nums; letter-spacing: 0.1em; }
  .pw { position: relative; }
  .pw input { padding-right: 2.75rem; }
  .eye {
    position: absolute; top: 50%; right: 0.25rem; transform: translateY(-50%);
    display: grid; place-items: center; width: 2.25rem; height: 2.25rem; color: var(--text-2); background: none; border: 0; border-radius: 6px; cursor: pointer;
  }
  .eye:hover { color: var(--text); background: var(--bg-alt); }
  .eye[aria-pressed='true'] { color: var(--link); }
  .area { font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; font-size: 0.8125rem; min-height: 9rem; }
  .area.masked { -webkit-text-security: disc; }
  .file { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 1rem; margin: -0.25rem 0 0.5rem; }
  .file :global(.ui-btn) { min-height: 2.75rem; }
  .show { font-weight: 500; font-size: 0.875rem; }
  .choices { display: grid; gap: 0.5rem; margin: 0 0 0.5rem; padding: 0; border: 0; min-width: 0; }
  .choice { display: flex; gap: 0.75rem; align-items: center; min-height: 2.75rem; padding: 0.5rem 0.75rem; border: 1px solid var(--t-border); border-radius: var(--radius-sm); cursor: pointer; }
  .choice:hover { background: var(--t-hover); }
  .choice.on { border-color: var(--t-accent-fill); background: var(--t-accent-soft); }
  .choice:has(input:focus-visible) { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .choice input { margin: 0; width: 1.05rem; height: 1.05rem; flex: none; accent-color: var(--t-accent-fill); }
  .choice-text { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.125rem 0.75rem; min-width: 0; font-weight: 500; overflow-wrap: anywhere; }
  .choice-note { font-size: 0.8125rem; font-weight: 400; color: var(--t-text-muted); }
  .facts { display: grid; gap: 0.5rem; margin: 0; }
  .facts div { display: grid; grid-template-columns: 7rem minmax(0, 1fr); gap: 0.5rem; }
  .facts dt { font-weight: 500; color: var(--t-text-muted); font-size: 0.875rem; }
  .facts dd { margin: 0; overflow-wrap: anywhere; }
  .bad { display: flex; gap: 0.75rem; align-items: flex-start; padding: 0.75rem 1rem; border-radius: var(--radius-sm); color: var(--t-text); background: var(--t-danger-bg); border: 1px solid var(--t-danger); }
  .bad:focus { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .bad :global(.icon) { color: var(--t-danger); margin-top: 0.125rem; flex: none; }
  .bad p { margin: 0; overflow-wrap: anywhere; }
  .bad-title { font-weight: 500; }
  :global(.ui-dialog.cd) :global(.ui-btn) { min-height: 2.75rem; }
</style>
