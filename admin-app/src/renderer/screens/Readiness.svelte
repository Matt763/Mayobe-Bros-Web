<script lang="ts">
  // AdSense readiness (spec 5.7), owner and admin: a checklist where every line is computed from real facts. The site's
  // files come from GET /v1/readiness, the posts from this session's quality report (lib/qualityRun.ts), and the indexed
  // articles from GET /v1/stats/indexing (Google's own checks through Search Console). Each line has a
  // state with its word and icon (Pass, Fail, Not known), a detail, and where to fix it: a screen of the app, or a page
  // of the site (opened in the browser through the app's external-link rule: https on the site's own host only). The
  // summary never says "Ready" while a line fails or is not known (lib/readiness.ts).
  import { onMount } from 'svelte';
  import { siteCms, safe } from '../lib/cms';
  import { quality, hydrateQuality, qualityView } from '../lib/qualityRun';
  import { asFacts, asIndexing, readinessLines, readinessSummary, approvalText, type ReadinessFacts, type IndexingFacts, type ReadyLine, type ReadyState } from '../lib/readiness';
  import { when } from '../lib/team';
  import type { Page } from '../lib/stores';
  import PageHeader from '../ui/PageHeader.svelte';
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';
  import Loader from '../ui/Loader.svelte';
  import { waitFlag } from '../lib/loading';
  import type { IconName } from '../ui/icons';
  // This screen's calls stay with the website it was made on, also the ones made later (lib/cms.ts siteCms).
  const cms = siteCms();

  let { onGo }: { onGo: (p: Page) => void } = $props();

  let facts = $state<ReadinessFacts | null>(null);
  // Google's last inspections of the articles (null: the route failed, so the line says it cannot be read)
  let indexing = $state<IndexingFacts | null>(null);
  let loading = $state(true);
  let failed = $state(false);
  // the check's loader (the summary line is its one status) keeps its minimum time before the answer shows
  const wait = waitFlag();
  const waitShown = wait.shown;
  $effect.pre(() => wait.set(loading));
  const checking = $derived(loading || $waitShown);

  async function load() {
    loading = true;
    const [r, ix] = await Promise.all([safe(() => cms.call('readiness.get')), safe(() => cms.call('stats.indexing'))]);
    facts = r.ok ? asFacts(r.data) : null;
    indexing = ix.ok ? asIndexing(ix.data) : null;
    failed = !facts;
    loading = false;
  }

  const report = $derived($quality.status === 'done' ? $quality.rows : null);
  const lines = $derived(readinessLines(facts, report, indexing));
  const summary = $derived(readinessSummary(lines));
  const ready = $derived(lines.every((l) => l.state === 'pass'));

  const LOOK: Record<ReadyState, { word: string; icon: IconName }> = {
    pass: { word: 'Pass', icon: 'circle-check' },
    fail: { word: 'Fail', icon: 'circle-x' },
    unknown: { word: 'Not known', icon: 'circle-help' },
  };
  const FIX: Partial<Record<Page, string>> = { quality: 'Open the quality report', profile: 'Open Author profile' };
  const fixText = (l: ReadyLine) => (l.fix === 'site' ? 'Open on the site' : l.filter === 'covers' ? 'Show the cover problems' : FIX[l.fix as Page] ?? 'Open');

  onMount(() => {
    hydrateQuality();
    void load();
  });
</script>

<div class="ready">
  <PageHeader title="AdSense readiness" subtitle="Read from the site's files and this session's quality report">
    {#snippet actions()}
      <Button variant="secondary" icon="refresh-cw" aria-disabled={loading ? 'true' : undefined} onclick={() => !loading && void load()}>Check again</Button>
    {/snippet}
  </PageHeader>

  <section class="card top" aria-labelledby="ready-sum">
    <h2 id="ready-sum" class="visually-hidden">Summary</h2>
    <p class="sum" class:ok={ready} role="status" data-testid="ready-summary">
      {#if checking}<Loader label="Checking the site files" size="sm" inline status={false} shown={$waitShown} />{:else}<Icon name={ready ? 'circle-check' : 'circle-alert'} size={18} />{summary}{/if}
    </p>
    {#if failed && !checking}
      <p class="form-error" role="alert">The site files could not be read. Check the connection and try again.</p>
    {/if}
    <dl class="facts">
      <div><dt>AdSense approval</dt><dd data-testid="ads-approved">{#if checking}<Loader label="Checking" size="sm" inline status={false} shown={$waitShown} />{:else}{approvalText(facts)}{/if}</dd></div>
      <div><dt>Quality report</dt><dd>{report && $quality.at ? `Quality report, ${when($quality.at)}` : $quality.status === 'running' ? 'Running' : 'Not run in this session'}</dd></div>
    </dl>
    {#if !report && $quality.status !== 'running'}
      <p class="hint">Three lines need the quality report. <button type="button" class="link" onclick={() => { qualityView.set('all'); onGo('quality'); }}>Open the quality report</button></p>
    {/if}
  </section>

  <section class="card" aria-labelledby="ready-list-title">
    <h2 id="ready-list-title">Checklist</h2>
    <ol class="lines" data-testid="ready-lines">
      {#each lines as l (l.id)}
        <li class="line {l.state}" data-id={l.id}>
          <span class="state"><Icon name={LOOK[l.state].icon} size={16} />{LOOK[l.state].word}</span>
          <div class="words">
            <h3>{l.text}</h3>
            <p>{l.detail}</p>
          </div>
          {#if l.fix && l.state !== 'pass'}
            {#if l.fix === 'site' && l.href}
              <a class="fix" href={l.href} target="_blank" rel="noopener noreferrer">{fixText(l)}<Icon name="external-link" size={16} /><span class="visually-hidden"> (opens in the browser)</span></a>
            {:else if l.fix !== 'site'}
              {@const page = l.fix}
              <button type="button" class="fix" onclick={() => { if (page === 'quality') qualityView.set(l.filter ?? 'all'); onGo(page); }}>{fixText(l)}<Icon name="chevron-right" size={16} /></button>
            {/if}
          {/if}
        </li>
      {/each}
    </ol>
  </section>
</div>

<style>
  .ready { max-width: 62rem; display: grid; gap: 1.25rem; }
  .ready > :global(.ph) { margin-bottom: 0.25rem; }
  .top { display: grid; gap: 0.75rem; }
  .sum { display: flex; align-items: center; gap: 0.5rem; margin: 0; font-size: 1.125rem; font-weight: 500; color: var(--t-text); }
  .sum :global(svg) { color: var(--t-warn); flex: none; }
  .sum.ok :global(svg) { color: var(--t-ok); }
  /* the loader in the summary and the facts speaks in their own type, not the small loader label */
  .sum :global(.mbl-label), .facts :global(.mbl-label) { font-size: inherit; font-weight: inherit; color: var(--t-text); }
  .sum :global(.mbl-loader) { min-height: 1.75rem; }
  .facts { display: flex; flex-wrap: wrap; gap: 0.5rem 2rem; margin: 0; }
  .facts div { display: grid; gap: 0.125rem; }
  .facts dt { font-size: 0.8125rem; font-weight: 400; color: var(--t-text-muted); }
  .facts dd { margin: 0; color: var(--t-text); font-weight: 500; }
  .hint { margin: 0; color: var(--t-text-muted); }
  .link { padding: 0; font: inherit; font-weight: 500; color: var(--t-nav-active); background: none; border: 0; cursor: pointer; text-decoration: underline; text-underline-offset: 3px; }
  .lines { list-style: none; margin: 0.25rem 0 0; padding: 0; display: grid; }
  .line {
    display: grid; grid-template-columns: 7.5rem minmax(0, 1fr) auto; align-items: start; gap: 0.5rem 1rem; padding: 1rem 0;
    border-top: 1px solid var(--t-hairline);
  }
  .line:first-child { border-top: 0; }
  .state {
    display: inline-flex; align-items: center; gap: 0.25rem; justify-self: start; padding: 0.125rem 0.5rem; border-radius: 6px;
    font-size: 0.8125rem; font-weight: 500; white-space: nowrap;
  }
  .pass .state { color: var(--t-ok); background: var(--t-ok-bg); }
  .fail .state { color: var(--t-danger); background: var(--t-danger-bg); }
  .unknown .state { color: var(--t-text-muted); background: var(--t-surface-strong); border: 1px solid color-mix(in srgb, var(--t-border) 45%, transparent); }
  .words { min-width: 0; }
  h3 { margin: 0; font-size: 0.975rem; color: var(--t-text); overflow-wrap: anywhere; }
  .words p { margin: 0.25rem 0 0; font-size: 0.9rem; color: var(--t-text-muted); overflow-wrap: anywhere; }
  .fix {
    display: inline-flex; align-items: center; gap: 0.25rem; padding: 0.25rem 0.5rem; font: inherit; font-size: 0.875rem; font-weight: 500;
    color: var(--t-nav-active); background: none; border: 0; border-radius: 6px; cursor: pointer; white-space: nowrap; text-decoration: none;
  }
  .fix:hover { text-decoration: underline; text-underline-offset: 3px; }
  .fix:focus-visible, .link:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  @media (max-width: 760px) { .line { grid-template-columns: minmax(0, 1fr); } }
  @media (prefers-reduced-motion: no-preference) {
    .line { animation: rd-rise 0.3s ease-out backwards; }
    .line:nth-child(2) { animation-delay: 50ms; } .line:nth-child(3) { animation-delay: 100ms; } .line:nth-child(4) { animation-delay: 150ms; }
    .line:nth-child(5) { animation-delay: 200ms; } .line:nth-child(6) { animation-delay: 250ms; } .line:nth-child(7) { animation-delay: 300ms; }
    .line:nth-child(8) { animation-delay: 350ms; } .line:nth-child(9) { animation-delay: 400ms; }
  }
  @keyframes rd-rise { from { opacity: 0; transform: translateY(8px); } }
</style>
