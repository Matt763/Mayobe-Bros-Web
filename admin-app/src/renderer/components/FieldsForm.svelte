<script lang="ts">
  // The post's front matter as the right panel's cards (CLAUDE.md "Publishing a post"; redesign spec 5.9), in this
  // order: Publishing (status, editor's pick, the dates as information, author), Organization (category -> label -> section from
  // the site's own categories, tags 3 to 5 with the site's tags suggested), Featured image (the cover: PicturePicker,
  // made to the site's rules and uploaded to the draft), More pictures (hero, email), Excerpt and search (counters),
  // Checks (the editor's QualityPanel, passed in), Share pack (a slot, filled in Plan 1b Task 8) and Aliases.
  // The title and the slug are on the canvas (Editor). Every field id is f-<key>, so a check can move the focus to it.
  import type { Snippet } from 'svelte';
  import type { Site } from '../lib/posts';
  import PicturePicker from './PicturePicker.svelte';
  import CountNote from '../ui/CountNote.svelte';
  import Chip from '../ui/Chip.svelte';
  import Icon from '../ui/Icon.svelte';
  import type { IconName } from '../ui/icons';

  let {
    data = $bindable(),
    slug,
    site,
    canPickAuthor,
    myName,
    live,
    publishedOn = '',
    updatedOn = '',
    onChange,
    taken,
    media,
    ensureDraft,
    onMedia,
    checks,
    share,
    canFeature = true,
    fieldErrors = {},
  }: {
    data: Record<string, unknown>;
    /** The post's slug (the picture names start with it). */
    slug: string;
    site: Site;
    canPickAuthor: boolean;
    myName: string;
    live: boolean;
    /** For a post on the site: its first day and its last update, if any (nobody types a date: the server sets both at publish). */
    publishedOn?: string;
    updatedOn?: string;
    onChange: () => void;
    /** For the picture pickers: every picture name in use, this draft's pictures, the server draft, a file added or removed. */
    taken: Set<string>;
    media: Map<string, string>;
    ensureDraft: () => Promise<string | null>;
    onMedia: (name: string, url: string | null) => void;
    /** The Checks card's content. */
    checks: Snippet;
    /** The Share pack card's content (Plan 1b Task 8); no card without it. */
    share?: Snippet;
    /** Only owners and admins can feature a post (the server refuses a publisher). */
    canFeature?: boolean;
    /** A sentence per front-matter field that the server refused or the editor's own rules found, shown under that field. */
    fieldErrors?: Record<string, string>;
  } = $props();

  // the cover picker, for a picture dropped or pasted onto the cover block above the text
  let coverPicker: PicturePicker | undefined = $state();
  export async function takeCover(file: File | null) {
    await coverPicker?.takeFile(file);
  }

  const s = (k: string) => (typeof data[k] === 'string' ? (data[k] as string) : data[k] == null ? '' : String(data[k]));
  const list = (k: string): string[] => (Array.isArray(data[k]) ? (data[k] as unknown[]).map(String) : s(k) ? s(k).split(',').map((x) => x.trim()).filter(Boolean) : []);

  function set(k: string, v: unknown) {
    data[k] = v;
    onChange();
  }

  const cat = $derived(site.categories.find((c) => c.slug === s('category')) ?? null);
  const labels = $derived(cat?.labels ?? []);
  const label = $derived(labels.find((l) => l.slug === s('label')) ?? null);
  const sections = $derived(label?.sections ?? []);
  const chosenSections = $derived(list('section'));

  function setCategory(v: string) {
    data.category = v;
    if (!site.categories.find((c) => c.slug === v)?.labels?.some((l) => l.slug === s('label'))) {
      delete data.label;
      delete data.section;
    }
    onChange();
  }
  function setLabel(v: string) {
    data.label = v;
    delete data.section;
    onChange();
  }
  function toggleSection(slugName: string, on: boolean) {
    const now = new Set(chosenSections);
    if (on) now.add(slugName);
    else now.delete(slugName);
    data.section = sections.map((x) => x.slug).filter((x) => now.has(x));
    onChange();
  }

  // tags
  let tagText = $state('');
  const tags = $derived(list('tags'));
  function addTag(raw: string) {
    const t = raw.trim().replace(/\s+/g, ' ');
    if (!t || tags.includes(t)) return;
    data.tags = [...tags, t];
    tagText = '';
    onChange();
  }
  function removeTag(t: string) {
    data.tags = tags.filter((x) => x !== t);
    onChange();
    document.getElementById('f-tags')?.focus();
  }
  function tagKey(e: KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      addTag(tagText);
    } else if (e.key === 'Backspace' && !tagText && tags.length) {
      removeTag(tags[tags.length - 1]);
    }
  }

  const ownName = $derived(s('author') || myName);
  const authors = $derived([...new Set([myName, ...site.authors.map((a) => a.name), s('author')].filter(Boolean))]);
  const count = (k: string) => s(k).length;
</script>

{#snippet fe(k: string)}
  {#if fieldErrors[k]}<p class="field-error" id="f-{k}-err" role="alert">{fieldErrors[k]}</p>{/if}
{/snippet}

{#snippet head(id: string, icon: IconName, title: string)}
  <h2 class="pc-title" id={id} tabindex="-1"><Icon name={icon} size={16} />{title}</h2>
{/snippet}

<section class="pcard flat">
  {@render head('pc-publishing', 'send', 'Publishing')}
  <div class="status-row">
    <span class="label">Status</span>
    {#if live}<Chip kind="live" text="Published" />{:else}<Chip kind="draft" />{/if}
  </div>
  <div class="field">
    <span class="label">Home page</span>
    <label class="check"><input id="f-featured" type="checkbox" checked={data.featured === true} disabled={!canFeature} aria-describedby={!canFeature || fieldErrors.featured ? 'f-featured-why' : undefined} onchange={(e) => set('featured', e.currentTarget.checked)} />Editor's pick</label>
    {#if !canFeature}<p class="hint" id="f-featured-why">{fieldErrors.featured ?? 'Only an admin can feature a post.'}{data.featured === true ? ' This post is featured now, so an admin has to publish your changes.' : ''}</p>{:else}{@render fe('featured')}{/if}
  </div>
  {#if live}
    <div class="status-row"><span class="label">Published</span><span class="day">{publishedOn}</span></div>
    <div class="field">
      <div class="status-row"><span class="label">Updated</span>{#if updatedOn}<span class="day">{updatedOn}</span>{/if}</div>
      <p class="hint">Set on the day the changes are published.</p>
    </div>
  {:else}
    <div class="field">
      <span class="label">Date</span>
      <p class="hint">Set on the day the post is published.</p>
    </div>
  {/if}
  <div class="field">
    <label for="f-author">Author</label>
    {#if canPickAuthor}
      <select id="f-author" class="one-line" value={s('author') || myName} title={s('author') || myName} onchange={(e) => set('author', e.currentTarget.value)}>
        {#each authors as a (a)}<option value={a}>{a}</option>{/each}
      </select>
    {:else}
      <input id="f-author" class="one-line" type="text" value={s('author') || myName} title={s('author') || myName} readonly aria-describedby="f-author-hint" />
      <p class="hint" id="f-author-hint">Posts carry the name of the person who writes them.</p>
    {/if}
    {@render fe('author')}
  </div>
</section>

<section class="pcard flat">
  {@render head('pc-organization', 'layout-dashboard', 'Organization')}
  <div class="field">
    <label for="f-category">Category</label>
    <select id="f-category" value={s('category')} onchange={(e) => setCategory(e.currentTarget.value)}>
      <option value="">Choose a category</option>
      {#each site.categories as c (c.slug)}<option value={c.slug}>{c.name}</option>{/each}
    </select>
  </div>
  <div class="field">
    <label for="f-label">Label</label>
    <select id="f-label" value={s('label')} onchange={(e) => setLabel(e.currentTarget.value)} disabled={!labels.length} aria-describedby="f-label-hint">
      <option value="">No label</option>
      {#each labels as l (l.slug)}<option value={l.slug}>{l.name}</option>{/each}
    </select>
    <p class="hint" id="f-label-hint">Optional. It must belong to the category.</p>
  </div>
  {#if sections.length}
    <fieldset class="field sections">
      <legend class="label" id="f-section" tabindex="-1">Section</legend>
      <div class="checks">
        {#each sections as x (x.slug)}
          <label class="check"><input type="checkbox" checked={chosenSections.includes(x.slug)} onchange={(e) => toggleSection(x.slug, e.currentTarget.checked)} />{x.name}</label>
        {/each}
      </div>
    </fieldset>
  {/if}
  <div class="field">
    <div class="label-row">
      <label class="label" for="f-tags">Tags</label>
      <span class="count" class:over={tags.length < 3 || tags.length > 5} id="f-tags-count">{tags.length} of 3 to 5</span>
      <CountNote label="Tags" n={tags.length} range={{ min: 3, max: 5, unit: ['tag', 'tags'], emptyIsUnder: true }} />
    </div>
    {#if tags.length}
      <ul class="chips" aria-label="Tags of this post">
        {#each tags as t (t)}
          <li class="chip">{t}<button type="button" aria-label="Remove tag {t}" onclick={() => removeTag(t)}>×</button></li>
        {/each}
      </ul>
    {/if}
    <input id="f-tags" type="text" bind:value={tagText} onkeydown={tagKey} onblur={() => addTag(tagText)} list="f-tags-list" autocomplete="off" aria-describedby="f-tags-count f-tags-hint" />
    <datalist id="f-tags-list">{#each site.tags as t (t)}<option value={t}></option>{/each}</datalist>
    <p class="hint" id="f-tags-hint">Press Enter to add. Reuse the site's spelling; existing tags are suggested.</p>
  </div>
</section>

<section class="pcard flat">
  {@render head('pc-featured', 'image', 'Featured image')}
  <PicturePicker bind:this={coverPicker} kind="cover" bind:data {slug} {taken} {media} {ownName} {ensureDraft} {onMedia} {onChange} />
</section>

<section class="pcard flat">
  {@render head('pc-pictures', 'image-plus', 'More pictures')}
  <PicturePicker kind="hero" bind:data {slug} {taken} {media} {ownName} {ensureDraft} {onMedia} {onChange} />
  <PicturePicker kind="email" bind:data {slug} {taken} {media} {ownName} {ensureDraft} {onMedia} {onChange} />
</section>

<section class="pcard flat">
  {@render head('pc-search', 'search', 'Excerpt and search')}
  <div class="field">
    <div class="label-row">
      <label class="label" for="f-excerpt">Excerpt</label>
      <span class="count" class:over={count('excerpt') > 0 && (count('excerpt') < 120 || count('excerpt') > 160)} id="f-excerpt-count">{count('excerpt')} of 120 to 160</span>
      <CountNote label="Excerpt" n={count('excerpt')} range={{ min: 120, max: 160 }} />
    </div>
    <textarea id="f-excerpt" rows="4" value={s('excerpt')} oninput={(e) => set('excerpt', e.currentTarget.value.replace(/\n/g, ' '))} aria-describedby="f-excerpt-count f-excerpt-hint"></textarea>
    <p class="hint" id="f-excerpt-hint">What the reader will learn, 120 to 160 characters. No hype.</p>
  </div>
  <div class="field">
    <div class="label-row">
      <label class="label" for="f-metaTitle">Search title</label>
      <span class="count" class:over={count('metaTitle') > 60} id="f-metaTitle-count">{count('metaTitle')} of 60</span>
      <CountNote label="Search title" n={count('metaTitle')} range={{ max: 60 }} />
    </div>
    <input id="f-metaTitle" type="text" value={s('metaTitle')} oninput={(e) => set('metaTitle', e.currentTarget.value)} aria-describedby="f-metaTitle-count f-metaTitle-hint" />
    <p class="hint" id="f-metaTitle-hint">Optional. A shorter title for search results.</p>
  </div>
  <div class="field">
    <div class="label-row">
      <label class="label" for="f-metaDescription">Search description</label>
      <span class="count" class:over={count('metaDescription') > 0 && (count('metaDescription') < 70 || count('metaDescription') > 160)} id="f-metaDescription-count">{count('metaDescription')} of 70 to 160</span>
      <CountNote label="Search description" n={count('metaDescription')} range={{ min: 70, max: 160 }} />
    </div>
    <textarea id="f-metaDescription" rows="3" value={s('metaDescription')} oninput={(e) => set('metaDescription', e.currentTarget.value.replace(/\n/g, ' '))} aria-describedby="f-metaDescription-count f-metaDescription-hint"></textarea>
    <p class="hint" id="f-metaDescription-hint">Optional. 70 to 160 characters, unique to this post.</p>
  </div>
</section>

<section class="pcard flat" id="checks-card" aria-labelledby="q-title">
  {@render checks()}
</section>

{#if share}
  <section class="pcard flat">
    {@render head('pc-share', 'share-2', 'Share pack')}
    {@render share()}
  </section>
{/if}

<section class="pcard flat">
  {@render head('pc-aliases', 'link', 'Aliases')}
  <div class="field">
    <label for="f-aliases">Old addresses</label>
    <input id="f-aliases" type="text" value={list('aliases').join(', ')} onchange={(e) => set('aliases', e.currentTarget.value.split(',').map((x) => x.trim()).filter(Boolean))} aria-describedby="f-aliases-hint" spellcheck="false" />
    <p class="hint" id="f-aliases-hint">Only after renaming a post. Old slugs, separated by commas.</p>
    {@render fe('aliases')}
  </div>
</section>

<style>
  .pcard { padding: 1rem 1.25rem 0.25rem; border-radius: var(--radius); min-width: 0; }
  .pc-title { display: flex; align-items: center; gap: 0.5rem; margin: 0 0 1rem !important; font-size: 1rem !important; }
  .pc-title:focus { outline: none; }
  .pc-title:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .pcard select, .pcard input[type='text'], .pcard textarea { width: 100%; }
  .status-row { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; margin-bottom: 1rem; }
  .field .status-row { margin-bottom: 0; } /* its hint sits right under it */
  .day { font-size: 0.875rem; color: var(--t-text); font-variant-numeric: tabular-nums; }
  .sections { border: 0; padding: 0; margin: 0 0 1rem; min-width: 0; }
  .checks { display: flex; flex-wrap: wrap; gap: 0.5rem 1rem; }
  .checks .check { font-weight: 500; }
  .chips { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 0.25rem; }
  .chip {
    display: inline-flex; align-items: center; gap: 0.25rem; max-width: 100%; padding: 0.125rem 0.25rem 0.125rem 0.5rem; font-size: 0.875rem;
    background: var(--t-accent-soft); color: var(--t-text); border-radius: 6px; overflow-wrap: anywhere;
  }
  .chip button {
    flex: none; width: 1.5rem; height: 1.5rem; display: inline-grid; place-items: center; font: inherit; line-height: 1;
    color: var(--t-text); background: none; border: 0; border-radius: 6px; cursor: pointer;
  }
  .chip button:hover { background: var(--t-surface-strong); }
  .chip button:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 1px; }
  /* the pickers sit inside a card already: no second frame */
  .pcard :global(.picker) { padding: 0; border: 0; background: transparent; }
  .pcard :global(.picker + .picker) { padding-top: 1rem; border-top: 1px solid var(--t-hairline); border-radius: 0; }
  /* a long name ends in an ellipsis, not mid-word; the whole name is in the tooltip (Task 9 fix round 1) */
  .one-line { text-overflow: ellipsis; overflow: hidden; white-space: nowrap; }
</style>
