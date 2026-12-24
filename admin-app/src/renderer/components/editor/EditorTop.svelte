<script lang="ts">
  // The editor's top bar (old panel, spec 5.9): back to all posts, "New post" / "Edit post" with words and reading
  // time under it, then Hide panel, Preview, Save draft and the one primary action: Publish, Update or Re-publish for
  // owner and admin; for a publisher "Send for review", switched off with its reason: who publishes (review is Phase 2).
  import { shortcutHint } from '../../lib/shortcuts';
  import Button from '../../ui/Button.svelte';
  import Icon from '../../ui/Icon.svelte';

  let {
    heading,
    words,
    minutes,
    showActions,
    panelOpen,
    onTogglePanel,
    previewOpen,
    onPreview,
    saveDisabled,
    saveTitle,
    onSave,
    canPublish,
    publishLabel,
    publishDisabled,
    publishTitle,
    onPublish,
    reviewLabel,
    reviewNote,
    onBack,
    previewButton = $bindable(),
    assistant = false,
    assistantOpen = false,
    onAssistant,
    assistantButton = $bindable(),
  }: {
    heading: string;
    words: number;
    minutes: number;
    /** False once the post is published (the build status shows instead). */
    showActions: boolean;
    panelOpen: boolean;
    onTogglePanel: () => void;
    previewOpen: boolean;
    onPreview: () => void;
    saveDisabled: boolean;
    saveTitle?: string;
    onSave: () => void;
    canPublish: boolean;
    publishLabel: string;
    publishDisabled: boolean;
    publishTitle?: string;
    onPublish: () => void;
    reviewLabel: string;
    reviewNote: string;
    onBack: () => void;
    previewButton?: HTMLButtonElement;
    /** The AI tools are open to this person here: the Assistant entry shows (the server decides, GET ai). */
    assistant?: boolean;
    assistantOpen?: boolean;
    onAssistant?: () => void;
    assistantButton?: HTMLButtonElement;
  } = $props();
</script>

<div class="top">
  <button type="button" class="back" aria-label="All posts" title="All posts" onclick={onBack}><Icon name="arrow-left" size={18} /></button>
  <div class="head">
    <h1 tabindex="-1">{heading}</h1>
    <p class="sub" title="Counted the way the site's build counts words, read at 200 words a minute">
      <span><Icon name="file-text" size={16} />{words.toLocaleString('en')} {words === 1 ? 'word' : 'words'}</span>
      <span><Icon name="clock" size={16} />{minutes} min read</span>
    </p>
  </div>
  {#if showActions}
    <div class="actions">
      {#if assistant}
        <Button size="sm" icon="sparkles" bind:el={assistantButton} onclick={() => onAssistant?.()} aria-expanded={assistantOpen} aria-controls="assistant" data-testid="assistant-open"
          title="Writing help and pictures">Assistant</Button>
      {/if}
      <Button size="sm" icon={panelOpen ? 'panel-right-close' : 'panel-right-open'} onclick={onTogglePanel}
        aria-expanded={panelOpen} aria-controls="side-panel" title="{panelOpen ? 'Hide' : 'Show'} the settings panel ({shortcutHint('panel')})">
        {panelOpen ? 'Hide panel' : 'Show panel'}
      </Button>
      <Button size="sm" icon="eye" bind:el={previewButton} onclick={onPreview} aria-pressed={previewOpen} title="Show how the article will look on the site ({shortcutHint('preview')})">Preview</Button>
      <Button size="sm" icon="save" onclick={onSave} disabled={saveDisabled} title={saveTitle ?? `Save the draft now (${shortcutHint('save')})`}>Save draft</Button>
      {#if canPublish}
        <Button size="sm" variant="primary" icon="send" onclick={onPublish} disabled={publishDisabled} title={publishTitle ?? `${publishLabel} (${shortcutHint('publish')})`}>{publishLabel}</Button>
      {:else}
        <span class="review">
          <Button size="sm" variant="primary" icon="send" disabled aria-describedby="review-note">{reviewLabel}</Button>
          <span class="note" id="review-note">{reviewNote}</span>
        </span>
      {/if}
    </div>
  {/if}
</div>

<style>
  .top { display: flex; align-items: center; gap: 0.75rem 1rem; flex-wrap: wrap; margin-bottom: 1.25rem; }
  .back {
    flex: none; display: grid; place-items: center; width: 2.5rem; height: 2.5rem; color: var(--t-text); background: transparent;
    border: 1px solid transparent; border-radius: var(--radius-sm); cursor: pointer;
  }
  .back:hover { background: var(--t-accent-soft); }
  .back:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .head { flex: 1 1 12rem; min-width: 0; }
  .head h1 { margin: 0; }
  .sub { display: flex; gap: 1rem; margin: 0.125rem 0 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .sub span { display: inline-flex; align-items: center; gap: 0.25rem; font-variant-numeric: tabular-nums; }
  .actions { display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 0.5rem; }
  .review { display: inline-flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; }
  .note { max-width: 17rem; font-size: 0.8125rem; font-weight: 500; line-height: 1.35; color: var(--t-text-muted); }
</style>
