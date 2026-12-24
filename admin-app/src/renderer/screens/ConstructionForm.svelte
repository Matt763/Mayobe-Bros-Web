<script lang="ts">
  // "Under construction" (Website > Under construction): one switch that puts a calm landing page in front of the whole
  // website or only chosen pages. The values are the site.config.json "maintenance" object; the page itself is drawn by the
  // site build. The form edits the draft it is given (the Website screen saves, publishes and follows the build).
  import {
    CONSTRUCTION_TEXT as T, MAINTENANCE_FIXED, MAINTENANCE_MAX_PAGES, MAINTENANCE_LIMITS, pageLabel, maintenanceProblems, coverPage, coverStatus, type Options,
  } from '../lib/siteSettings';

  type M = { enabled: boolean; scope: 'site' | 'pages'; pages: string[]; title: string; message: string; eta: string };
  let { m, live: isLive, options, errors, typed }: {
    m: M;
    /** The page is on in the saved settings (what visitors see now). */
    live: boolean;
    options: Options;
    /** The server's messages by field (maintenance.title ...). */
    errors: (key: string) => string;
    /** True once the person changed something: live rules show while typing. */
    typed: boolean;
  } = $props();

  const uid = `cf-${Math.random().toString(36).slice(2, 8)}`;
  let filter = $state('');
  const live = $derived(typed ? maintenanceProblems(m) : {});
  const problem = (k: string) => errors(`maintenance.${k}`) || live[k] || '';
  const picked = (v: string) => m.pages.includes(v);
  const full = $derived(m.pages.length >= MAINTENANCE_MAX_PAGES);

  function toggle(v: string, on: boolean) {
    Object.assign(m, coverPage(m, v, on));
  }

  const categories = $derived(options.categories.map((c) => ({ value: `/category/${c.slug}/*`, label: c.name })));
  const q = $derived(filter.trim().toLowerCase());
  const articles = $derived(
    options.posts.filter((p) => !q || p.title.toLowerCase().includes(q) || p.slug.includes(q)).slice(0, 40),
  );
  const more = $derived(options.posts.filter((p) => !q || p.title.toLowerCase().includes(q) || p.slug.includes(q)).length - articles.length);
  const status = $derived(coverStatus(m, isLive, typed));
  const len = (v: string) => [...v].length;
</script>

<div class="status" class:on={m.enabled} role="group" aria-labelledby="{uid}-state" data-testid="construction-state">
  <span class="bulb" aria-hidden="true"></span>
  <div class="status-text">
    <p class="state" id="{uid}-state">{status.state}</p>
    <p class="note">{status.note}</p>
  </div>
  <label class="switch">
    <input type="checkbox" role="switch" bind:checked={m.enabled} aria-label={T.turnOn} data-testid="construction-switch" />
    <span class="track" aria-hidden="true"><span class="knob"></span></span>
    <span class="switch-label">{m.enabled ? 'On' : 'Off'}</span>
  </label>
</div>

<fieldset class="scope">
  <legend>Where it shows</legend>
  <label class="opt" class:on={m.scope === 'site'}>
    <input type="radio" name="{uid}-scope" value="site" checked={m.scope === 'site'} onchange={() => (m.scope = 'site')} />
    <span class="opt-text"><span class="opt-label">{T.scopeSite}</span><span class="opt-hint">{T.scopeSiteHint}</span></span>
  </label>
  <label class="opt" class:on={m.scope === 'pages'}>
    <input type="radio" name="{uid}-scope" value="pages" checked={m.scope === 'pages'} onchange={() => (m.scope = 'pages')} />
    <span class="opt-text"><span class="opt-label">{T.scopePages}</span><span class="opt-hint">{T.scopePagesHint}</span></span>
  </label>
</fieldset>

{#if m.scope === 'pages'}
  <section class="pages" aria-labelledby="{uid}-pages">
    <div class="label-row">
      <h3 id="{uid}-pages">{T.pagesTitle}</h3>
      <span class="count" class:over={m.pages.length > MAINTENANCE_MAX_PAGES}>{m.pages.length} of {MAINTENANCE_MAX_PAGES}</span>
    </div>
    {#if m.pages.length}
      <ul class="chips" aria-label="Chosen pages">
        {#each m.pages as v (v)}
          <li><span class="chip">{pageLabel(v, options)}<button type="button" class="x" aria-label="Remove {pageLabel(v, options)}" onclick={() => toggle(v, false)}>×</button></span></li>
        {/each}
      </ul>
      {#if !m.enabled && !isLive}
        <p class="idle" data-testid="construction-idle"><span>{T.pagesIdle}</span> <button type="button" class="turn-on" onclick={() => (m.enabled = true)}>{T.pagesTurnOn}</button></p>
      {/if}
    {:else}
      <p class="hint">{T.pagesNone}</p>
    {/if}
    {#if problem('pages')}<p class="field-error" role="alert">{problem('pages')}</p>{/if}

    <fieldset class="group">
      <legend>Main pages</legend>
      <div class="boxes">
        {#each MAINTENANCE_FIXED as f (f.value)}
          <label class="check"><input type="checkbox" checked={picked(f.value)} disabled={!picked(f.value) && full} onchange={(e) => toggle(f.value, e.currentTarget.checked)} /> {f.label}</label>
        {/each}
      </div>
    </fieldset>
    <fieldset class="group">
      <legend>A whole category</legend>
      <p class="hint">Covers the category page, its pages and every label under it. The articles stay open.</p>
      <div class="boxes">
        {#each categories as c (c.value)}
          <label class="check"><input type="checkbox" checked={picked(c.value)} disabled={!picked(c.value) && full} onchange={(e) => toggle(c.value, e.currentTarget.checked)} /> {c.label}</label>
        {/each}
      </div>
    </fieldset>
    <fieldset class="group">
      <legend>One article</legend>
      <div class="field">
        <label for="{uid}-filter">{T.filter}</label>
        <input id="{uid}-filter" type="search" bind:value={filter} autocomplete="off" />
      </div>
      <div class="boxes list">
        {#each articles as a (a.slug)}
          <label class="check"><input type="checkbox" checked={picked(`post:${a.slug}`)} disabled={!picked(`post:${a.slug}`) && full} onchange={(e) => toggle(`post:${a.slug}`, e.currentTarget.checked)} /> {a.title}</label>
        {:else}
          <p class="hint">No article matches.</p>
        {/each}
      </div>
      {#if more > 0}<p class="hint">{more} more. Type to narrow the list.</p>{/if}
    </fieldset>
  </section>
{/if}

<section class="words" aria-labelledby="{uid}-words">
  <h3 id="{uid}-words">What visitors read</h3>
  <div class="field">
    <div class="label-row"><label for="{uid}-title">{T.heading}</label><span class="count" class:over={len(m.title) > MAINTENANCE_LIMITS.title.max}>{len(m.title)} / {MAINTENANCE_LIMITS.title.max}</span></div>
    <input id="{uid}-title" type="text" bind:value={m.title} aria-invalid={problem('title') ? 'true' : undefined} data-testid="construction-title" />
    {#if problem('title')}<p class="field-error">{problem('title')}</p>{/if}
  </div>
  <div class="field">
    <div class="label-row"><label for="{uid}-message">{T.message}</label><span class="count" class:over={len(m.message) > MAINTENANCE_LIMITS.message.max}>{len(m.message)} / {MAINTENANCE_LIMITS.message.max}</span></div>
    <textarea id="{uid}-message" rows="3" bind:value={m.message} aria-invalid={problem('message') ? 'true' : undefined}></textarea>
    {#if problem('message')}<p class="field-error">{problem('message')}</p>{/if}
  </div>
  <div class="field">
    <div class="label-row"><label for="{uid}-eta">{T.eta}</label><span class="count" class:over={len(m.eta) > MAINTENANCE_LIMITS.eta.max}>{len(m.eta)} / {MAINTENANCE_LIMITS.eta.max}</span></div>
    <input id="{uid}-eta" type="text" bind:value={m.eta} aria-invalid={problem('eta') ? 'true' : undefined} aria-describedby="{uid}-eta-h" />
    <p class="hint" id="{uid}-eta-h">{T.etaHint}</p>
    {#if problem('eta')}<p class="field-error">{problem('eta')}</p>{/if}
  </div>
  <div class="preview" aria-label={T.preview}>
    <p class="preview-eyebrow">{T.preview}</p>
    <p class="preview-title">{m.title || '…'}</p>
    <p class="preview-msg">{m.message || '…'}</p>
    {#if m.eta.trim()}<p class="preview-eta">{m.eta}</p>{/if}
  </div>
  <p class="hint seo">{T.tellGoogle}</p>
</section>

<style>
  .status {
    display: flex; align-items: center; gap: 1rem; padding: 1rem 1rem; margin-bottom: 1.25rem; border: 1px solid var(--t-border);
    border-radius: var(--radius); background: var(--t-surface-strong);
  }
  .status.on { border-color: var(--t-accent-fill); background: var(--t-accent-soft); }
  .bulb { flex: none; width: 0.85rem; height: 0.85rem; border-radius: 50%; background: var(--t-text-muted); opacity: 0.55; transition: opacity 0.2s, transform 0.2s; }
  .status.on .bulb { background: var(--t-accent-fill); opacity: 1; transform: scale(1.25); }
  .status-text { flex: 1; min-width: 0; }
  .state { margin: 0; font-weight: 500; color: var(--t-text); }
  .note { margin: 0.125rem 0 0; font-size: 0.875rem; color: var(--t-text-muted); }
  .switch { display: inline-flex; align-items: center; gap: 0.5rem; cursor: pointer; position: relative; flex: none; min-height: 2.75rem; }
  .switch input { position: absolute; opacity: 0; inset: 0; width: 100%; height: 100%; margin: 0; cursor: pointer; }
  .track, .switch-label { pointer-events: none; }
  .track { position: relative; width: 3rem; height: 1.75rem; border-radius: 999px; border: 1px solid var(--t-border); background: var(--t-surface-strong); transition: background-color 0.2s, border-color 0.2s; }
  .knob { position: absolute; top: 0.2rem; left: 0.2rem; width: 1.25rem; height: 1.25rem; border-radius: 50%; background: var(--t-text-muted); transition: transform 0.22s cubic-bezier(0.2, 1, 0.3, 1), background-color 0.2s; }
  .switch input:checked + .track { background: var(--t-accent-fill); border-color: var(--t-accent-fill); }
  .switch input:checked + .track .knob { transform: translateX(1.25rem); background: var(--t-accent-text); }
  .switch input:focus-visible + .track { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .switch-label { font-weight: 500; min-width: 1.6rem; color: var(--t-text); }

  .scope, .group { border: 0; margin: 0 0 1rem; padding: 0; min-width: 0; display: grid; gap: 0.5rem; }
  .scope legend, .group legend { padding: 0; margin-bottom: 0.5rem; font-size: 0.875rem; font-weight: 500; color: var(--t-text); }
  .opt { display: flex; gap: 0.75rem; align-items: flex-start; padding: 0.75rem 0.75rem; border: 1px solid var(--t-border); border-radius: var(--radius-sm); cursor: pointer; transition: background-color 0.18s, border-color 0.18s; }
  .opt:hover { background: var(--t-accent-soft); }
  .opt.on { border-color: var(--t-accent-fill); background: var(--t-accent-soft); }
  .opt:has(input:focus-visible) { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .opt input { margin: 0.25rem 0 0; width: 1.05rem; height: 1.05rem; flex: none; accent-color: var(--t-accent-fill); }
  .opt-text { display: grid; gap: 0.125rem; min-width: 0; }
  .opt-label { font-weight: 500; color: var(--t-text); }
  .opt-hint { font-size: 0.8125rem; color: var(--t-text-muted); }

  .pages h3, .words h3 { margin: 1.25rem 0 0.5rem; font-size: 0.9375rem; }
  .chips { display: flex; flex-wrap: wrap; gap: 0.5rem; list-style: none; margin: 0 0 0.75rem; padding: 0; }
  .chip { display: inline-flex; align-items: center; gap: 0.25rem; padding: 0.25rem 0.25rem 0.25rem 0.75rem; border-radius: 6px; background: var(--t-accent-soft); border: 1px solid var(--t-border); font-size: 0.875rem; color: var(--t-text); }
  .x { min-width: 1.75rem; min-height: 1.75rem; border: 0; border-radius: 50%; background: none; color: inherit; font: inherit; font-size: 1.1rem; line-height: 1; cursor: pointer; }
  .x:hover { background: var(--t-accent-soft); }
  .x:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 1px; }
  .idle { display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem 0.75rem; margin: 0 0 0.75rem; font-weight: 500; color: var(--t-text); }
  .turn-on { min-height: 2.75rem; padding: 0; border: 0; background: none; color: var(--t-text); font: inherit; text-decoration: underline; text-underline-offset: 0.2em; cursor: pointer; }
  .turn-on:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .boxes { display: grid; grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr)); gap: 0.25rem 1rem; }
  .boxes.list { max-height: 15rem; overflow: auto; padding-right: 0.25rem; grid-template-columns: 1fr; }
  .check { display: flex; gap: 0.5rem; align-items: center; min-height: 2rem; font-weight: 500; overflow-wrap: anywhere; }

  .preview { margin: 0.5rem 0 0; padding: 1rem 1rem; border: 1px dashed var(--t-border); border-radius: var(--radius); display: grid; gap: 0.25rem; }
  .preview-eyebrow { margin: 0; font-size: 0.8125rem; font-weight: 500; color: var(--t-text-muted); }
  .preview-title { margin: 0; font-size: 1.125rem; font-weight: 500; color: var(--t-text); overflow-wrap: anywhere; }
  .preview-msg, .preview-eta { margin: 0; color: var(--t-text); overflow-wrap: anywhere; }
  .preview-eta { font-weight: 500; }
  .seo { margin-top: 0.75rem; }
  @media (max-width: 40rem) {
    .status { flex-wrap: wrap; }
  }
  @media (prefers-reduced-motion: reduce) {
    .knob, .track, .bulb, .opt { transition: none; }
  }
</style>
