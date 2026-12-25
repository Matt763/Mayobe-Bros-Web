<script lang="ts">
  // An exam the website has no label for: the label's two texts, and one press that adds the label and starts the work on the post. The
  // server's proposal is read once, when the form appears: what was typed stays through every refresh of the screen and every refusal.
  import { tick, untrack } from 'svelte';
  import { LABEL_RULES } from '../../../shared/nectaLabel';
  import { labelProblems, NECTA_TEXT as T, tidyLabel, type Found, type NewLabel } from '../../lib/nectaResults';
  import Button from '../../ui/Button.svelte';
  import CountNote from '../../ui/CountNote.svelte';

  let { label, uid, name: exam, why, blocked, refused, busy, onAdd, onIgnore }: {
    label: NewLabel;
    uid: string;
    name: Found['name'];
    /** The line above the buttons: why the label cannot be added now, or that nothing is public yet. */
    why: string;
    blocked: boolean;
    /** What the server answered to the last press. */
    refused: string;
    busy: boolean;
    onAdd: (texts: { name: string; about: string }) => void;
    onIgnore: () => void;
  } = $props();
  let name = $state(untrack(() => label.name));
  let about = $state(untrack(() => label.about));
  let wrong = $state({ name: '', about: '' }); // told at a press, gone with the next letter
  let nameBox: HTMLInputElement | undefined = $state();
  let aboutBox: HTMLTextAreaElement | undefined = $state();
  const { max, min } = LABEL_RULES.about;
  const n = $derived(tidyLabel(about).length);
  const by = (...ids: (string | false)[]) => ids.filter(Boolean).map((x) => `${uid}-${x}`).join(' ') || undefined;

  async function add(e: SubmitEvent) {
    e.preventDefault();
    if (blocked || busy) return;
    wrong = labelProblems(name, about);
    if (!wrong.name && !wrong.about) return onAdd({ name: tidyLabel(name), about: tidyLabel(about) });
    await tick(); // the field is read out with its message
    (wrong.name ? nameBox : aboutBox)?.focus();
  }
</script>

<form novalidate onsubmit={add} data-testid="necta-label-form">
  <div class="field">
    <p class="label">{T.labelTitle}</p>
    <p class="fixed">{label.title}</p>
  </div>
  <div class="field">
    <label for="{uid}-name">{T.labelName}</label>
    <input type="text" id="{uid}-name" bind:this={nameBox} value={name} oninput={(e) => { name = e.currentTarget.value; wrong.name = ''; }} autocomplete="off" aria-required="true"
      aria-invalid={wrong.name ? 'true' : undefined} aria-describedby={by(!label.name && 'name-hint', !!wrong.name && 'name-e')} />
    {#if !label.name}<p class="hint" id="{uid}-name-hint">{T.labelNameHint}</p>{/if}
    {#if wrong.name}<p class="field-error" id="{uid}-name-e" role="alert">{wrong.name}</p>{/if}
  </div>
  <div class="field">
    <div class="label-row">
      <label class="label" for="{uid}-about">{T.labelAbout}</label>
      <span class="count" class:over={n > max}>{n} / {max}</span>
    </div>
    <textarea id="{uid}-about" rows="3" bind:this={aboutBox} value={about} oninput={(e) => { about = e.currentTarget.value; wrong.about = ''; }} aria-required="true"
      aria-invalid={wrong.about ? 'true' : undefined} aria-describedby={by(!!wrong.about && 'about-e')}></textarea>
    {#if wrong.about}<p class="field-error" id="{uid}-about-e" role="alert">{wrong.about}</p>{/if}
    <CountNote label={T.labelAbout} {n} range={{ min, max }} />
  </div>
  {#if refused}<p class="form-error" role="alert" data-testid="necta-refused">{refused}</p>{/if}
  <p class="why" id="{uid}-why">{why}</p>
  <div class="buttons">
    <Button type="submit" class={blocked ? 'off' : ''} variant="primary" aria-disabled={busy || blocked} aria-describedby="{uid}-why">{T.addLabel}</Button>
    <Button variant="ghost" aria-disabled={busy} aria-label="{T.ignore} {exam}" onclick={onIgnore}>{T.ignore}</Button>
  </div>
</form>

<style>
  form { margin-top: 1.25rem; padding-top: 1.25rem; border-top: 1px solid var(--t-hairline); }
  .field, .form-error { max-width: 42rem; }
  .label, .fixed, .why { margin: 0; }
  .fixed { font-weight: 500; }
  .count { white-space: nowrap; }
  textarea { min-height: 5.5rem; max-height: 16rem; field-sizing: content; } /* in a narrow window the whole text stays in sight */
  .form-error { margin: 0 0 1rem; }
  .why { color: var(--t-text-muted); }
  .buttons { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: 1rem; }
</style>
