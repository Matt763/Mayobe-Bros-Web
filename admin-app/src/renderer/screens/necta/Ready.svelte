<script lang="ts">
  // Ready to preview: what the owner needs to decide. The buttons come first (the preview, then Publish), below them the figures
  // beside last year's, the post as readers will meet it (cover, Google, WhatsApp), the label that comes with it when the website has none
  // for this exam, and every check in one plain list.
  import { checksLine, figures, googleText, NECTA_TEXT as T, trail, when, type Result, type Run } from '../../lib/nectaResults';
  import Button from '../../ui/Button.svelte';
  import Card from '../../ui/Card.svelte';
  import Icon from '../../ui/Icon.svelte';

  let { run, result, now, busy, publishing, pictures, onPreview, onSchool, onPublish, onCover, onDiscard }: {
    run: Run;
    result: Result;
    now: number;
    busy: boolean;
    /** False: the server does not publish yet. */
    publishing: boolean;
    /** null: on its way; false: could not be shown. */
    pictures: Record<'cover' | 'share' | 'label', string | null | false>;
    onPreview: () => void;
    onSchool: () => void;
    onPublish: () => void;
    onCover: () => void;
    onDiscard: () => void;
  } = $props();
  const uid = $props.id();
  const may = $derived(publishing && result.opened);
  const why = $derived(!publishing ? T.publishOff : result.opened ? '' : T.notOpened);
  // what is worth reading comes first
  const checks = $derived([...result.checks].sort((a, b) => Number(a.ok) - Number(b.ok) || Number(b.warn) - Number(a.warn)));
  const rows = $derived(figures(result));
</script>

{#snippet picture(src: string | null | false, alt: string)}
  <div class="pic">
    {#if src}<img {src} {alt} />{:else if src === false}<p>The picture could not be shown.</p>{/if}
  </div>
{/snippet}

<Card data-testid="necta-ready" aria-labelledby="{uid}-h">
  <h2 class="necta-title" id="{uid}-h" tabindex="-1">{run.name} is ready to look at</h2>
  <p class="quiet">Nothing is public yet. The preview is private and works {result.opened && result.preview && result.preview.until > now ? `until ${when(result.preview.until, now).replace(/^on /, '')}` : 'for 24 hours'}.</p>
  <div class="actions">
    <Button variant={may ? 'secondary' : 'primary'} icon="external-link" aria-disabled={busy} onclick={onPreview}>{T.openPreview}</Button>
    {#if result.opened}<Button aria-disabled={busy} onclick={onSchool}>{T.openSchool}</Button>{/if}
    <Button class={may ? '' : 'off'} variant={may ? 'primary' : 'secondary'} aria-disabled={busy || !may} aria-describedby={why ? `${uid}-why` : undefined} onclick={() => may && onPublish()}>{T.publish}</Button>
    <span class="gap"></span>
    <Button variant="ghost" aria-disabled={busy} onclick={onCover}>{T.cover}</Button>
    <Button variant="ghost" aria-disabled={busy} onclick={onDiscard}>{T.discard}</Button>
  </div>
  {#if why}<p class="quiet small" id="{uid}-why" data-testid="necta-why">{why}</p>{/if}
</Card>

<Card aria-labelledby="{uid}-f">
  <h2 class="necta-part" id="{uid}-f">The results</h2>
  <table class="figures">
    <thead><tr><th scope="col"><span class="visually-hidden">Figure</span></th><th scope="col">{run.exam.slice(-4)}</th>{#if result.last}<th scope="col">{result.last.year}</th><th scope="col">Change</th>{/if}</tr></thead>
    <tbody>
      {#each rows as r (r.label)}
        <tr><th scope="row">{r.label}</th><td class="figure">{r.now}</td>{#if result.last}<td>{r.last}</td><td>{r.change}</td>{/if}</tr>
      {/each}
    </tbody>
  </table>
  {#if !result.last}<p class="quiet small">There is no earlier year to compare with.</p>{/if}
</Card>

<Card aria-labelledby="{uid}-p">
  <h2 class="necta-part" id="{uid}-p">The post</h2>
  <div class="views">
    <figure>
      <figcaption>Cover</figcaption>
      {@render picture(pictures.cover, `Cover of ${result.title}`)}
    </figure>
    <figure>
      <figcaption>In Google</figcaption>
      <div class="google">
        <p class="trail">{trail(result.address)}</p>
        <p class="gtitle">{result.title}</p>
        <p class="gtext">{googleText(result.description)}</p>
      </div>
    </figure>
    <figure class="whatsapp">
      <figcaption>In WhatsApp</figcaption>
      <div class="chat">
        {@render picture(pictures.share, `Link picture of ${result.title}`)}
        <p class="wtitle">{result.title}</p>
        <p class="wtext">{result.description}</p>
        <p class="whost">mayobebros.com</p>
      </div>
    </figure>
  </div>
</Card>

{#if result.label}
  <Card aria-labelledby="{uid}-l" data-testid="necta-label">
    <h2 class="necta-part" id="{uid}-l">The new label</h2>
    <p class="quiet">{T.labelToo}</p>
    <div class="new">
      {@render picture(pictures.label, `Picture of the label ${result.label.title}`)}
      <div>
        <p class="ltitle">{result.label.title}</p>
        <p class="ltext">{result.label.about}</p>
        <p class="trail">{trail(result.label.address)}</p>
      </div>
    </div>
  </Card>
{/if}

<Card aria-labelledby="{uid}-c" data-testid="necta-checks">
  <h2 class="necta-part" id="{uid}-c">{checksLine(result.checks)}</h2>
  <ul class="checks">
    {#each checks as c, i (i)}
      <li class={!c.ok ? 'bad' : c.warn ? 'warn' : 'ok'}>
        <Icon name={!c.ok ? 'circle-x' : c.warn ? 'circle-alert' : 'circle-check'} size={18} label={!c.ok ? 'Did not pass' : c.warn ? 'Worth reading' : 'Passed'} />
        <div><p class="cname">{c.name}</p><p class="ctext">{c.text}</p></div>
      </li>
    {/each}
  </ul>
</Card>

<style>
  p { margin: 0; }
  .quiet { color: var(--t-text-muted); }
  .small { margin-top: 0.75rem; font-size: 0.875rem; }
  .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; margin-top: 1.25rem; }
  .gap { flex: 1; }

  .figures { width: 100%; max-width: 40rem; border-collapse: collapse; font-variant-numeric: tabular-nums; }
  .figures th, .figures td { padding: 0.625rem 0.75rem; text-align: right; border-bottom: 1px solid var(--t-hairline); }
  .figures th:first-child { padding-left: 0; text-align: left; }
  .figures thead th { padding-top: 0; font-size: var(--fs-small); font-weight: 500; color: var(--t-text-muted); }
  .figures tbody th { font-weight: 500; }
  .figures tbody tr:last-child > * { border-bottom: 0; }
  .figures td { color: var(--t-text-muted); }
  .figures td.figure { font-size: 1.375rem; color: var(--t-text); }

  .views { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1.5rem; align-items: start; }
  .views { grid-template-rows: auto 1fr; }
  .whatsapp { grid-column: 2; grid-row: 1 / span 2; }
  figure { margin: 0; min-width: 0; }
  figcaption { margin-bottom: 0.5rem; font-size: var(--fs-small); font-weight: 500; color: var(--t-text-muted); }
  .pic { display: grid; place-items: center; aspect-ratio: 16 / 9; border-radius: var(--radius-sm); overflow: hidden; background: var(--t-surface-strong); font-size: 0.875rem; color: var(--t-text-muted); }
  .pic img { display: block; width: 100%; height: 100%; object-fit: contain; }
  @media (prefers-reduced-motion: no-preference) { .pic img { animation: pic-in var(--dur-small) var(--ease-move) backwards; } }
  @keyframes pic-in { from { opacity: 0; } }
  .google, .chat { padding: 1rem; border: 1px solid var(--t-hairline); border-radius: var(--radius-sm); background: var(--t-surface-strong); }
  .trail { font-size: var(--fs-small); color: var(--t-text-muted); overflow-wrap: anywhere; }
  .gtitle { margin: 0.25rem 0; font-size: 1.1875rem; line-height: var(--lh-snug); color: var(--t-info); }
  .gtext { font-size: 0.875rem; color: var(--t-text-muted); }
  .chat { max-width: 24rem; padding: 0.375rem 0.375rem 0.75rem; }
  .chat p { padding: 0 0.5rem; }
  .wtitle { margin-top: 0.625rem; font-size: 0.9375rem; font-weight: 600; line-height: var(--lh-snug); }
  .wtext { margin-top: 0.125rem; font-size: var(--fs-small); color: var(--t-text-muted); display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .whost { margin-top: 0.25rem; font-size: var(--fs-caption); color: var(--t-text-muted); }

  .new { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(16rem, 100%), 1fr)); gap: 1rem 1.5rem; align-items: center; margin-top: 1rem; }
  .ltitle { font-size: 1.1875rem; font-weight: 600; line-height: var(--lh-snug); }
  .ltext { margin: 0.375rem 0 0.625rem; color: var(--t-text-muted); }

  .checks { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.875rem 2rem; margin: 0; padding: 0; list-style: none; }
  .checks li { display: flex; gap: 0.625rem; min-width: 0; }
  .checks li > :global(.icon) { margin-top: 0.125rem; }
  .ok > :global(.icon) { color: var(--t-ok); }
  .warn > :global(.icon) { color: var(--t-warn); }
  .bad > :global(.icon) { color: var(--t-danger); }
  .cname { font-weight: 500; }
  .ctext { font-size: 0.875rem; color: var(--t-text-muted); overflow-wrap: anywhere; }
  @media (max-width: 44rem) {
    .views, .checks { grid-template-columns: minmax(0, 1fr); }
    .whatsapp { grid-column: 1; grid-row: auto; }
  }
</style>
