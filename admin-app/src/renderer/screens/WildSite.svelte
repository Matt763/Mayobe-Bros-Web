<script lang="ts">
  // The settings of a website of the "wildlife" kind (owner and admin; the server refuses everyone else and the menu does not
  // offer it): its details, social links, the home page's lists, the hero slides, the videos, and the categories with their
  // labels. One tab per group; a save is ONE commit on that website and its build is followed here. A group that changed on
  // the website after the form was opened is not overwritten: the person takes the website's values first.
  // Slides and videos are made by the website's own tools: here they are put in order and worded, never added.
  import { onMount, onDestroy, tick } from 'svelte';
  import { siteCms, safe } from '../lib/cms';
  import { siteNow } from '../lib/sites';
  import { saveFailure, type SaveFailure } from '../lib/siteSettings';
  import {
    WILD_GROUPS, WILD_TEXT as T, DETAIL_RULES, SLIDE_RULES, CTA_LABEL_RULE, VIDEO_RULES, CATEGORY_RULES, SPOTLIGHT_MAX, POPULAR_MAX, RATING_TEXT,
    asWildSettings, asWildSaved, wildChanges, wildProblems, countOf, lengthRating, searchPreview, postPath, postTitle, moved, videoSections, moveVideo,
    canRemoveVideo, canFeature, featureVideo, providerName, labelProblem, tidyLabel,
    type WildGroup, type WildSettings, type WildSaved, type TextRule, type RatedField, type Rating, type Video, type PostOption,
  } from '../lib/wildSite';
  import PageHeader from '../ui/PageHeader.svelte';
  import { guardUnsaved } from '../lib/unsaved';
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';
  import type { IconName } from '../ui/icons';
  import Loader from '../ui/Loader.svelte';
  import BuildStatus from '../components/BuildStatus.svelte';
  import PostCombo from '../components/PostCombo.svelte';
  import ConfirmDialog from './ConfirmDialog.svelte';
  // This screen's calls stay with the website it was made on, also the ones made later (lib/cms.ts siteCms).
  const cms = siteCms();
  const site = siteNow();
  const origin = site?.origin ?? '';

  type Draft = Record<string, any>;
  let data = $state<WildSettings | null>(null);
  let loading = $state(true);
  let loadError = $state('');
  let failedLoad: { only?: WildGroup; sent?: Draft } = {}; // what the failed load was for: Try again asks for the same
  let active = $state<WildGroup>('details');
  let drafts = $state<Partial<Record<WildGroup, Draft>>>({});
  let revs = $state<Partial<Record<WildGroup, string>>>({});
  let saving = $state<WildGroup | null>(null);
  let failures = $state<Partial<Record<WildGroup, SaveFailure>>>({});
  let results = $state<Partial<Record<WildGroup, WildSaved>>>({});
  let openSlide = $state<string | null>(null);
  let openVideo = $state<string | null>(null);
  let askRemove = $state<Video | null>(null);
  let labelFor = $state<number | null>(null);
  let labelText = $state('');
  let labelError = $state('');
  let gone = false;
  onDestroy(() => {
    gone = true;
    data = null; // nothing stays behind on sign-out
    drafts = {};
  });

  const CTA_RULE: TextRule = { ...CTA_LABEL_RULE, key: 'label' };
  const RATE_ICON: Record<Rating, IconName> = { short: 'circle-alert', good: 'circle-check', long: 'circle-alert', over: 'circle-x' };
  const groups = $derived(WILD_GROUPS.filter((g) => data?.groups[g]));
  const dirty = (g: WildGroup): number => (data?.groups[g] && drafts[g] ? wildChanges(g, data.groups[g]!.values as never, drafts[g] as never) : 0);
  const problems = (g: WildGroup): Record<string, string> => (data?.groups[g] && drafts[g] ? wildProblems(g, data.groups[g]!.values as never, drafts[g] as never) : {});
  // what the server said about a field first, then what the form itself can tell
  const err = (g: WildGroup, key: string): string => failures[g]?.fields[key] ?? problems(g)[key] ?? '';

  function take(s: WildSettings, only?: WildGroup, typed = false) {
    if (!only) data = s;
    else if (data) data = { ...data, groups: { ...data.groups, [only]: s.groups[only] }, options: s.options };
    for (const g of WILD_GROUPS) {
      const x = s.groups[g];
      if (!x || (only && g !== only)) continue;
      if (!typed) drafts[g] = structuredClone(x.values) as Draft;
      revs[g] = x.rev;
    }
    if (!s.groups[active]) active = WILD_GROUPS.find((g) => s.groups[g]) ?? 'details';
  }

  /** `sent`: what was just saved. A group the person typed in while it was saving keeps that text, on the new revision. */
  async function load(only?: WildGroup, sent?: Draft) {
    loading = !data;
    loadError = '';
    const r = await safe(() => cms.call('site.get'));
    if (gone) return;
    loading = false;
    const s = r.ok ? asWildSettings(r.data) : null;
    if (!s) {
      loadError = r.ok ? T.loadFailed : saveFailure(r).message;
      failedLoad = { only, sent };
      return;
    }
    const typed = !!only && !!sent && JSON.stringify($state.snapshot(drafts[only])) !== JSON.stringify(sent);
    take(s, only, typed);
  }
  onMount(() => void load());
  onDestroy(guardUnsaved(() => groups.some((g) => dirty(g) > 0)));

  async function save(g: WildGroup) {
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
      failures[g] = f.kind === 'conflict' ? { ...f, message: T.conflict } : f;
      return;
    }
    const s = asWildSaved(r.data);
    if (!s) {
      failures[g] = { kind: 'other', message: 'The answer could not be read.', fields: {} };
      return;
    }
    results[g] = s;
    await load(g, values); // the new values and revision of this group (the other groups' unsaved edits stay)
  }

  /** The website's values of this group as they are now (asked again: the lists beside them may have changed too). */
  async function useLive(g: WildGroup) {
    failures[g] = undefined;
    await load(g);
  }

  function discard(g: WildGroup) {
    const x = data?.groups[g];
    if (!x) return;
    drafts[g] = structuredClone($state.snapshot(x.values)) as Draft;
    failures[g] = undefined;
    labelFor = null;
  }

  /** A new order or a removed row: the server's messages named rows by their place, so they no longer fit. */
  const reordered = (g: WildGroup) => (failures[g] = undefined);

  // ---------- the home page's lists ----------
  function pickPost(key: 'spotlightSpecies' | 'popularPosts', p: PostOption) {
    const d = drafts.home!;
    if (!d[key].includes(p.slug)) d[key] = [...d[key], p.slug];
  }

  // ---------- videos ----------
  function removeVideo() {
    const v = askRemove;
    askRemove = null;
    if (!v || !drafts.videos) return;
    drafts.videos.videos = (drafts.videos.videos as Video[]).filter((x) => x.id !== v.id);
    if (openVideo === v.id) openVideo = null;
    reordered('videos');
  }

  // ---------- labels ----------
  async function startLabel(i: number) {
    labelFor = i;
    labelText = '';
    labelError = '';
    await tick();
    document.getElementById(`ws-cat-${i}-newlabel`)?.focus();
  }
  async function endLabel(i: number) {
    labelFor = null;
    labelError = '';
    await tick();
    document.getElementById(`ws-cat-${i}-add`)?.focus();
  }
  function addLabel(i: number) {
    const cats = drafts.categories!.categories as { labels: { name: string; slug?: string }[] }[];
    const elsewhere = cats.reduce((n, c, j) => n + (j === i ? 0 : c.labels.filter((l) => !l.slug).length), 0);
    labelError = labelProblem(labelText, cats[i].labels, elsewhere);
    if (labelError) return;
    cats[i].labels = [...cats[i].labels, { name: tidyLabel(labelText) }];
    labelText = ''; // the box stays open for the next one
  }
  function labelKey(e: KeyboardEvent, i: number) {
    if (e.key === 'Enter') {
      e.preventDefault();
      addLabel(i);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      void endLabel(i);
    }
  }
</script>

{#snippet field(id: string, rule: TextRule, obj: Draft, problem: string, rated: RatedField | null)}
  {@const value = String(obj[rule.key] ?? '')}
  {@const n = countOf(value)}
  <div class="field">
    <div class="label-row">
      <label for={id}>{rule.label}</label>
      <span class="meter">
        {#if rated}
          {@const rate = lengthRating(rated, n)}
          <span class="rate {rate}" data-testid="{id}-rate"><Icon name={RATE_ICON[rate]} size={14} />{RATING_TEXT[rate]}</span>
        {/if}
        <span class="count" class:over={n > rule.max}>{n} / {rule.max}</span>
      </span>
    </div>
    {#if rule.rows > 1}
      <textarea {id} rows={rule.rows} value={value} oninput={(e) => (obj[rule.key] = e.currentTarget.value)} aria-invalid={problem ? 'true' : undefined}
        aria-describedby={problem ? `${id}-e` : rule.help ? `${id}-h` : undefined}></textarea>
    {:else}
      <input {id} type="text" value={value} oninput={(e) => (obj[rule.key] = e.currentTarget.value)} aria-invalid={problem ? 'true' : undefined}
        aria-describedby={problem ? `${id}-e` : rule.help ? `${id}-h` : undefined} />
    {/if}
    {#if rule.help}<p class="hint" id="{id}-h">{rule.help}</p>{/if}
    {#if problem}<p class="field-error" id="{id}-e">{problem}</p>{/if}
  </div>
{/snippet}

{#snippet picks(key: 'spotlightSpecies' | 'popularPosts', max: number, title: string, hint: string)}
  {@const d = drafts.home!}
  {@const chosen = d[key] as string[]}
  <section class="block" aria-labelledby="ws-{key}-t" data-testid="ws-{key}">
    <div class="block-head">
      <h3 id="ws-{key}-t">{title}</h3>
      <span class="count" class:over={chosen.length > max}>{chosen.length} / {max}</span>
    </div>
    <p class="hint">{hint}</p>
    {#if chosen.length}
      <ol class="rows">
        {#each chosen as slug, i (slug)}
          {@const name = postTitle(data!.options.posts, slug)}
          <li class="row">
            <span class="pos" aria-hidden="true">{i + 1}</span>
            <span class="what"><span class="name">{name}</span><span class="sub">{slug}</span></span>
            <span class="acts">
              <Button size="sm" variant="ghost" icon="arrow-up" disabled={i === 0} aria-label="Move {name} up" onclick={() => (d[key] = moved(chosen, i, -1))} />
              <Button size="sm" variant="ghost" icon="arrow-down" disabled={i === chosen.length - 1} aria-label="Move {name} down" onclick={() => (d[key] = moved(chosen, i, 1))} />
              <Button size="sm" variant="ghost" icon="x" aria-label="Remove {name}" onclick={() => (d[key] = chosen.filter((s) => s !== slug))} />
            </span>
          </li>
        {/each}
      </ol>
    {/if}
    <PostCombo id="ws-{key}-find" label={T.findPost} posts={data!.options.posts} exclude={chosen} disabled={chosen.length >= max} onPick={(p) => pickPost(key, p)} />
    {#if chosen.length >= max}<p class="hint">{T.full(max)}</p>{/if}
    {#if err('home', key)}<p class="field-error" role="alert">{err('home', key)}</p>{/if}
  </section>
{/snippet}

<div class="wsite" data-testid="wild-site">
  <PageHeader title={T.title} subtitle={T.subtitle(site?.name ?? 'the website')} />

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
        <button type="button" class="tab" aria-current={active === g ? 'page' : undefined} onclick={() => (active = g)} data-testid="ws-tab-{g}">
          {T.tabs[g]}{#if dirty(g)}<span class="dot" title={T.changes(dirty(g))}></span><span class="visually-hidden"> ({T.changes(dirty(g))})</span>{/if}
        </button>
      {/each}
    </nav>

    {#each groups as g (g)}
      {#if active === g && drafts[g]}
        {@const d = drafts[g]!}
        {@const f = failures[g]}
        <section class="card" aria-labelledby="ws-{g}-title" data-testid="ws-{g}">
          <h2 id="ws-{g}-title">{T.tabs[g]}</h2>

          {#if g === 'details'}
            {#each DETAIL_RULES as rule (rule.key)}
              {@render field(`ws-details-${rule.key}`, rule, d, err(g, rule.key), null)}
            {/each}
          {:else if g === 'social'}
            <p class="hint lead-hint">{T.socialHint}</p>
            {#each d.social as link, i (link.name)}
              <div class="field">
                <label for="ws-social-{i}">{link.name}</label>
                <input id="ws-social-{i}" type="url" spellcheck="false" autocomplete="off" bind:value={link.href} aria-invalid={err(g, `social.${i}.href`) ? 'true' : undefined} />
                {#if err(g, `social.${i}.href`) || err(g, `social.${i}.name`)}<p class="field-error">{err(g, `social.${i}.href`) || err(g, `social.${i}.name`)}</p>{/if}
              </div>
            {/each}
            {#if err(g, 'social')}<p class="field-error" role="alert">{err(g, 'social')}</p>{/if}
          {:else if g === 'home'}
            {@render picks('spotlightSpecies', SPOTLIGHT_MAX, T.spotlight, T.spotlightHint)}
            {@render picks('popularPosts', POPULAR_MAX, T.popular, T.popularHint)}
          {:else if g === 'slides'}
            <p class="hint lead-hint">{T.slidesHint}</p>
            <ol class="rows" data-testid="ws-slide-list">
              {#each d.slides as s, i (s.id)}
                {@const image = data.options.slides.find((x) => x.id === s.id)?.image ?? ''}
                {@const name = s.title || s.id}
                <li class="row-wrap" data-testid="ws-slide-{s.id}">
                  <div class="row">
                    <span class="pos" aria-hidden="true">{i + 1}</span>
                    <span class="thumb" title="Picture: {image || s.id}"><Icon name="image" size={16} /><span class="thumb-name">{image || s.id}</span></span>
                    <span class="what"><span class="name">{name}</span>{#if s.kicker}<span class="sub">{s.kicker}</span>{/if}</span>
                    <span class="acts">
                      <Button size="sm" variant="ghost" icon="arrow-up" disabled={i === 0} aria-label="Move {name} up" onclick={() => { d.slides = moved(d.slides, i, -1); reordered(g); }} />
                      <Button size="sm" variant="ghost" icon="arrow-down" disabled={i === d.slides.length - 1} aria-label="Move {name} down" onclick={() => { d.slides = moved(d.slides, i, 1); reordered(g); }} />
                      <Button size="sm" variant="ghost" icon="pencil" aria-expanded={openSlide === s.id} aria-controls="ws-slide-{s.id}-form" aria-label="Edit {name}"
                        onclick={() => (openSlide = openSlide === s.id ? null : s.id)}>Edit</Button>
                    </span>
                  </div>
                  {#if openSlide === s.id}
                    <div class="edit" id="ws-slide-{s.id}-form">
                      {#each SLIDE_RULES as rule (rule.key)}
                        {@render field(`ws-slide-${s.id}-${rule.key}`, rule, s, err(g, `slides.${i}.${rule.key}`), null)}
                      {/each}
                      <div class="grid">
                        {@render field(`ws-slide-${s.id}-cta-label`, CTA_RULE, s.cta, err(g, `slides.${i}.cta.label`), null)}
                        <div class="field">
                          <div class="label-row"><label for="ws-slide-{s.id}-cta-href">Button address</label></div>
                          <input id="ws-slide-{s.id}-cta-href" type="text" spellcheck="false" autocomplete="off" bind:value={s.cta.href} aria-invalid={err(g, `slides.${i}.cta.href`) ? 'true' : undefined} />
                          {#if err(g, `slides.${i}.cta.href`)}<p class="field-error">{err(g, `slides.${i}.cta.href`)}</p>{/if}
                        </div>
                      </div>
                      <PostCombo id="ws-slide-{s.id}-post" label={T.pickPost} posts={data.options.posts.filter((p) => p.category)}
                        onPick={(p) => (s.cta.href = postPath(p) ?? s.cta.href)} />
                    </div>
                  {/if}
                </li>
              {/each}
            </ol>
            {#if err(g, 'slides')}<p class="field-error" role="alert">{err(g, 'slides')}</p>{/if}
          {:else if g === 'videos'}
            <p class="hint lead-hint">{T.videosHint}</p>
            {#each videoSections(d.videos, data.options) as sec (sec.section)}
              <section class="block" aria-labelledby="ws-videos-{sec.section}" data-testid="ws-videos-{sec.section}">
                <div class="block-head"><h3 id="ws-videos-{sec.section}">{sec.name}</h3><span class="count">{sec.videos.length}</span></div>
                <ol class="rows">
                  {#each sec.videos as v, j (v.id)}
                    {@const i = d.videos.findIndex((x: Video) => x.id === v.id)}
                    {@const name = v.title || v.id}
                    {@const last = !canRemoveVideo(d.videos, v.id, data.options)}
                    <li class="row-wrap" data-testid="ws-video-{v.id}">
                      <div class="row">
                        <span class="pos" aria-hidden="true">{j + 1}</span>
                        <span class="what">
                          <span class="name">{name}</span>
                          <span class="chips">
                            <span class="chip">{providerName(data.options.videos.find((x) => x.id === v.id)?.provider ?? '')}</span>
                            {#if v.featured}<span class="chip gold"><Icon name="crown" size={13} />Featured</span>{/if}
                          </span>
                        </span>
                        <span class="acts">
                          <Button size="sm" variant="ghost" icon="arrow-up" disabled={j === 0} aria-label="Move {name} up" onclick={() => { d.videos = moveVideo(d.videos, v.id, -1, data!.options); reordered(g); }} />
                          <Button size="sm" variant="ghost" icon="arrow-down" disabled={j === sec.videos.length - 1} aria-label="Move {name} down" onclick={() => { d.videos = moveVideo(d.videos, v.id, 1, data!.options); reordered(g); }} />
                          <Button size="sm" variant="ghost" icon="pencil" aria-expanded={openVideo === v.id} aria-controls="ws-video-{v.id}-form" aria-label="Edit {name}"
                            onclick={() => (openVideo = openVideo === v.id ? null : v.id)}>Edit</Button>
                          <Button size="sm" variant="ghost" icon="trash-2" disabled={last} title={last ? T.lastOfSection : undefined} aria-label="Remove {name}" onclick={() => (askRemove = v)} />
                        </span>
                      </div>
                      {#if openVideo === v.id}
                        <div class="edit" id="ws-video-{v.id}-form">
                          {#each VIDEO_RULES as rule (rule.key)}
                            {@render field(`ws-video-${v.id}-${rule.key}`, rule, d.videos[i], err(g, `videos.${i}.${rule.key}`), null)}
                          {/each}
                          {#if canFeature(v.id, data.options)}
                            <label class="check"><input type="checkbox" checked={v.featured} onchange={(e) => (d.videos = featureVideo(d.videos, v.id, e.currentTarget.checked))} /><span>Featured (one documentary at a time)</span></label>
                          {/if}
                          {#if err(g, `videos.${i}.featured`) || err(g, `videos.${i}.id`)}<p class="field-error">{err(g, `videos.${i}.featured`) || err(g, `videos.${i}.id`)}</p>{/if}
                        </div>
                      {/if}
                    </li>
                  {/each}
                </ol>
              </section>
            {/each}
            {#if err(g, 'videos')}<p class="field-error" role="alert">{err(g, 'videos')}</p>{/if}
          {:else}
            <p class="hint lead-hint">{T.categoriesHint}</p>
            {#each d.categories as c, i (c.slug)}
              {@const name = data.options.categories.find((x) => x.slug === c.slug)?.name ?? c.slug}
              {@const pv = searchPreview(c, origin)}
              <fieldset class="cat" data-testid="ws-cat-{c.slug}">
                <legend>{name}</legend>
                {#each CATEGORY_RULES as rule (rule.key)}
                  {@render field(`ws-cat-${c.slug}-${rule.key}`, rule, c, err(g, `categories.${i}.${rule.key}`), rule.key === 'keywords' ? null : (rule.key as RatedField))}
                {/each}
                <div class="serp" aria-label="{T.preview}: {name}" role="group">
                  <p class="serp-cap">{T.preview}</p>
                  <p class="serp-url">{pv.address}</p>
                  <p class="serp-title">{pv.title}</p>
                  <p class="serp-desc">{pv.description}</p>
                </div>
                <div class="labels">
                  <p class="label" id="ws-cat-{i}-labels">Labels</p>
                  <ul class="chips" aria-labelledby="ws-cat-{i}-labels">
                    {#each c.labels as l (l.slug || `new:${l.name}`)}
                      <li class="chip" class:fresh={!l.slug}>
                        {l.name}{#if !l.slug}<span class="tag-new">{T.newLabel}</span>
                          <button type="button" class="chip-x" aria-label="Remove the new label {l.name}" onclick={() => (c.labels = c.labels.filter((x: { name: string; slug?: string }) => x !== l))}><Icon name="x" size={13} /></button>{/if}
                      </li>
                    {:else}
                      <li class="none">No labels.</li>
                    {/each}
                  </ul>
                  {#if labelFor === i}
                    <div class="add-label">
                      <label class="visually-hidden" for="ws-cat-{i}-newlabel">New label for {name}</label>
                      <input id="ws-cat-{i}-newlabel" type="text" maxlength="60" placeholder="Label name" bind:value={labelText} onkeydown={(e) => labelKey(e, i)} oninput={() => (labelError = '')}
                        aria-invalid={labelError ? 'true' : undefined} aria-describedby="ws-cat-{i}-lh" />
                      <Button size="sm" variant="secondary" onclick={() => addLabel(i)}>Add</Button>
                      <Button size="sm" variant="ghost" onclick={() => endLabel(i)}>Done</Button>
                    </div>
                    <p class="hint" id="ws-cat-{i}-lh">{T.labelHint}</p>
                    {#if labelError}<p class="field-error" role="alert">{labelError}</p>{/if}
                  {:else}
                    <div><Button size="sm" variant="secondary" icon="plus" id="ws-cat-{i}-add" onclick={() => startLabel(i)}>{T.addLabel}</Button></div>
                  {/if}
                  {#if err(g, `categories.${i}.labels`)}<p class="field-error" role="alert">{err(g, `categories.${i}.labels`)}</p>{/if}
                  {#each c.labels as _l, j (j)}
                    {#if failures[g]?.fields[`categories.${i}.labels.${j}`]}<p class="field-error" role="alert">{c.labels[j].name}: {failures[g]!.fields[`categories.${i}.labels.${j}`]}</p>{/if}
                  {/each}
                </div>
              </fieldset>
            {/each}
            {#if err(g, 'categories')}<p class="field-error" role="alert">{err(g, 'categories')}</p>{/if}
          {/if}

          {#if f}
            <div class="notice" role="alert" data-testid="ws-failure">
              <p class="form-error">{f.message}</p>
              {#if f.fields.form}<p class="form-error">{f.fields.form}</p>{/if}
              {#if f.kind === 'conflict'}<div><Button variant="secondary" icon="refresh-cw" onclick={() => useLive(g)}>{T.useLive}</Button></div>{/if}
            </div>
          {/if}

          <div class="actions">
            <Button variant="primary" disabled={saving !== null || dirty(g) === 0 || Object.keys(problems(g)).length > 0} onclick={() => save(g)} data-testid="ws-save">{saving === g ? T.saving : T.save}</Button>
            {#if dirty(g)}<Button variant="ghost" disabled={saving !== null} onclick={() => discard(g)}>{T.discard}</Button>{/if}
            <span class="muted" role="status" data-testid="ws-changes">{dirty(g) ? T.changes(dirty(g)) : T.noChanges}</span>
          </div>

          {#if results[g]?.state === 'unchanged'}
            <p class="status" role="status">{T.unchanged}</p>
          {:else if results[g]?.state === 'published'}
            {#key (results[g] as { commit: string }).commit}
              <BuildStatus kind="site" commit={(results[g] as { commit: string }).commit} title={T.tabs[g]} url={origin || null} />
            {/key}
          {/if}
        </section>
      {/if}
    {/each}
  {/if}
</div>

{#if askRemove}
  <ConfirmDialog title={T.removeVideoTitle(askRemove.title || askRemove.id)} text={T.removeVideoText} confirmLabel="Delete" onConfirm={removeVideo} onCancel={() => (askRemove = null)} />
{/if}

<style>
  .wsite { display: grid; gap: 1.25rem; max-width: 56rem; }
  .wsite > :global(.ph) { margin-bottom: 0; }
  .tabs { display: flex; flex-wrap: wrap; gap: 0.5rem; }
  .tab {
    display: inline-flex; align-items: center; gap: 0.5rem; min-height: 2.5rem; padding: 0.5rem 1rem; border-radius: var(--radius-sm);
    border: 1px solid var(--t-border); background: var(--t-surface-strong); color: var(--t-text); font: inherit; font-weight: 500; cursor: pointer;
  }
  .tab[aria-current='page'] { background: var(--t-accent-fill); color: var(--t-accent-text); border-color: transparent; }
  .dot { width: 0.5rem; height: 0.5rem; border-radius: 50%; background: currentColor; }
  .card h2 { margin: 0 0 1rem; font-size: 1.125rem; }
  .card h3 { margin: 0; font-size: var(--fs-body); font-weight: 600; }
  .card textarea { min-height: 0; }
  .lead-hint { margin-bottom: 1rem; }
  .meter { display: inline-flex; align-items: center; gap: 0.5rem; }
  .rate { display: inline-flex; align-items: center; gap: 0.25rem; padding: 0.0625rem 0.5rem; border-radius: 999px; font-size: var(--fs-caption); font-weight: 500; white-space: nowrap; }
  .rate.good { color: var(--t-ok); background: var(--t-ok-bg); }
  .rate.short, .rate.long { color: var(--t-warn); background: var(--t-warn-bg); }
  .rate.over { color: var(--t-danger); background: var(--t-danger-bg); }
  .block { display: grid; gap: 0.5rem; margin-bottom: 1.5rem; }
  .block-head { display: flex; align-items: baseline; justify-content: space-between; gap: 1rem; }
  .rows { list-style: none; margin: 0; padding: 0; border: 1px solid var(--t-hairline); border-radius: var(--radius-sm); }
  .rows > li + li { border-top: 1px solid var(--t-hairline); }
  .row { display: flex; align-items: center; gap: 0.75rem; min-height: 3.25rem; padding: 0.375rem 0.5rem 0.375rem 0.875rem; min-width: 0; }
  .pos { flex: none; width: 1.5rem; font-family: var(--font-display); font-size: 1.125rem; color: var(--t-text-muted); font-variant-numeric: tabular-nums; text-align: center; }
  .what { flex: 1 1 auto; display: grid; gap: 0.125rem; min-width: 0; }
  .name { font-weight: 500; overflow-wrap: anywhere; }
  .sub { font-size: var(--fs-small); color: var(--t-text-muted); overflow-wrap: anywhere; }
  .acts { flex: none; display: inline-flex; align-items: center; gap: 0.125rem; }
  .acts :global(.ui-btn) { min-height: 2.5rem; min-width: 2.5rem; }
  .thumb {
    flex: none; display: inline-flex; align-items: center; gap: 0.375rem; width: 7.5rem; height: 2.5rem; padding: 0 0.625rem; border-radius: var(--radius-sm);
    background: var(--t-hover); color: var(--t-text-muted); font-size: var(--fs-small);
  }
  .thumb-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .edit { display: grid; padding: 0.5rem 1rem 1rem 3rem; }
  .grid { display: grid; gap: 0 1rem; grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr)); }
  .chips { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; margin: 0; padding: 0; list-style: none; }
  .chip {
    display: inline-flex; align-items: center; gap: 0.25rem; padding: 0.125rem 0.5rem; border-radius: 999px; font-size: var(--fs-small); font-weight: 500;
    color: var(--t-text-muted); border: 1px solid var(--t-hairline); background: var(--t-surface-strong);
  }
  .chip.gold { color: var(--t-warn); background: var(--t-warn-bg); border-color: transparent; }
  .chip.fresh { color: var(--t-text); border-color: var(--t-border); }
  .tag-new { color: var(--t-ok); font-size: var(--fs-caption); }
  .chip-x { display: grid; place-items: center; width: 1.5rem; height: 1.5rem; margin-right: -0.375rem; border: 0; border-radius: 50%; background: none; color: inherit; cursor: pointer; }
  .chip-x:hover { background: var(--t-hover); }
  .none { color: var(--t-text-muted); font-size: var(--fs-small); }
  .check { display: flex; align-items: center; gap: 0.625rem; min-height: 2.5rem; cursor: pointer; }
  .check input { width: 1.125rem; height: 1.125rem; min-height: 0; accent-color: var(--t-accent); }
  .cat { border: 1px solid var(--t-hairline); border-radius: var(--radius); padding: 1rem 1.25rem 1.25rem; margin: 0 0 1.25rem; min-width: 0; }
  .cat legend { padding: 0 0.5rem; font-family: var(--font-display); font-size: 1.25rem; font-weight: 500; }
  .serp { display: grid; gap: 0.125rem; padding: 0.875rem 1rem; margin-bottom: 1rem; border-radius: var(--radius-sm); background: var(--t-surface-strong); border: 1px solid var(--t-hairline); min-width: 0; }
  .serp p { margin: 0; overflow-wrap: anywhere; }
  .serp-cap { font-size: var(--fs-caption); color: var(--t-text-muted); margin-bottom: 0.25rem; }
  .serp-url { font-size: var(--fs-small); color: var(--t-text-muted); }
  .serp-title { font-size: 1.125rem; line-height: var(--lh-snug); color: var(--link); }
  .serp-desc { font-size: 0.875rem; color: var(--t-text); }
  .labels { display: grid; gap: 0.5rem; }
  .labels .label { margin: 0; }
  .add-label { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }
  .add-label input { flex: 1 1 12rem; width: auto; min-width: 0; }
  .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem; margin-top: 1.25rem; }
  .muted { color: var(--t-text-muted); font-size: 0.875rem; }
  .status { margin: 1rem 0 0; }
  .line { margin: 0; display: flex; align-items: center; gap: 0.5rem; font-weight: 500; }
  .line.err { color: var(--err); }
  .fail { display: grid; gap: 0.5rem; }
  .notice { display: grid; gap: 0.5rem; margin-top: 1rem; }
  .notice p { margin: 0; }
  @media (max-width: 44rem) {
    .row { flex-wrap: wrap; }
    .what { flex-basis: 12rem; }
    .acts { margin-left: auto; }
    .edit { padding-left: 1rem; }
  }
</style>
