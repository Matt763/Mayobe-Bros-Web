<script lang="ts">
  // Categories and labels of the first website (owner and admin; the server offers the group to nobody else): one block per
  // category with its description, and its labels as rows that open to their texts and sections. A new label is typed inline
  // (name and description) and waits in the form until "Save and publish": ONE commit to content/categories.json, followed
  // here to Live. Names and addresses are shown and never changed: articles' addresses are made of them.
  import { onDestroy, tick } from 'svelte';
  import { siteCms, safe } from '../lib/cms';
  import { SITE_ORIGIN } from '../lib/publish';
  import { saveFailure, type SaveFailure } from '../lib/siteSettings';
  import {
    CATEGORIES_TEXT as T, asCategoriesGroup, asCategoriesSaved, asValues, formOf, valuesOf, categoryChanges, changedPlaces, categoryProblems, newLabelProblems, newLabel,
    labelSlug, pathOf, addrOf, countLine, lengthOf,
    type CategoriesGroup, type CategoriesSaved, type CategoryValues, type Label, type TextKey,
  } from '../lib/siteCategories';
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';
  import BuildStatus from '../components/BuildStatus.svelte';
  // This screen's calls stay with the website it was made on, also the ones made later (lib/cms.ts siteCms).
  const cms = siteCms();

  let { group, onDirty }: { group: CategoriesGroup; onDirty?: (n: number) => void } = $props();

  // svelte-ignore state_referenced_locally
  let saved = $state<CategoryValues>(group.values);
  // svelte-ignore state_referenced_locally
  let form = $state<CategoryValues>(formOf(group.values));
  // svelte-ignore state_referenced_locally
  let rev = $state(group.rev);
  // svelte-ignore state_referenced_locally
  let counts = $state<Record<string, number>>(group.counts);
  // svelte-ignore state_referenced_locally
  let limits = $state(group.limits);
  let saving = $state(false);
  let failure = $state<SaveFailure | null>(null);
  let result = $state<CategoriesSaved | null>(null);
  let stale = $state(false); // published, but the new values could not be read back
  let open = $state<Record<string, boolean>>({});
  let gone = false;
  onDestroy(() => {
    gone = true;
  });

  const dirty = $derived(categoryChanges(saved, form));
  const changed = $derived(changedPlaces(saved, form));
  const problems = $derived(categoryProblems(saved, form, limits));
  const err = (key: string): string => failure?.fields[key] ?? problems[key] ?? '';
  $effect(() => onDirty?.(dirty));

  // ---------- a new label ----------
  let addFor = $state<number | null>(null);
  let addName = $state('');
  let addDescription = $state('');
  let addErrors = $state<{ name?: string; description?: string }>({});
  const addSlug = $derived(labelSlug(addName));

  async function startAdd(i: number) {
    addFor = i;
    addName = '';
    addDescription = '';
    addErrors = {};
    await tick();
    document.getElementById(`sc-${i}-new-name`)?.focus();
  }
  async function endAdd(i: number) {
    addFor = null;
    addErrors = {};
    await tick();
    document.getElementById(`sc-${i}-add`)?.focus();
  }
  function add(i: number) {
    addErrors = newLabelProblems(addName, addDescription, form, i, limits);
    if (addErrors.name || addErrors.description) {
      document.getElementById(addErrors.name ? `sc-${i}-new-name` : `sc-${i}-new-description`)?.focus();
      return;
    }
    form.categories[i].labels.push(newLabel(addName, addDescription));
    failure = null;
    void endAdd(i);
  }
  function addKey(e: KeyboardEvent, i: number) {
    if (e.key === 'Enter') {
      e.preventDefault();
      add(i);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      void endAdd(i);
    }
  }
  const dropNew = (i: number, l: Label) => (form.categories[i].labels = form.categories[i].labels.filter((x) => x !== l));

  // ---------- save ----------
  function take(g: CategoriesGroup) {
    saved = g.values;
    form = formOf(g.values);
    rev = g.rev;
    counts = g.counts;
    limits = g.limits;
    stale = false;
  }
  async function reload() {
    const r = await safe(() => cms.call('site.get'));
    if (gone) return;
    const g = r.ok ? asCategoriesGroup(r.data) : null;
    if (g) take(g);
    else stale = true;
  }
  async function save() {
    if (saving || stale || dirty === 0) return;
    saving = true;
    failure = null;
    result = null;
    const r = await safe(() => cms.call('site.put', { group: 'categories' }, { rev, values: valuesOf($state.snapshot(form) as CategoryValues) }));
    if (gone) return;
    if (!r.ok) {
      saving = false;
      const f = saveFailure(r);
      failure = f.kind === 'conflict' ? { ...f, message: T.conflict } : f;
      // a refused text inside a closed row: the row opens, so the message is beside its field
      for (const key of Object.keys(failure.fields)) {
        const m = /^categories\.(\d+)\.labels\.(\d+)\./.exec(key);
        const l = m ? form.categories[Number(m[1])]?.labels[Number(m[2])] : null;
        if (m && l?.slug) open[`${form.categories[Number(m[1])].slug}/${l.slug}`] = true;
      }
      return;
    }
    const s = asCategoriesSaved(r.data);
    if (!s) {
      saving = false;
      failure = { kind: 'other', message: 'The answer could not be read.', fields: {} };
      return;
    }
    await reload(); // the new revision, the new labels with their addresses
    if (gone) return;
    saving = false;
    result = s;
  }
  function useLive() {
    const live = failure?.live ? asValues(failure.live) : null;
    if (!live || !failure?.rev) return;
    saved = live;
    form = formOf(live);
    rev = failure.rev;
    failure = null;
    addFor = null;
  }
</script>

{#snippet textField(id: string, key: TextKey, label: string, obj: { description: string; short?: string }, at: string, rows: number)}
  {@const value = (key === 'short' ? obj.short : obj.description) ?? ''}
  {@const n = lengthOf(value)}
  {@const problem = err(`${at}.${key}`)}
  <div class="field">
    <div class="label-row">
      <label for={id}>{label}</label>
      <span class="count" class:over={n > limits[key][1]}>{n} / {limits[key][1]}</span>
    </div>
    {#if rows > 1}
      <textarea {id} {rows} {value} oninput={(e) => { obj.description = e.currentTarget.value; failure = null; }} aria-invalid={problem ? 'true' : undefined} aria-describedby={problem ? `${id}-e` : undefined}></textarea>
    {:else}
      <input {id} type="text" {value} oninput={(e) => { if (key === 'short') obj.short = e.currentTarget.value; else obj.description = e.currentTarget.value; failure = null; }}
        aria-invalid={problem ? 'true' : undefined} aria-describedby={problem ? `${id}-e` : undefined} />
    {/if}
    {#if problem}<p class="field-error" id="{id}-e">{problem}</p>{/if}
  </div>
{/snippet}

{#snippet where(path: string, addr: string)}
  <span class="where"><span class="path">{path}</span><span class="n" class:quiet={!counts[addr]}>{countLine(counts, addr)}</span></span>
{/snippet}

<section class="card" aria-labelledby="site-categories-title" data-testid="site-categories">
  <h2 id="site-categories-title">{T.title}</h2>
  <p class="hint">{T.lead}</p>
  <p class="hint fixed" data-testid="sc-fixed">{T.fixed}</p>

  {#each form.categories as c, i (c.slug)}
    <fieldset class="cat" data-testid="sc-cat-{c.slug}">
      <legend>{c.name}</legend>
      <p class="cat-where">{@render where(pathOf(c.slug), addrOf(c.slug))}</p>
      {@render textField(`sc-${c.slug}-description`, 'description', T.description, c, `categories.${i}`, 2)}

      <div class="labels">
        <p class="label" id="sc-{i}-labels">{T.labels}</p>
        {#if c.labels.length === 0}
          <p class="hint">{T.noLabels}</p>
        {:else}
          <ul class="rows" aria-labelledby="sc-{i}-labels">
            {#each c.labels as l, j (l.slug || `new:${l.name}`)}
              {@const at = `categories.${i}.labels.${j}`}
              {#if l.slug}
                {@const key = `${c.slug}/${l.slug}`}
                {@const inside = l.sections.some((_s, k) => changed.has(`${at}.sections.${k}`))}
                <li class="row-wrap" data-testid="sc-label-{l.slug}">
                  <button type="button" class="row" aria-expanded={!!open[key]} aria-controls="sc-{l.slug}-form" onclick={() => (open[key] = !open[key])}>
                    <span class="chev" class:turned={open[key]}><Icon name="chevron-right" size={16} /></span>
                    <span class="what">
                      <span class="name">{l.name}{#if changed.has(at) || inside}<span class="tag changed">{T.changedTag}</span>{/if}</span>
                      {@render where(pathOf(c.slug, l.slug), addrOf(c.slug, l.slug))}
                    </span>
                  </button>
                  {#if open[key]}
                    <div class="edit" id="sc-{l.slug}-form">
                      {@render textField(`sc-${l.slug}-description`, 'description', T.description, l, at, 2)}
                      {#if typeof l.short === 'string'}{@render textField(`sc-${l.slug}-short`, 'short', T.short, l, at, 1)}{/if}
                      {#if l.sections.length}
                        <p class="label">{T.sections}</p>
                        {#each l.sections as s, k (s.slug)}
                          <div class="section" data-testid="sc-section-{s.slug}">
                            <p class="sec-head"><span class="name">{s.name}</span>{@render where(pathOf(c.slug, l.slug, s.slug), addrOf(c.slug, l.slug, s.slug))}</p>
                            {@render textField(`sc-${l.slug}-${s.slug}-description`, 'description', T.description, s, `${at}.sections.${k}`, 2)}
                            {#if typeof s.short === 'string'}{@render textField(`sc-${l.slug}-${s.slug}-short`, 'short', T.short, s, `${at}.sections.${k}`, 1)}{/if}
                          </div>
                        {/each}
                      {/if}
                    </div>
                  {/if}
                  {#if err(at)}<p class="field-error row-error" role="alert">{err(at)}</p>{/if}
                </li>
              {:else}
                <li class="row-wrap fresh" data-testid="sc-new-label">
                  <div class="row plain">
                    <span class="chev"><Icon name="plus" size={16} /></span>
                    <span class="what">
                      <span class="name">{l.name}<span class="tag new">{T.newTag}</span></span>
                      <span class="where"><span class="path">{pathOf(c.slug, labelSlug(l.name))}</span><span class="n quiet">{T.notShown}</span></span>
                      <span class="desc">{l.description}</span>
                    </span>
                    <Button size="sm" variant="ghost" icon="x" aria-label="Remove the new label {l.name}" onclick={() => dropNew(i, l)} />
                  </div>
                  {#each [err(at), err(`${at}.name`), err(`${at}.description`)].filter(Boolean) as message (message)}
                    <p class="field-error row-error" role="alert">{message}</p>
                  {/each}
                </li>
              {/if}
            {/each}
          </ul>
        {/if}
        {#if err(`categories.${i}.labels`)}<p class="field-error" role="alert">{err(`categories.${i}.labels`)}</p>{/if}
        {#if err(`categories.${i}`)}<p class="field-error" role="alert">{err(`categories.${i}`)}</p>{/if}

        {#if addFor === i}
          <div class="add" data-testid="sc-add-form">
            <div class="add-grid">
              <div class="field">
                <div class="label-row"><label for="sc-{i}-new-name">{T.newName}</label><span class="count" class:over={lengthOf(addName) > limits.name[1]}>{lengthOf(addName)} / {limits.name[1]}</span></div>
                <input id="sc-{i}-new-name" type="text" autocomplete="off" bind:value={addName} onkeydown={(e) => addKey(e, i)} oninput={() => (addErrors = { ...addErrors, name: undefined })}
                  aria-invalid={addErrors.name ? 'true' : undefined} aria-describedby="sc-{i}-new-h" />
                {#if addErrors.name}<p class="field-error" role="alert">{addErrors.name}</p>{/if}
              </div>
              <div class="field">
                <div class="label-row"><label for="sc-{i}-new-description">{T.newDescription}</label><span class="count" class:over={lengthOf(addDescription) > limits.description[1]}>{lengthOf(addDescription)} / {limits.description[1]}</span></div>
                <input id="sc-{i}-new-description" type="text" autocomplete="off" bind:value={addDescription} onkeydown={(e) => addKey(e, i)} oninput={() => (addErrors = { ...addErrors, description: undefined })}
                  aria-invalid={addErrors.description ? 'true' : undefined} aria-describedby="sc-{i}-new-h" />
                {#if addErrors.description}<p class="field-error" role="alert">{addErrors.description}</p>{/if}
              </div>
            </div>
            <p class="hint will" data-testid="sc-add-address">{addSlug ? T.willBe(pathOf(c.slug, addSlug)) : T.newNote}</p>
            <div class="add-acts">
              <Button size="sm" variant="secondary" icon="plus" onclick={() => add(i)}>{T.add}</Button>
              <Button size="sm" variant="ghost" onclick={() => endAdd(i)}>{T.cancel}</Button>
              <span class="hint" id="sc-{i}-new-h">{T.addHint}</span>
            </div>
          </div>
        {:else}
          <div><Button size="sm" variant="secondary" icon="plus" id="sc-{i}-add" disabled={saving} onclick={() => startAdd(i)}>{T.addLabel}</Button></div>
        {/if}
      </div>
    </fieldset>
  {/each}
  {#if err('categories')}<p class="field-error" role="alert">{err('categories')}</p>{/if}

  {#if failure}
    <div class="notice" role="alert" data-testid="sc-failure">
      <p class="form-error">{failure.message}</p>
      {#if failure.kind === 'conflict'}<div><Button variant="secondary" icon="refresh-cw" onclick={useLive}>{T.useLive}</Button></div>{/if}
    </div>
  {/if}
  {#if stale}
    <div class="notice" role="alert">
      <p class="form-error">The change was published, but the new values could not be read.</p>
      <div><Button variant="secondary" icon="refresh-cw" onclick={reload}>Try again</Button></div>
    </div>
  {/if}

  <div class="actions">
    <Button variant="primary" disabled={saving || stale || dirty === 0 || Object.keys(problems).length > 0} onclick={save} data-testid="sc-save">{saving ? T.saving : T.save}</Button>
    <span class="muted" role="status" data-testid="sc-changes">{dirty ? T.changes(dirty) : T.noChanges}</span>
  </div>

  {#if result?.state === 'unchanged'}
    <p class="status" role="status">{T.unchanged}</p>
  {:else if result?.state === 'published'}
    {#if result.added.length}<p class="status" role="status" data-testid="sc-added">{T.added(result.added)}</p>{/if}
    {#key result.commit}
      <BuildStatus kind="site" commit={result.commit} title={T.title} url={SITE_ORIGIN} />
    {/key}
  {/if}
</section>

<style>
  .card h2 { margin: 0 0 0.5rem; font-size: 1.125rem; }
  .fixed { margin: 0.25rem 0 1.25rem; }
  .cat { border: 1px solid var(--t-hairline); border-radius: var(--radius); padding: 0.75rem 1.25rem 1.25rem; margin: 0 0 1.25rem; min-width: 0; }
  .cat legend { padding: 0 0.5rem; font-family: var(--font-display); font-size: 1.25rem; font-weight: 500; }
  .cat-where { margin: 0 0 1rem; }
  .where { display: inline-flex; flex-wrap: wrap; align-items: baseline; gap: 0.125rem 0.75rem; min-width: 0; font-size: var(--fs-small); font-weight: 400; }
  .path { color: var(--t-text-muted); overflow-wrap: anywhere; }
  /* a description is one or two sentences (200 characters at most): a short box, not the page-long one of the forms */
  .card textarea { min-height: 4.75rem; }
  .n { color: var(--t-text); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .n.quiet { color: var(--t-text-muted); }
  .labels { display: grid; gap: 0.5rem; }
  .labels .label { margin: 0; }
  .rows { list-style: none; margin: 0; padding: 0; border: 1px solid var(--t-hairline); border-radius: var(--radius-sm); }
  .row-wrap + .row-wrap { border-top: 1px solid var(--t-hairline); }
  .row {
    display: flex; align-items: center; gap: 0.625rem; width: 100%; min-height: 3.25rem; padding: 0.5rem 0.75rem; min-width: 0; border: 0; background: none;
    color: var(--t-text); font: inherit; text-align: left; border-radius: var(--radius-sm);
  }
  button.row { cursor: pointer; }
  button.row:hover { background: var(--t-hover); }
  button.row:focus-visible { outline-offset: -2px; }
  .chev { flex: none; display: grid; place-items: center; width: 1.25rem; color: var(--t-text-muted); }
  .what { flex: 1 1 auto; display: grid; gap: 0.125rem; min-width: 0; }
  .name { font-weight: 500; overflow-wrap: anywhere; }
  .desc { font-size: var(--fs-small); color: var(--t-text-muted); overflow-wrap: anywhere; }
  .tag { margin-left: 0.5rem; padding: 0.0625rem 0.5rem; border-radius: 999px; font-size: var(--fs-caption); font-weight: 500; white-space: nowrap; }
  .tag.new { color: var(--t-ok); background: var(--t-ok-bg); }
  .tag.changed { color: var(--t-warn); background: var(--t-warn-bg); }
  .edit { display: grid; padding: 0.5rem 1rem 0.5rem 2.625rem; }
  .edit .label { margin: 0.25rem 0 0.5rem; }
  .section { padding: 0.75rem 0 0; border-top: 1px solid var(--t-hairline); }
  .sec-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.125rem 0.75rem; margin: 0 0 0.5rem; }
  .row-error { margin: 0 0.75rem 0.5rem 2.625rem; }
  .add { display: grid; gap: 0.5rem; padding: 1rem; border: 1px dashed var(--t-border); border-radius: var(--radius-sm); min-width: 0; }
  .add-grid { display: grid; gap: 0 1rem; grid-template-columns: minmax(0, 1fr) minmax(0, 2fr); }
  .add .field { margin-bottom: 0.5rem; }
  .card > .status { margin: 0.875rem 0 0.75rem; }
  .will { overflow-wrap: anywhere; }
  .add-acts { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 0.75rem; }
  .muted { color: var(--t-text-muted); font-size: 0.875rem; }
  .notice { display: grid; gap: 0.5rem; margin-top: 1rem; }
  @media (prefers-reduced-motion: no-preference) {
    .chev { transition: transform var(--dur-fast) var(--ease); }
    .edit { animation: sc-in var(--dur-enter) var(--ease) backwards; }
  }
  .chev.turned { transform: rotate(90deg); }
  @keyframes sc-in { from { opacity: 0; transform: translateY(-4px); } }
  @media (max-width: 68rem) {
    .add-grid { grid-template-columns: minmax(0, 1fr); }
    .edit { padding-left: 1rem; }
    .row-error { margin-left: 1rem; }
  }
</style>
