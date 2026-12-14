<script lang="ts">
  // The two fields of a NEW password (the password and its copy) with the live checklist between them. Used wherever a
  // password is created: create-your-new-password, accept an invitation, Account > Change password. The parent owns the
  // values and gates its button with `canCreate(password, again)`; this shows only what is missing.
  import PasswordField from '../components/PasswordField.svelte';
  import PasswordChecklist from './PasswordChecklist.svelte';
  import { MESSAGES } from '../lib/forms';

  let {
    idPrefix,
    password = $bindable(''),
    again = $bindable(''),
    passwordLabel = 'New password',
    againLabel = 'New password again',
    errors = {},
  }: {
    idPrefix: string;
    password?: string;
    again?: string;
    passwordLabel?: string;
    againLabel?: string;
    errors?: { password?: string; again?: string };
  } = $props();

  // This screen visit only, no storage. "Used" = at least one input event (typing, paste, autofill; focus alone is not use).
  let used = $state(false);
  let usedAgain = $state(false);
  let blurred = $state(false);
  let blurredAgain = $state(false);
  let touched = $state(false);
  const mismatch = $derived(again.length > 0 && again !== password && (touched || again.length >= password.length));
</script>

<PasswordField id="{idPrefix}-new" label={passwordLabel} autocomplete="new-password" bind:value={password} error={errors.password}
  describe="{idPrefix}-rules-requirement {idPrefix}-rules-summary" oninput={() => { used = true; blurred = false; }} onleave={() => (blurred = used)} />
<PasswordChecklist id="{idPrefix}-rules" {password} confirm={again} {used} confirmUsed={usedAgain} {blurred} confirmBlurred={blurredAgain} />
<div onfocusout={() => (touched = true)} role="presentation">
  <PasswordField id="{idPrefix}-again" label={againLabel} autocomplete="new-password" bind:value={again}
    oninput={() => { usedAgain = true; blurredAgain = false; }} onleave={() => (blurredAgain = usedAgain)}
    error={errors.again || (mismatch ? MESSAGES.mismatch : '')} reserve />
</div>
