<script lang="ts">
  // One exam NECTA has published and the website does not have: how big the work is, and the two choices. An exam the website has
  // no section for says so and can only be put aside.
  import { foundLine, foundTitle, NECTA_TEXT as T, type Found } from '../../lib/nectaResults';
  import Button from '../../ui/Button.svelte';
  import Card from '../../ui/Card.svelte';

  let { found, main, blockedBy, busy, onCreate, onIgnore }: {
    found: Found;
    /** The one thing to do on the page: Create the post is the primary button. */
    main: boolean;
    /** The exam being worked on: another cannot start beside it. */
    blockedBy: string | null;
    busy: boolean;
    onCreate: () => void;
    onIgnore: () => void;
  } = $props();
  const uid = $props.id();
</script>

<Card data-testid="necta-found" aria-labelledby="{uid}-h">
  <h2 class="necta-title" id="{uid}-h" tabindex="-1">{foundTitle(found)}</h2>
  <p class="line">{foundLine(found)}</p>
  {#if found.supported && blockedBy}<p class="line" id="{uid}-why">{T.busyRun(blockedBy)}</p>{/if}
  <div class="actions">
    {#if found.supported}
      <Button class={blockedBy ? 'off' : ''} variant={main ? 'primary' : 'secondary'} aria-disabled={busy || !!blockedBy} aria-describedby={blockedBy ? `${uid}-why` : undefined}
        aria-label={main ? undefined : `${T.create}: ${found.name}`} onclick={() => !blockedBy && onCreate()}>{T.create}</Button>
    {/if}
    <Button variant={found.supported ? 'ghost' : 'secondary'} aria-disabled={busy} aria-label="{T.ignore} {found.name}" onclick={onIgnore}>{T.ignore}</Button>
  </div>
</Card>

<style>
  .line { margin: 0; color: var(--t-text-muted); }
  .actions { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: 1.25rem; }
</style>
