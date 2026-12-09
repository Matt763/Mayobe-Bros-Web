<script lang="ts">
  // The share pack (spec 5.10) of a published post: the WhatsApp and Facebook text ready to copy (lib/share.ts) and the
  // link-preview picture the build drew, loaded from the live site (the renderer's CSP already allows mayobebros.com
  // pictures). Copy only: nothing is posted or sent. The text goes to the clipboard through the bridge's copyText
  // (main's clipboard; the sandboxed renderer has none of its own), then a toast says "Copied.". Used in the editor's
  // right panel and in the Posts row's Share pack dialog.
  import { cms } from '../../lib/cms';
  import { shareText, shareImage, type SharePost, type ShareWhere } from '../../lib/share';
  import { toast } from '../../ui/toast';
  import Button from '../../ui/Button.svelte';
  import Icon from '../../ui/Icon.svelte';

  let { post, idPrefix = 'sp', note = '' }: {
    post: SharePost;
    idPrefix?: string;
    /** One plain line under the lead: where the title and excerpt come from. */
    note?: string;
  } = $props();

  const PLACES: { id: ShareWhere; name: string }[] = [
    { id: 'whatsapp', name: 'WhatsApp' },
    { id: 'facebook', name: 'Facebook' },
  ];
  const texts = $derived(Object.fromEntries(PLACES.map((p) => [p.id, shareText(post, p.id)])) as Record<ShareWhere, string>);
  const picture = $derived(shareImage(post.slug));
  let pictureFailed = $state(false);
  let lastPicture = '';
  $effect(() => {
    if (picture !== lastPicture) {
      lastPicture = picture;
      pictureFailed = false;
    }
  });

  async function copy(where: ShareWhere) {
    try {
      await cms.copyText(texts[where]);
      toast('Copied.');
    } catch {
      toast('Copy did not work. Select the text and press Ctrl+C.', 'err');
    }
  }
</script>

<div class="share">
  <p class="lead">Text to paste in a post or a chat. Nothing is posted from here.</p>
  {#if note}<p class="lead" data-testid="share-source">{note}</p>{/if}
  {#each PLACES as p (p.id)}
    <div class="place">
      <div class="place-head">
        <h3 id="{idPrefix}-{p.id}">{p.name}</h3>
        <Button size="sm" icon="copy" aria-label="Copy {p.name} text" onclick={() => copy(p.id)}>Copy</Button>
      </div>
      <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
      <p class="text" tabindex="0" role="region" aria-labelledby="{idPrefix}-{p.id}" data-testid="share-{p.id}">{texts[p.id]}</p>
    </div>
  {/each}
  <div class="pic">
    <h3 id="{idPrefix}-pic">Link-preview picture</h3>
    {#if !pictureFailed}
      <img src={picture} alt="Link-preview picture for {post.title}" width="1200" height="630" loading="lazy"
        onerror={() => (pictureFailed = true)} />
    {:else}
      <p class="missing"><Icon name="circle-alert" size={15} />Not on the site yet. The next build draws it.</p>
    {/if}
    <a class="open" href={picture} target="_blank" rel="noopener noreferrer"><Icon name="external-link" size={14} />Open picture</a>
  </div>
</div>

<style>
  .share { display: grid; gap: 0.85rem; min-width: 0; padding-bottom: 0.85rem; }
  .lead { margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .place { display: grid; gap: 0.35rem; min-width: 0; }
  .place-head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }
  h3 { margin: 0; font-size: 0.875rem; font-weight: 700; color: var(--t-text); }
  .text {
    margin: 0; padding: 0.55rem 0.65rem; font-size: 0.8125rem; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere;
    color: var(--t-text); background: var(--t-surface-strong); border: 1px solid var(--t-border); border-radius: 8px;
    user-select: text;
  }
  .text:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .pic { display: grid; gap: 0.4rem; min-width: 0; }
  img { display: block; width: 100%; height: auto; aspect-ratio: 1200 / 630; object-fit: cover; border-radius: 8px; border: 1px solid var(--t-border); }
  .missing { display: flex; align-items: center; gap: 0.4rem; margin: 0; font-size: 0.8125rem; color: var(--t-text); }
  .open { display: inline-flex; align-items: center; gap: 0.35rem; min-height: 1.5rem; justify-self: start; font-size: 0.8125rem; font-weight: 600; color: var(--t-text); text-decoration: underline; text-underline-offset: 3px; }
  .open:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; border-radius: 4px; }
</style>
