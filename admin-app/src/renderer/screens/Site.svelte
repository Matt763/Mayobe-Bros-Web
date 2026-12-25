<script lang="ts">
  // Website settings (owner and admin; the server refuses everyone else too): the parts of site.config.json the team may change,
  // in four groups. A save is ONE commit on the site, made like a post's, and the build is followed here to Live. The newsletter
  // and counter switches (owner only) ask for the authenticator OTP first. A group that changed on the website after the form
  // was opened is shown with the live values (nothing is overwritten without a choice).
  import { onMount, onDestroy } from 'svelte';
  import { siteCms, safe } from '../lib/cms';
  import { SITE_ORIGIN } from '../lib/publish';
  import {
    GROUP_ORDER, SITE_SETTINGS_TEXT as T, DETAIL_FIELDS, SOCIAL_FIELDS, CONTACT_FIELDS, asSiteSettings, asSaved, saveFailure, changeCount, detailProblem,
    maintenanceProblems, confirmCover, coversMore, CONSTRUCTION_TEXT,
    type GroupName, type SiteSettings, type SaveFailure, type Saved,
  } from '../lib/siteSettings';
  import PageHeader from '../ui/PageHeader.svelte';
  import { guardUnsaved } from '../lib/unsaved';
  import Button from '../ui/Button.svelte';
  import Loader from '../ui/Loader.svelte';
  import BuildStatus from '../components/BuildStatus.svelte';
  import StepUpDialog from './StepUpDialog.svelte';
  import ConfirmDialog from './ConfirmDialog.svelte';
  import ConstructionForm from './ConstructionForm.svelte';
  import SitePictures from './SitePictures.svelte';
  import SiteCategories from './SiteCategories.svelte';
  import { asCategoriesGroup, CATEGORIES_TEXT, type CategoriesGroup } from '../lib/siteCategories';
  // This screen's calls stay with the website it was made on, also the ones made later (lib/cms.ts siteCms).
  const cms = siteCms();

  type Draft = Record<string, any>;
  let data = $state<SiteSettings | null>(null);
  let loading = $state(true);
  let loadError = $state('');
  let failedLoad: { only?: GroupName; sent?: Draft } = {}; // what the failed load was for: Try again asks for the same
  let active = $state<GroupName | 'pictures' | 'categories'>('details');
  // Categories and labels (content/categories.json): a form of its own (SiteCategories), made once the tab is first opened and
  // kept while other tabs are looked at, so what was typed there is not lost.
  let categories = $state<CategoriesGroup | null>(null);
  let categoriesOpened = $state(false);
  let categoriesDirty = $state(0);
  let drafts = $state<Partial<Record<GroupName, Draft>>>({});
  let revs = $state<Partial<Record<GroupName, string>>>({});
  let saving = $state<GroupName | null>(null);
  let failures = $state<Partial<Record<GroupName, SaveFailure>>>({});
  let results = $state<Partial<Record<GroupName, Saved>>>({});
  let stepFor = $state<GroupName | null>(null);
  let confirmFor = $state<GroupName | null>(null);
  let gone = false;
  onDestroy(() => {
    gone = true;
    data = null; // nothing stays behind on sign-out
    drafts = {};
  });

  const groups = $derived(GROUP_ORDER.filter((g) => data?.groups[g]));
  const dirty = (g: GroupName): number => (data?.groups[g] && drafts[g] ? changeCount(data.groups[g]!.values, drafts[g]!) : 0);
  const problems = (g: GroupName): boolean =>
    (g === 'details' && DETAIL_FIELDS.some((f) => dirty('details') > 0 && detailProblem(f.key, String(drafts.details?.[f.key] ?? '')) !== '')) ||
    (g === 'construction' && dirty('construction') > 0 && Object.keys(maintenanceProblems(drafts.construction?.maintenance ?? {})).length > 0);
  // turning the under-construction page ON covers real visitors within minutes: ask once first
  // (and also when it is on for some pages and now covers the whole website)
  const turnsOn = (g: GroupName): boolean => g === 'construction' && coversMore(data?.groups.construction?.values.maintenance, drafts.construction?.maintenance);
  function press(g: GroupName) {
    if (turnsOn(g)) confirmFor = g;
    else void save(g);
  }
  const err = (g: GroupName, key: string): string => failures[g]?.fields[key] ?? '';

  function take(s: SiteSettings, only?: GroupName, typed = false) {
    if (!only) data = s;
    else if (data) data = { ...data, groups: { ...data.groups, [only]: s.groups[only] }, options: s.options };
    for (const g of GROUP_ORDER) {
      const x = s.groups[g];
      if (!x || (only && g !== only)) continue;
      if (!typed) drafts[g] = structuredClone(x.values) as Draft;
      revs[g] = x.rev;
    }
    if (active !== 'pictures' && active !== 'categories' && !groups.includes(active) && GROUP_ORDER.find((g) => s.groups[g])) active = GROUP_ORDER.find((g) => s.groups[g])!;
  }

  /** `sent`: what was just saved. A group the person typed in while it was saving keeps that text, on the new revision. */
  async function load(only?: GroupName, sent?: Draft) {
    loading = !data;
    loadError = '';
    const r = await safe(() => cms.call('site.get'));
    if (gone) return;
    loading = false;
    const s = r.ok ? asSiteSettings(r.data) : null;
    if (!s) {
      loadError = r.ok ? T.loadFailed : saveFailure(r).message;
      failedLoad = { only, sent };
      return;
    }
    const typed = !!only && !!sent && JSON.stringify($state.snapshot(drafts[only])) !== JSON.stringify(sent);
    take(s, only, typed);
    if (!only) categories = asCategoriesGroup(r.data);
  }
  onMount(() => void load());
  onDestroy(guardUnsaved(() => groups.some((g) => dirty(g) > 0) || categoriesDirty > 0));

  async function save(g: GroupName) {
    if (saving || !data?.groups[g] || !drafts[g]) return;
    saving = g;
    failures[g] = undefined;
    results[g] = undefined;
    const values = $state.snapshot(drafts[g]) as Draft;
    const r = await safe(() => cms.call('site.put', { group: g }, { rev: revs[g]!, values }));
    if (gone) return;
    saving = null;
    if (!r.ok) {
      const f = saveFailure(r);
      failures[g] = f;
      if (f.kind === 'step_up') stepFor = g;
      return;
    }
    const s = asSaved(r.data);
    if (!s) {
      failures[g] = { kind: 'other', message: 'The answer could not be read.', fields: {} };
      return;
    }
    results[g] = s;
    await load(g, values); // the new values and revision of this group (the other groups' unsaved edits stay)
  }

  function useLive(g: GroupName) {
    const f = failures[g];
    if (!f?.live || !f.rev || !data?.groups[g]) return;
    data = { ...data, groups: { ...data.groups, [g]: { ...data.groups[g]!, values: structuredClone(f.live) as Record<string, unknown>, rev: f.rev } } };
    drafts[g] = structuredClone(f.live) as Draft;
    revs[g] = f.rev;
    failures[g] = undefined;
  }

  function confirmed() {
    const g = confirmFor;
    confirmFor = null;
    if (g) void save(g);
  }

  function stepDone() {
    const g = stepFor;
    stepFor = null;
    if (g) void save(g);
  }

  // the reading paths (Home page picks)
  function addPath() {
    const list = drafts.home!.homePaths as Draft[];
    if (list.length >= 6) return;
    list.push({ title: '', kicker: 'Start here', sub: '', category: data?.options.categories[0]?.slug ?? '', posts: ['', ''] });
  }
  const removePath = (i: number) => (drafts.home!.homePaths as Draft[]).length > 1 && (drafts.home!.homePaths as Draft[]).splice(i, 1);
  const addPost = (p: Draft) => p.posts.length < 4 && p.posts.push('');
  const removePost = (p: Draft, i: number) => p.posts.length > 2 && p.posts.splice(i, 1);
</script>

<div class="site-page">
  <PageHeader title={T.title} subtitle={T.subtitle} />

  {#if loading}
    <p class="line" role="status"><Loader label="Loading settings" size="sm" inline /></p>
  {:else if loadError && !data}
    <div class="fail" role="alert">
      <p class="line err">{loadError}</p>
      <div><Button variant="secondary" icon="refresh-cw" onclick={() => load()}>{T.retry}</Button></div>
    </div>
  {:else if data}
    {#if loadError}
      <div class="fail" role="alert">
        <p class="line err">{loadError}</p>
        <div><Button variant="secondary" icon="refresh-cw" onclick={() => load(failedLoad.only, failedLoad.sent)}>{T.retry}</Button></div>
      </div>
    {/if}
    <nav class="tabs" aria-label="Website settings">
      {#each groups as g (g)}
        <button type="button" class="tab" aria-current={active === g ? 'page' : undefined} onclick={() => (active = g)}>
          {T.tabs[g]}{#if dirty(g)}<span class="dot" title={T.changes(dirty(g))}></span><span class="visually-hidden"> ({T.changes(dirty(g))})</span>{/if}
        </button>
      {/each}
      {#if categories}
        <button type="button" class="tab" aria-current={active === 'categories' ? 'page' : undefined} onclick={() => { active = 'categories'; categoriesOpened = true; }} data-testid="tab-categories">
          {CATEGORIES_TEXT.tab}{#if categoriesDirty}<span class="dot" title={T.changes(categoriesDirty)}></span><span class="visually-hidden"> ({T.changes(categoriesDirty)})</span>{/if}
        </button>
      {/if}
      <button type="button" class="tab" aria-current={active === 'pictures' ? 'page' : undefined} onclick={() => (active = 'pictures')} data-testid="tab-pictures">Pictures</button>
    </nav>

    {#if categories && categoriesOpened}
      <div hidden={active !== 'categories'}><SiteCategories group={categories} onDirty={(n) => (categoriesDirty = n)} /></div>
    {/if}

    {#if active === 'pictures'}
      <SitePictures />
    {/if}

    {#each groups as g (g)}
      {#if active === g && drafts[g]}
        {@const d = drafts[g]!}
        {@const f = failures[g]}
        <section class="card" aria-labelledby="site-{g}-title" data-testid="site-{g}">
          <h2 id="site-{g}-title">{T.titleOf(g)}</h2>

          {#if g === 'details'}
            {#each DETAIL_FIELDS as fl (fl.key)}
              {@const value = String(d[fl.key] ?? '')}
              {@const problem = err(g, fl.key) || (dirty(g) ? detailProblem(fl.key, value) : '')}
              <div class="field">
                <div class="label-row">
                  <label for="site-details-{fl.key}">{fl.label}</label>
                  <span class="count" class:over={[...value].length > fl.max}>{[...value].length} / {fl.max}</span>
                </div>
                {#if fl.rows > 1}
                  <textarea id="site-details-{fl.key}" rows={fl.rows} bind:value={d[fl.key]} aria-invalid={problem ? 'true' : undefined}
                    aria-describedby="site-details-{fl.key}-h"></textarea>
                {:else}
                  <input id="site-details-{fl.key}" type="text" bind:value={d[fl.key]} aria-invalid={problem ? 'true' : undefined}
                    aria-describedby="site-details-{fl.key}-h" />
                {/if}
                <p class="hint" id="site-details-{fl.key}-h">{fl.help}</p>
                {#if problem}<p class="field-error">{problem}</p>{/if}
              </div>
            {/each}
          {:else if g === 'contact'}
            <h3>Social links</h3>
            <p class="hint">Leave a link empty to hide its icon. Links must start with https:// and be on the service's own address.</p>
            {#each SOCIAL_FIELDS as fl (fl.key)}
              <div class="field">
                <label for="site-social-{fl.key}">{fl.label}</label>
                <input id="site-social-{fl.key}" type="url" placeholder={fl.hint} bind:value={d.social[fl.key]} aria-invalid={err(g, `social.${fl.key}`) ? 'true' : undefined} />
                {#if err(g, `social.${fl.key}`)}<p class="field-error">{err(g, `social.${fl.key}`)}</p>{/if}
              </div>
            {/each}
            <h3>Contact emails</h3>
            <p class="hint">These addresses appear on the Contact page and in the policies.</p>
            {#each CONTACT_FIELDS as fl (fl.key)}
              <div class="field">
                <label for="site-contact-{fl.key}">{fl.label}</label>
                <input id="site-contact-{fl.key}" type="email" bind:value={d.contact[fl.key]} aria-invalid={err(g, `contact.${fl.key}`) ? 'true' : undefined} />
                {#if err(g, `contact.${fl.key}`)}<p class="field-error">{err(g, `contact.${fl.key}`)}</p>{/if}
              </div>
            {/each}
          {:else if g === 'construction'}
            <ConstructionForm m={d.maintenance} live={data.groups.construction?.values.maintenance?.enabled === true} options={data.options} errors={(k) => err(g, k)} typed={dirty(g) > 0} />
          {:else if g === 'home'}
            <div class="field narrow">
              <label for="site-home-recent">Recent posts on the home page</label>
              <input id="site-home-recent" type="number" min="3" max="12" step="1" bind:value={d.homeRecentCount} aria-invalid={err(g, 'homeRecentCount') ? 'true' : undefined} />
              {#if err(g, 'homeRecentCount')}<p class="field-error">{err(g, 'homeRecentCount')}</p>{/if}
            </div>
            <h3>Reading paths</h3>
            <p class="hint">Each path is a card on the home page with 2 to 4 articles. Only articles that are live can be chosen.</p>
            {#each d.homePaths as p, i (i)}
              <fieldset class="path">
                <legend>Path {i + 1}</legend>
                <div class="grid">
                  <div class="field">
                    <label for="site-path-{i}-title">Title</label>
                    <input id="site-path-{i}-title" type="text" bind:value={p.title} aria-invalid={err(g, `homePaths.${i}.title`) ? 'true' : undefined} />
                    {#if err(g, `homePaths.${i}.title`)}<p class="field-error">{err(g, `homePaths.${i}.title`)}</p>{/if}
                  </div>
                  <div class="field">
                    <label for="site-path-{i}-kicker">Small heading</label>
                    <input id="site-path-{i}-kicker" type="text" bind:value={p.kicker} aria-invalid={err(g, `homePaths.${i}.kicker`) ? 'true' : undefined} />
                    {#if err(g, `homePaths.${i}.kicker`)}<p class="field-error">{err(g, `homePaths.${i}.kicker`)}</p>{/if}
                  </div>
                </div>
                <div class="field">
                  <label for="site-path-{i}-sub">Line under the title</label>
                  <input id="site-path-{i}-sub" type="text" bind:value={p.sub} aria-invalid={err(g, `homePaths.${i}.sub`) ? 'true' : undefined} />
                  {#if err(g, `homePaths.${i}.sub`)}<p class="field-error">{err(g, `homePaths.${i}.sub`)}</p>{/if}
                </div>
                <div class="field">
                  <label for="site-path-{i}-cat">Category (sets the picture)</label>
                  <select id="site-path-{i}-cat" bind:value={p.category} aria-invalid={err(g, `homePaths.${i}.category`) ? 'true' : undefined}>
                    {#each data.options.categories as c (c.slug)}<option value={c.slug}>{c.name}</option>{/each}
                  </select>
                  {#if err(g, `homePaths.${i}.category`)}<p class="field-error">{err(g, `homePaths.${i}.category`)}</p>{/if}
                </div>
                {#each p.posts as _post, j (j)}
                  <div class="field post-row">
                    <label for="site-path-{i}-post-{j}">Article {j + 1}</label>
                    <div class="row">
                      <select id="site-path-{i}-post-{j}" bind:value={p.posts[j]}>
                        <option value="">Choose an article</option>
                        {#each data.options.posts as o (o.slug)}<option value={o.slug}>{o.title}</option>{/each}
                      </select>
                      <Button variant="secondary" disabled={p.posts.length <= 2} onclick={() => removePost(p, j)}>Remove</Button>
                    </div>
                  </div>
                {/each}
                {#if err(g, `homePaths.${i}.posts`)}<p class="field-error">{err(g, `homePaths.${i}.posts`)}</p>{/if}
                <div class="row">
                  <Button variant="secondary" disabled={p.posts.length >= 4} onclick={() => addPost(p)}>Add an article</Button>
                  <Button variant="secondary" disabled={d.homePaths.length <= 1} onclick={() => removePath(i)}>Remove this path</Button>
                </div>
              </fieldset>
            {/each}
            {#if err(g, 'homePaths')}<p class="field-error">{err(g, 'homePaths')}</p>{/if}
            <div><Button variant="secondary" disabled={d.homePaths.length >= 6} onclick={addPath}>Add a reading path</Button></div>
          {:else}
            <p class="hint">These change what visitors are told and what the site collects. Saving asks for your authenticator one-time password (OTP).</p>
            <div class="field">
              <label class="check"><input type="checkbox" checked={d.newsletterAction === 'api'} onchange={(e) => (d.newsletterAction = e.currentTarget.checked ? 'api' : '')} /> Newsletter sign-up</label>
              <p class="hint">On shows the footer sign-up form, the confirmation page and the newsletter lines in the Privacy and Cookie pages.</p>
              {#if err(g, 'newsletterAction')}<p class="field-error">{err(g, 'newsletterAction')}</p>{/if}
            </div>
            <div class="field">
              <label class="check"><input type="checkbox" bind:checked={d.stats.enabled} disabled={!data.options.commentsApi && !data.groups.switches?.values.stats?.enabled} /> Visit counter</label>
              <p class="hint">Counts page visits without cookies or addresses, and adds the counting sections to the Privacy and Cookie pages. {data.options.commentsApi ? '' : 'It needs the comments server address first.'}</p>
              {#if err(g, 'stats.enabled')}<p class="field-error">{err(g, 'stats.enabled')}</p>{/if}
            </div>
            <div class="field narrow">
              <label for="site-stats-consent">Who is counted</label>
              <select id="site-stats-consent" bind:value={d.stats.consent}>
                <option value="none">Everyone</option>
                <option value="accept">Only readers who pressed Accept</option>
              </select>
              {#if err(g, 'stats.consent')}<p class="field-error">{err(g, 'stats.consent')}</p>{/if}
            </div>
            <div class="field narrow">
              <label for="site-stats-budget">Counter's share of the daily request allowance</label>
              <input id="site-stats-budget" type="number" min="1000" max="100000" step="1000" bind:value={d.stats.budget} aria-invalid={err(g, 'stats.budget') ? 'true' : undefined} />
              {#if err(g, 'stats.budget')}<p class="field-error">{err(g, 'stats.budget')}</p>{/if}
            </div>
          {/if}

          {#if f}
            <div class="notice" role="alert" data-testid="site-failure">
              <p class="form-error">{f.message}</p>
              {#if f.kind === 'conflict'}<div><Button variant="secondary" icon="refresh-cw" onclick={() => useLive(g)}>{T.useLive}</Button></div>{/if}
            </div>
          {/if}

          <div class="actions">
            <Button variant="primary" disabled={saving !== null || dirty(g) === 0 || problems(g)} onclick={() => press(g)}>{saving === g ? T.saving : T.save}</Button>
            <span class="muted" role="status">{dirty(g) ? T.changes(dirty(g)) : T.noChanges}</span>
          </div>

          {#if results[g]?.state === 'unchanged'}
            <p class="status" role="status">{T.unchanged}</p>
          {:else if results[g]?.state === 'published'}
            {#key results[g]!.state === 'published' ? (results[g] as { commit: string }).commit : ''}
              <BuildStatus kind="site" commit={(results[g] as { commit: string }).commit} title={T.titleOf(g)} url={SITE_ORIGIN} />
            {/key}
          {/if}
        </section>
      {/if}
    {/each}
  {/if}
</div>

{#if confirmFor}
  <ConfirmDialog title={CONSTRUCTION_TEXT.confirmTitle}
    text={data && drafts.construction ? confirmCover(drafts.construction.maintenance, data.options) : CONSTRUCTION_TEXT.confirmSite}
    confirmLabel={CONSTRUCTION_TEXT.confirmButton} onConfirm={confirmed} onCancel={() => (confirmFor = null)} />
{/if}

{#if stepFor}
  <StepUpDialog onDone={stepDone} onCancel={() => (stepFor = null)} />
{/if}

<style>
  .site-page { display: grid; gap: 1.25rem; max-width: 56rem; }
  .site-page > :global(.ph) { margin-bottom: 0; }
  .tabs { display: flex; flex-wrap: wrap; gap: 0.5rem; }
  .tab {
    display: inline-flex; align-items: center; gap: 0.5rem; min-height: 2.5rem; padding: 0.5rem 1rem; border-radius: var(--radius-sm);
    border: 1px solid var(--t-border); background: var(--t-surface-strong); color: var(--t-text); font: inherit; font-weight: 500; cursor: pointer;
  }
  .tab[aria-current='page'] { background: var(--t-accent-fill); color: var(--t-accent-text); border-color: transparent; }
  .dot { width: 0.5rem; height: 0.5rem; border-radius: 50%; background: currentColor; }
  .card h2 { margin: 0 0 1rem; font-size: 1.125rem; }
  .card h3 { margin: 1.25rem 0 0.25rem; font-size: 0.9375rem; }
  .narrow { max-width: 22rem; }
  .grid { display: grid; gap: 0 1rem; grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr)); }
  .path { border: 1px solid var(--t-border); border-radius: var(--radius); padding: 1rem; margin: 0 0 1rem; display: grid; gap: 0.25rem; }
  .path legend { padding: 0 0.5rem; font-weight: 500; }
  .row { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; }
  .row select { flex: 1 1 14rem; min-width: 0; }
  .muted { color: var(--t-text-muted); font-size: 0.875rem; }
  .line { margin: 0; display: flex; align-items: center; gap: 0.5rem; font-weight: 500; }
  .line.err { color: var(--err); }
  .fail { display: grid; gap: 0.5rem; }
  .notice { display: grid; gap: 0.5rem; margin-top: 1rem; }
</style>
