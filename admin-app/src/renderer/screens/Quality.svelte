<script lang="ts">
  // The site quality report (spec 5.7): every published post and every open draft this person may see, through the
  // editor's own checks (the site's build checks and the writing guide), as a sortable table. Run report checks them
  // 4 at a time ("12 of 64 posts"), Stop ends it, a post that could not be loaded says so with Retry, a slow GitHub is
  // said in words, and a line opens what it reports on: a draft line its own draft (by its id, so two drafts with no
  // address yet never mix), a published line the post (the published page on the site when it also has an open draft,
  // because the editor always works on the draft). "Cover problems" shows only the posts AdSense readiness counts. The report is lib/qualityRun.ts's (it keeps running on another page and is kept for the
  // session). Results and past-papers pages are left out: they are made from their data.
  import { onMount } from 'svelte';
  import { me, postRows, postsState, posts } from '../lib/stores';
  import { quality, startQuality, stopQuality, retryQuality, hydrateQuality, qualityView } from '../lib/qualityRun';
  import { targetsFor, topKinds, liveTotals, coverIssues, type QualityRow } from '../lib/quality';
  import type { PostWant } from '../lib/postsLoader';
  import { when } from '../lib/team';
  import PageHeader from '../ui/PageHeader.svelte';
  import Button from '../ui/Button.svelte';
  import Chip from '../ui/Chip.svelte';
  import Icon from '../ui/Icon.svelte';
  import Loader from '../ui/Loader.svelte';

  let { onOpenPost }: { onOpenPost: (want: PostWant) => void } = $props();

  type Col = 'title' | 'errors' | 'warnings' | 'words' | 'updated';
  const ALL_COLS: { id: Col | 'kinds' | 'cover'; label: string; num?: boolean }[] = [
    { id: 'title', label: 'Post' },
    { id: 'errors', label: 'Errors', num: true },
    { id: 'warnings', label: 'Warnings', num: true },
    { id: 'kinds', label: 'Top warnings' },
    { id: 'cover', label: 'Cover' },
    { id: 'words', label: 'Words', num: true },
    { id: 'updated', label: 'Last changed' },
  ];
  // "Cover problems" shows the Cover column in place of Top warnings (the table keeps its width)
  const COLS = $derived(ALL_COLS.filter((c) => c.id !== ($qualityView === 'covers' ? 'kinds' : 'cover')));
  let sortBy = $state<Col>('errors');
  let dir = $state<'ascending' | 'descending'>('descending');

  function setSort(c: Col) {
    if (sortBy === c) dir = dir === 'ascending' ? 'descending' : 'ascending';
    else {
      sortBy = c;
      dir = c === 'title' || c === 'updated' ? (c === 'title' ? 'ascending' : 'descending') : 'descending';
    }
  }

  const value = (r: QualityRow, c: Col): string | number => {
    if (c === 'title') return r.title.toLowerCase();
    if (c === 'updated') return r.updated ?? '';
    return r.failed ? -1 : r[c];
  };
  const issues = $derived(coverIssues($quality.rows));
  const keyOf = (r: QualityRow) => r.key ?? `${r.kind}:${r.slug}`;
  const shown = $derived.by(() => {
    const k = dir === 'ascending' ? 1 : -1;
    const rows = $qualityView === 'covers' ? $quality.rows.filter((r) => issues.has(keyOf(r))) : $quality.rows;
    return [...rows].sort((a, b) => {
      // a post that could not be loaded stays on top: it needs a Retry
      if (!!a.failed !== !!b.failed) return a.failed ? -1 : 1;
      const x = value(a, sortBy);
      const y = value(b, sortBy);
      if (x < y) return -k;
      if (x > y) return k;
      return b.errors - a.errors || b.warnings - a.warnings || a.title.localeCompare(b.title);
    });
  });

  const running = $derived($quality.status === 'running');
  const planned = $derived(targetsFor($postRows, $me).length);
  const totals = $derived(liveTotals($quality.rows));
  const drafts = $derived($quality.rows.filter((r) => r.kind === 'draft' && !r.failed));
  const failed = $derived($quality.rows.filter((r) => r.failed).length);
  const n = (k: number, one: string, many: string) => `${k.toLocaleString('en')} ${k === 1 ? one : many}`;

  // the progress line is a polite live region: its words change at most every 1.5 s (and at the end), the bar every row
  let spoken = $state('');
  let lastSpoken = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const progress = $derived(`${$quality.done.toLocaleString('en')} of ${n($quality.total, 'post', 'posts')}`);
  $effect(() => {
    const text = running ? progress : $quality.status === 'stopped' ? `Stopped at ${progress}` : $quality.status === 'done' ? `Done: ${progress}` : '';
    const wait = 1500 - (Date.now() - lastSpoken);
    if (timer) clearTimeout(timer);
    if (!running || wait <= 0) {
      spoken = text;
      lastSpoken = Date.now();
    } else {
      timer = setTimeout(() => {
        spoken = text;
        lastSpoken = Date.now();
      }, wait);
    }
    return () => {
      if (timer) clearTimeout(timer);
    };
  });
  const ratio = $derived($quality.total ? $quality.done / $quality.total : 0);

  // what a line opens: a draft by its id; a published post with an open draft on the site (its published text)
  const bySlug = $derived(new Map($postRows.filter((r) => !r.readOnly && r.status !== 'draft').map((r) => [r.slug, r])));
  const siteUrlOf = (q: QualityRow) => {
    const p = q.kind === 'live' ? bySlug.get(q.slug) : undefined;
    return p?.draftId && p.url?.startsWith('https://mayobebros.com/') ? p.url : null;
  };
  const wantOf = (q: QualityRow): PostWant => (q.kind === 'draft' && q.key?.startsWith('draft:') ? { draftId: q.key.slice(6) } : { slug: q.slug });

  onMount(() => {
    hydrateQuality();
    void posts.load();
  });
</script>

<div class="quality">
  <PageHeader eyebrow="Insight" title="Quality report" subtitle="Every published post and every draft you may open, through the site's build checks and the writing guide.">
    {#snippet actions()}
      {#if running}
        <Button variant="secondary" icon="x" onclick={stopQuality}>Stop</Button>
      {:else}
        <Button variant="primary" icon="refresh-cw" onclick={() => void startQuality()}>{$quality.rows.length ? 'Run again' : 'Run report'}</Button>
      {/if}
    {/snippet}
  </PageHeader>

  <section class="card head" aria-label="Progress">
    <!-- while a run is under way the small logo turns beside the progress words (they stay the one status) -->
    <div class="prog-row">
      {#if running}<Loader label="" size="sm" inline status={false} />{/if}
      <p class="prog" role="status" aria-live="polite" data-testid="quality-progress">{spoken}</p>
    </div>
    {#if running || $quality.status === 'stopped' || $quality.status === 'done'}
      <div class="bar" aria-hidden="true"><span style:transform="scaleX({ratio})"></span></div>
    {/if}
    {#if running && $quality.slow}
      <p class="slow" data-testid="quality-slow"><Icon name="clock" size={15} />Slow: GitHub is answering slowly. Stop keeps what is done.</p>
    {/if}
    {#if $quality.error}
      <p class="form-error" role="alert">{$quality.error}</p>
    {/if}
    {#if $quality.status === 'idle' || ($quality.status === 'error' && !$quality.rows.length)}
      <p class="muted">
        {#if $postsState === 'ready'}No report yet. Run report checks {n(planned, 'post', 'posts')} with the same checks as the editor.{:else}No report yet.{/if}
      </p>
    {:else if !running && $quality.at}
      <ul class="sum" title="Quality report, {when($quality.at)}">
        <li><Icon name="circle-check" size={15} />{n(totals.posts, 'published post', 'published posts')} checked</li>
        {#if drafts.length}<li><Icon name="file-pen" size={15} />{n(drafts.length, 'draft', 'drafts')}</li>{/if}
        <li class:bad={totals.withErrors > 0}><Icon name={totals.withErrors ? 'circle-x' : 'check'} size={15} />{n(totals.withErrors, 'published post', 'published posts')} with errors</li>
        <li class:warn={totals.warnings > 0}><Icon name={totals.warnings ? 'circle-alert' : 'check'} size={15} />{n(totals.warnings, 'warning', 'warnings')} on published posts</li>
        {#if failed}<li class="bad"><Icon name="circle-x" size={15} />{n(failed, 'post', 'posts')} could not be loaded</li>{/if}
        <li class="when">Quality report, {when($quality.at)}</li>
      </ul>
    {/if}
    <p class="note">Results and past-papers pages are left out: they are made from their data.</p>
  </section>

  {#if $quality.rows.length}
    <section class="card tbl" aria-labelledby="q-table-title">
      <h2 id="q-table-title" class="visually-hidden">Quality report</h2>
      <div class="view" role="group" aria-label="Show">
        <button type="button" class="seg" aria-pressed={$qualityView === 'all'} onclick={() => qualityView.set('all')}>All lines</button>
        <button type="button" class="seg" aria-pressed={$qualityView === 'covers'} onclick={() => qualityView.set('covers')}>Cover problems ({issues.size.toLocaleString('en')})</button>
      </div>
      {#if $qualityView === 'covers' && !shown.length}
        <p class="empty">No published post has a cover problem in this report.</p>
      {/if}
      <div class="scroll" role="region" aria-label="Quality report table" tabindex="0">
        <table class="table" aria-labelledby="q-table-title" data-testid="quality-table">
          <thead>
            <tr>
              {#each COLS as c (c.id)}
                {#if c.id === 'kinds' || c.id === 'cover'}
                  <th scope="col">{c.label}</th>
                {:else}
                  {@const col = c.id}
                  <th scope="col" class:num={c.num} aria-sort={sortBy === col ? dir : 'none'}>
                    <button type="button" class="sort" onclick={() => setSort(col)}>
                      {c.label}<Icon name={sortBy === col ? (dir === 'ascending' ? 'arrow-up' : 'arrow-down') : 'arrow-up-down'} size={13} />
                    </button>
                  </th>
                {/if}
              {/each}
            </tr>
          </thead>
          <tbody>
            {#each shown as r (r.key ?? r.kind + r.slug)}
              {@const url = siteUrlOf(r)}
              <tr class:failed={!!r.failed}>
                <td class="post">
                  {#if url}
                    <a class="open" href={url} target="_blank" rel="noopener noreferrer" title="{r.title} (the published page; the open draft is on its Draft line)">{r.title}<span class="visually-hidden"> (opens the published page in the browser)</span></a>
                  {:else}
                    <button type="button" class="open" title={r.title} onclick={() => onOpenPost(wantOf(r))}>{r.title}</button>
                  {/if}
                  <span class="meta"><Chip kind={r.kind === 'draft' ? 'draft' : 'live'} text={r.kind === 'draft' ? 'Draft' : 'Published'} /><span class="slug">{r.slug}</span></span>
                </td>
                {#if r.failed}
                  <td colspan="5">
                    <span class="cant"><Icon name="circle-x" size={15} />Could not load.</span>
                    <Button variant="secondary" size="sm" icon="refresh-cw" aria-label="Retry {r.title}" disabled={running} onclick={() => void retryQuality(r.key ?? `${r.kind}:${r.slug}`)}>Retry</Button>
                  </td>
                {:else}
                  <td class="num"><span class="cnt" class:bad={r.errors > 0}><Icon name={r.errors ? 'circle-x' : 'check'} size={14} />{r.errors}</span></td>
                  <td class="num"><span class="cnt" class:warn={r.warnings > 0}><Icon name={r.warnings ? 'circle-alert' : 'check'} size={14} />{r.warnings}</span></td>
                  {#if $qualityView !== 'covers'}<td class="kinds">{topKinds(r).join(', ') || 'None'}</td>{/if}
                  {#if $qualityView === 'covers'}<td class="cov">
                    {#if r.kind === 'draft'}<span class="muted-word">Draft</span>
                    {:else if issues.get(keyOf(r))}<span class="cnt bad"><Icon name="circle-alert" size={14} />{issues.get(keyOf(r))?.join(', ')}</span>
                    {:else}<span class="cnt"><Icon name="check" size={14} />OK</span>{/if}
                  </td>{/if}
                  <td class="num">{r.words.toLocaleString('en')}</td>
                  <td class="day">{r.updated ?? 'Not dated'}</td>
                {/if}
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    </section>
  {/if}
</div>

<style>
  .quality { max-width: 75rem; display: grid; gap: 1.25rem; }
  .quality > :global(.ph) { margin-bottom: 0.25rem; }
  .head { display: grid; gap: 0.75rem; padding: 1.1rem 1.25rem; }
  .prog-row { display: flex; align-items: center; gap: 0.6rem; min-height: 28px; }
  .prog { margin: 0; min-height: 1.4em; font-weight: 700; font-variant-numeric: tabular-nums; color: var(--t-text); }
  .bar { height: 6px; border-radius: 999px; background: var(--t-surface-strong); border: 1px solid var(--t-hairline); overflow: hidden; }
  .bar span { display: block; height: 100%; background: var(--t-accent); transform-origin: left center; transition: transform 0.3s ease-out; }
  .head p.muted, .note { margin: 0; }
  .note { font-size: 0.8125rem; color: var(--t-text-muted); }
  .sum { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 0.4rem 1.25rem; font-size: 0.9rem; color: var(--t-text); }
  .sum li { display: inline-flex; align-items: center; gap: 0.35rem; }
  .sum li.when { color: var(--t-text-muted); font-size: 0.8125rem; }
  .sum li :global(svg) { color: var(--t-ok); flex: none; }
  .sum li.bad, .sum li.bad :global(svg) { color: var(--t-danger); }
  .sum li.warn, .sum li.warn :global(svg) { color: var(--t-warn); }
  .card.tbl { padding: 0; overflow: hidden; }
  .scroll { overflow-x: auto; }
  table { min-width: 42rem; }
  a.open { text-decoration: none; }
  th { white-space: nowrap; }
  .scroll:focus-visible { outline: 2px solid var(--t-focus); outline-offset: -2px; }
  th.num, td.num { text-align: right; white-space: nowrap; }
  th.num .sort { margin-left: auto; }
  .sort {
    display: inline-flex; align-items: center; gap: 0.3rem; min-height: 1.5rem; padding: 0.15rem 0.2rem; margin: -0.15rem -0.2rem; font: inherit; font-weight: inherit;
    letter-spacing: inherit; text-transform: inherit; color: inherit; background: none; border: 0; border-radius: 6px; cursor: pointer;
  }
  .sort:hover { color: var(--t-text); }
  .sort:focus-visible, .open:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  td.post { max-width: 26rem; min-width: 13rem; }
  /* by the card's own width, not the window's: with the sidebar open at 1280 px the last column was off to the right
     (look pass of Plan 1b Task 9) */
  .card.tbl { container: qtbl / inline-size; }
  @container qtbl (max-width: 66rem) { td.post { max-width: 15rem; min-width: 11rem; } .kinds { min-width: 7rem; } }
  .open {
    display: block; max-width: 100%; min-height: 1.5rem; padding: 0; font: inherit; font-weight: 600; text-align: left; color: var(--t-text); background: none; border: 0;
    cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .open:hover { text-decoration: underline; text-underline-offset: 3px; }
  .meta { display: flex; align-items: center; gap: 0.5rem; margin-top: 0.3rem; min-width: 0; }
  .slug { font-size: 0.8125rem; color: var(--t-text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  .cnt { display: inline-flex; align-items: center; gap: 0.3rem; font-variant-numeric: tabular-nums; font-weight: 600; color: var(--t-text-muted); }
  .cnt :global(svg) { color: var(--t-ok); }
  .cnt.bad, .cnt.bad :global(svg) { color: var(--t-danger); }
  .cnt.warn, .cnt.warn :global(svg) { color: var(--t-warn); }
  .kinds { font-size: 0.875rem; color: var(--t-text-muted); min-width: 10rem; }
  .day { white-space: nowrap; font-variant-numeric: tabular-nums; color: var(--t-text-muted); font-size: 0.875rem; }
  .cov { font-size: 0.875rem; min-width: 7rem; }
  .cov .cnt { font-weight: 600; }
  .muted-word { color: var(--t-text-muted); }
  .slow { display: inline-flex; align-items: center; gap: 0.4rem; margin: 0; font-weight: 600; color: var(--t-warn); }
  .view { display: inline-flex; gap: 0.25rem; margin: 1rem 1.25rem 0.25rem; padding: 0.2rem; border: 1px solid var(--t-border); border-radius: 999px; }
  .seg { padding: 0.3rem 0.8rem; font: inherit; font-size: 0.875rem; font-weight: 600; color: var(--t-text-muted); background: none; border: 0; border-radius: 999px; cursor: pointer; }
  .seg[aria-pressed='true'] { color: var(--t-text); background: var(--t-surface-strong); }
  .seg:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .empty { margin: 0.5rem 1.25rem 1rem; color: var(--t-text-muted); }
  th:last-child, td:last-child { padding-right: 1.25rem; }
  .cant { display: inline-flex; align-items: center; gap: 0.35rem; margin-right: 0.75rem; font-weight: 600; color: var(--t-danger); }
  tr.failed td { background: color-mix(in srgb, var(--t-danger-bg) 60%, transparent); }
  @media (prefers-reduced-motion: no-preference) {
    tbody tr { animation: q-in 0.25s ease-out backwards; }
  }
  @media (prefers-reduced-motion: reduce) { .bar span { transition: none; } }
  @keyframes q-in { from { opacity: 0; } }
</style>
