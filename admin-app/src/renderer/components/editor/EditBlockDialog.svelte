<script lang="ts">
  // Edit one ::video, ::youtube or ::pdf line as fields. Saving writes only that line (lib/siteblocks.ts buildLine);
  // an option the dialog has no field for stays as it was. A value the site could not read is refused on its field.
  import Dialog from '../../ui/Dialog.svelte';
  import Button from '../../ui/Button.svelte';
  import { parseLine, buildLine, lineProblem, optOf, withOpt, type LineFields } from '../../lib/siteblocks';

  let { text, onSave, onCancel }: { text: string; onSave: (line: string) => void; onCancel: () => void } = $props();

  // svelte-ignore state_referenced_locally
  const first = parseLine(text);
  // svelte-ignore state_referenced_locally
  let caption = $state(first?.caption ?? '');
  // svelte-ignore state_referenced_locally
  let src = $state(first?.src ?? '');
  // svelte-ignore state_referenced_locally
  let poster = $state(first ? optOf(first, 'poster') : '');
  // svelte-ignore state_referenced_locally
  let captions = $state(first ? optOf(first, 'captions') : '');
  // svelte-ignore state_referenced_locally
  let pdfTitle = $state(first ? optOf(first, 'title') : '');
  let tried = $state(false);

  const kind = first?.kind ?? 'video';
  const built = $derived.by(() => {
    if (!first) return { line: null as string | null, problem: 'This line cannot be read.' };
    let f: LineFields = { ...first, caption, src };
    f = withOpt(f, 'poster', poster.trim());
    if (kind === 'video') f = withOpt(f, 'captions', captions.trim());
    if (kind === 'pdf') f = withOpt(f, 'title', pdfTitle.trim());
    return { line: buildLine(f), problem: lineProblem(f) };
  });

  function save() {
    tried = true;
    if (built.line) onSave(built.line);
  }
  const name = kind === 'pdf' ? 'PDF' : kind === 'youtube' ? 'YouTube video' : 'Video';
</script>

<Dialog title="Edit {name.toLowerCase()}" {onCancel}>
  <p class="note">Only this line changes. The preview shows the result.</p>
  <div class="field">
    <label for="eb-caption">Caption</label>
    <input id="eb-caption" type="text" bind:value={caption} autocomplete="off" />
  </div>
  <div class="field">
    <label for="eb-src">{kind === 'youtube' ? 'YouTube address' : 'File'}</label>
    <input id="eb-src" type="text" bind:value={src} spellcheck="false" autocomplete="off" aria-invalid={tried && built.problem ? 'true' : undefined} aria-describedby={tried && built.problem ? 'eb-err' : undefined} />
  </div>
  {#if kind === 'pdf'}
    <div class="field">
      <label for="eb-title">Title</label>
      <input id="eb-title" type="text" bind:value={pdfTitle} autocomplete="off" />
    </div>
  {/if}
  <div class="field">
    <label for="eb-poster">Poster picture</label>
    <input id="eb-poster" type="text" bind:value={poster} spellcheck="false" autocomplete="off" placeholder="assets/posts/name.webp" />
  </div>
  {#if kind === 'video'}
    <div class="field">
      <label for="eb-cc">Captions file</label>
      <input id="eb-cc" type="text" bind:value={captions} spellcheck="false" autocomplete="off" placeholder="assets/video/name.vtt" />
    </div>
  {/if}
  {#if tried && built.problem}<p class="err" id="eb-err" role="alert">{built.problem}</p>{/if}
  {#snippet actions()}
    <Button variant="secondary" onclick={onCancel}>Cancel</Button>
    <Button variant="primary" onclick={save}>Save</Button>
  {/snippet}
</Dialog>

<style>
  .note { margin: 0 0 1rem; font-size: 0.875rem; color: var(--t-text-muted); }
  .field { display: grid; gap: 0.25rem; margin-bottom: 0.75rem; }
  .field label { font-size: 0.8125rem; font-weight: 500; color: var(--t-text-muted); }
  .field input { min-height: 2.5rem; padding: 0.5rem 0.75rem; font: inherit; color: var(--t-text); background: var(--t-page); border: 1px solid var(--t-border); border-radius: var(--radius-sm); }
  .field input:focus { outline: 2px solid var(--t-focus); outline-offset: 0; }
  .err { margin: 0; font-size: 0.875rem; font-weight: 500; color: var(--t-danger); }
</style>
