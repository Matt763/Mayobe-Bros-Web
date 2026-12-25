<script lang="ts">
  // One exam NECTA has published and the website does not have: how big the work is, and the two choices. An exam the website has no
  // label for gets one first, in a form that is part of the card: open where it is the one thing to do, one press away on the others.
  // An exam whose pages the app cannot read says so and can only be put aside.
  import { tick } from 'svelte';
  import { foundLine, foundTitle, NECTA_TEXT as T, type Found } from '../../lib/nectaResults';
  import Button from '../../ui/Button.svelte';
  import Card from '../../ui/Card.svelte';
  import LabelForm from './LabelForm.svelte';

  let { found, main, blockedBy, refused, busy, onCreate, onAdd, onIgnore }: {
    found: Found;
    /** The one thing to do on the page: Create the post is the primary button. */
    main: boolean;
    /** The exam being worked on: another cannot start beside it. */
    blockedBy: string | null;
    /** Why the server did not add this exam's label; '' = nothing to say. */
    refused: string;
    busy: boolean;
    onCreate: () => void;
    onAdd: (texts: { name: string; about: string }) => void;
    onIgnore: () => void;
  } = $props();
  const uid = $props.id();
  let opened = $state(false);
  $effect(() => { if (main) opened = true; }); // and it stays open: another exam that turns up must not take the form away
  const open = $derived(main || opened);
  const can = $derived(found.supported || !!found.label);
  const word = $derived(found.label ? T.openLabel : T.create);

  async function start() {
    if (blockedBy) return;
    if (!found.label) return onCreate();
    opened = true;
    await tick();
    document.getElementById(`${uid}-name`)?.focus();
  }
</script>

<Card data-testid="necta-found" aria-labelledby="{uid}-h">
  <h2 class="necta-title" id="{uid}-h" tabindex="-1">{foundTitle(found)}</h2>
  <p class="line">{foundLine(found)}</p>
  {#if found.label}<p class="line">{T.noLabel(found)}</p>{/if}
  {#if found.label && open}
    <LabelForm label={found.label} {uid} name={found.name} why={blockedBy ? T.busyRun(blockedBy) : T.labelLater} blocked={!!blockedBy} {refused} {busy} {onAdd} {onIgnore} />
  {:else}
    {#if can && blockedBy}<p class="line" id="{uid}-why">{T.busyRun(blockedBy)}</p>{/if}
    <div class="actions">
      {#if can}
        <Button class={blockedBy ? 'off' : ''} variant={main ? 'primary' : 'secondary'} aria-disabled={busy || !!blockedBy} aria-describedby={blockedBy ? `${uid}-why` : undefined}
          aria-label={main ? undefined : `${word}: ${found.name}`} onclick={() => void start()}>{word}</Button>
      {/if}
      <Button variant={can ? 'ghost' : 'secondary'} aria-disabled={busy} aria-label="{T.ignore} {found.name}" onclick={onIgnore}>{T.ignore}</Button>
    </div>
  {/if}
</Card>

<style>
  .line { margin: 0; color: var(--t-text-muted); }
  .actions { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: 1.25rem; }
</style>
