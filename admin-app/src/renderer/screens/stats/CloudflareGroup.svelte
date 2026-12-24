<script lang="ts">
  // "Earlier visits (Cloudflare, sampled)" for the Pages, Traffic sources and Audience screens: the lists of what Cloudflare saved
  // before and beside the site's own counter (pages, referrers, countries, devices, browsers). It is its own group under the
  // counter's lists on purpose: Cloudflare Web Analytics is a second, sampled count made by its own beacon, so its rows are never
  // merged with the counter's, never added to them and never drawn on their charts. The source, "sampled" and "never added to
  // the counter's" live in the "i" next to the group title. Not connected, connected with nothing saved, failing (the older days
  // are kept and the failure is said) and could-not-load are four different states; when no list has anything to show, one quiet
  // line says so instead of one per list. One request per list and range, none on a timer (Cloudflare's days are saved once a day).
  import { untrack } from 'svelte';
  import { get } from 'svelte/store';
  import { me } from '../../lib/stores';
  import { siteCms, safe } from '../../lib/cms';
  import {
    createCfDimController, cfDimView, cfGroupTip, CF_TITLES, CF_SOURCE, CF_DAYS_FOOTER, type CfDim, type CfLoad, type CfDimView,
  } from '../../lib/statsCloudflare';
  import { CF_GROUP_TITLE } from '../../lib/statsSpeed';
  import type { StatsRange } from '../../lib/statsView';
  import ChartFrame from '../../charts/ChartFrame.svelte';
  import BarList from '../../charts/BarList.svelte';
  import Button from '../../ui/Button.svelte';
  import Loader from '../../ui/Loader.svelte';
  import Info from './Info.svelte';
  // This screen's calls stay with the website it was made on, also the ones made later (lib/cms.ts siteCms).
  const cms = siteCms();

  let { range, dims, testid = 'cloudflare-group' }: { range: StatsRange; dims: CfDim[]; testid?: string } = $props();

  let loads = $state<Record<string, CfLoad>>({});
  const ctl = createCfDimController({ call: (route, args) => safe(() => cms.call(route, args)) as never, user: () => get(me)?.id });
  function load(dim: CfDim) {
    return ctl.load(dim, range, (s) => (loads = { ...loads, [dim]: s }));
  }
  // the effect depends on the range and the list of dims only: asking writes `loads`, which it must not read as a dependency
  $effect(() => {
    const r = range;
    const list = [...dims];
    untrack(() => {
      for (const d of list) void ctl.load(d, r, (s) => (loads = { ...loads, [d]: s }));
    });
  });

  const views = $derived(dims.map((d) => ({ dim: d, view: cfDimView(loads[d]?.loaded ?? null, d), loading: loads[d]?.loading ?? true })));
  const waiting = $derived(views.every((v) => v.loading));
  const settled = $derived(views.filter((v) => !v.loading && v.view));
  const allOff = $derived(settled.length === dims.length && settled.every((v) => v.view!.kind === 'off'));
  const allEmpty = $derived(settled.length === dims.length && settled.every((v) => v.view!.kind === 'empty'));
  // the group's own notes: the server's sentences from the first list that has rows, as they came
  const notes = $derived.by(() => {
    const first = views.map((v) => v.view).find((x): x is Extract<CfDimView, { kind: 'rows' }> => x?.kind === 'rows');
    return first?.notes ?? [];
  });
  const tip = $derived(cfGroupTip(notes));
</script>

<section class="group" aria-labelledby="{testid}-title" data-testid={testid}>
  <h3 id="{testid}-title"><span>{CF_GROUP_TITLE}</span><Info text={tip} cls="source" label="About Cloudflare's count" /></h3>
  {#if waiting}
    <Loader label="Loading Cloudflare visits" inline size="sm" />
  {:else if allOff}
    <p class="quiet" data-testid="{testid}-off">Not connected. The owner sets it up on the server.</p>
  {:else if allEmpty}
    <p class="quiet" data-testid="{testid}-empty">Connected. No day is saved yet; the first arrives within a day or two.</p>
  {:else}
    <div class="body">
      {#each views as v (v.dim)}
        {@const x = v.view}
        <section class="panel" data-testid="cf-dim-{v.dim}">
          {#if v.loading || !x}
            <h4 class="ptitle">{CF_TITLES[v.dim]}</h4>
            <Loader label="Loading {CF_TITLES[v.dim]}" inline size="sm" />
          {:else if x.kind === 'fail'}
            <h4 class="ptitle">{CF_TITLES[v.dim]}</h4>
            <div class="fail" role={x.retry ? 'alert' : 'status'} data-testid="cf-fail-{v.dim}">
              <p class="none">{x.value}</p>
              {#if x.retry}<Button size="sm" icon="refresh-cw" onclick={() => void load(v.dim)}>Retry</Button>{/if}
            </div>
          {:else if x.kind === 'off'}
            <h4 class="ptitle">{CF_TITLES[v.dim]}</h4>
            <p class="none">Not connected. The owner sets it up on the server.</p>
          {:else if x.kind === 'empty'}
            <h4 class="ptitle">{CF_TITLES[v.dim]}</h4>
            <p class="none">Connected. No day is saved yet.</p>
          {:else}
            {#if x.failure}
              <p class="strong" role="status" data-testid="cf-failure-{v.dim}">{x.failure} Showing the days saved before.</p>
            {/if}
            {#if x.clamp}<p class="strong" data-testid="cf-clamp-{v.dim}">{x.clamp}</p>{/if}
            <ChartFrame
              title={CF_TITLES[v.dim]}
              source={CF_SOURCE}
              footer={CF_DAYS_FOOTER}
              note={[x.daysLine, x.otherNote].filter(Boolean).join('. ')}
              about={['The bars are page loads. A visit can be counted under several rows, so visits are in the table.', ...(x.gapNote ? [x.gapNote] : [])]}
              table={x.table}
            >
              <BarList rows={x.bars} empty="Nothing was saved for these days." />
            </ChartFrame>
            {#if x.gapNote}<p class="gap" data-testid="cf-gap-{v.dim}">{x.gapNote}</p>{/if}
          {/if}
        </section>
      {/each}
    </div>
  {/if}
</section>

<style>
  .group { display: grid; gap: 0.75rem; min-width: 0; container-type: inline-size; }
  h3 { margin: 0; display: flex; align-items: center; gap: 0.4rem; font-size: 1rem; font-weight: 500; color: var(--t-text); }
  .body { display: grid; gap: 1rem; min-width: 0; grid-template-columns: minmax(0, 1fr); align-items: start; }
  @container (min-width: 44rem) { .body { display: block; column-count: 2; column-gap: 1rem; } .body > :global(*) { break-inside: avoid; margin-bottom: 1rem; } }
  .panel { padding: 1.1rem 1.25rem 1.25rem; border: 1px solid var(--t-hairline); border-radius: var(--radius); background: var(--t-surface); min-width: 0; color: var(--t-text); display: grid; gap: 0.6rem; }
  .ptitle { margin: 0; font-size: 0.9375rem; font-weight: 500; }
  .quiet, .none { margin: 0; font-size: 0.9375rem; color: var(--t-text-muted); }
  .strong { margin: 0; font-size: 0.8125rem; font-weight: 500; color: var(--t-text); }
  .gap { margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .fail { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; }
</style>
