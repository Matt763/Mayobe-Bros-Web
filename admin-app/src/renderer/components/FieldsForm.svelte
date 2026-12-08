<script lang="ts">
  // The post's front matter (CLAUDE.md "Publishing a post"; spec section 7 item 4): title, slug (from the title,
  // editable until the post is first published), date and updated, category -> label -> section from the site's own
  // categories, tags (3 to 5, existing tags suggested), excerpt and search fields with counters, author (the signed-in
  // person; owner and admin may pick another team author), editor's pick, cover picture fields and aliases.
  // Every field id is f-<key>, so a check can move the focus to it.
  import type { Site } from '../lib/posts';
  import { slugFromTitle } from '../lib/posts';

  let {
    data = $bindable(),
    slug = $bindable(),
    slugLocked,
    site,
    canPickAuthor,
    myName,
    fieldErrors,
    live,
    onChange,
  }: {
    data: Record<string, unknown>;
    slug: string;
    slugLocked: boolean;
    site: Site;
    canPickAuthor: boolean;
    myName: string;
    fieldErrors: Record<string, string>;
    live: boolean;
    onChange: () => void;
  } = $props();

  const s = (k: string) => (typeof data[k] === 'string' ? (data[k] as string) : data[k] == null ? '' : String(data[k]));
  const list = (k: string): string[] => (Array.isArray(data[k]) ? (data[k] as unknown[]).map(String) : s(k) ? s(k).split(',').map((x) => x.trim()).filter(Boolean) : []);

  // the slug follows the title while it is empty or still the title's own slug, until someone types a slug
  let slugTouched = $state(false);

  function set(k: string, v: unknown) {
    const before = s('title');
    data[k] = v;
    if (k === 'title' && !slugLocked && !slugTouched && (slug === '' || slug === slugFromTitle(before))) slug = slugFromTitle(String(v));
    onChange();
  }
  function setSlug(v: string) {
    slugTouched = true;
    slug = v.trim().toLowerCase();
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

  const authors = $derived([...new Set([myName, ...site.authors.map((a) => a.name), s('author')].filter(Boolean))]);
  const count = (k: string) => s(k).length;
  const err = (k: string) => fieldErrors[k] ?? '';
</script>

<div class="fields">
  <div class="field wide">
    <label for="f-title">Title</label>
    <input id="f-title" type="text" value={s('title')} oninput={(e) => set('title', e.currentTarget.value)} aria-describedby="f-title-hint" />
    <p class="hint" id="f-title-hint">Clear and specific, under 70 characters. <span class="count" class:over={count('title') > 70}>{count('title')}</span></p>
  </div>

  <div class="field wide">
    <label for="f-slug">Slug</label>
    <input id="f-slug" type="text" value={slug} oninput={(e) => setSlug(e.currentTarget.value)} disabled={slugLocked}
      aria-describedby="f-slug-hint{err('slug') ? ' f-slug-err' : ''}" aria-invalid={err('slug') ? 'true' : undefined} spellcheck="false" autocomplete="off" />
    <p class="hint" id="f-slug-hint">{slugLocked ? 'The address cannot change after the post is published.' : 'Lowercase words and hyphens. It becomes the address.'}</p>
    {#if err('slug')}<p class="field-error" id="f-slug-err">{err('slug')}</p>{/if}
  </div>

  <div class="field">
    <label for="f-date">Date</label>
    <input id="f-date" type="text" value={s('date')} oninput={(e) => set('date', e.currentTarget.value)} placeholder="YYYY-MM-DD" aria-describedby="f-date-hint" inputmode="numeric" />
    <p class="hint" id="f-date-hint">YYYY-MM-DD</p>
  </div>
  {#if live || s('updated')}
    <div class="field">
      <label for="f-updated">Updated</label>
      <input id="f-updated" type="text" value={s('updated')} oninput={(e) => set('updated', e.currentTarget.value)} placeholder="YYYY-MM-DD" aria-describedby="f-updated-hint" inputmode="numeric" />
      <p class="hint" id="f-updated-hint">Only for a meaningful change to a published post.</p>
    </div>
  {/if}

  <div class="field row-start">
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
    <fieldset class="field wide sections">
      <legend class="label" id="f-section" tabindex="-1">Section</legend>
      <div class="checks">
        {#each sections as x (x.slug)}
          <label class="check"><input type="checkbox" checked={chosenSections.includes(x.slug)} onchange={(e) => toggleSection(x.slug, e.currentTarget.checked)} />{x.name}</label>
        {/each}
      </div>
    </fieldset>
  {/if}

  <div class="field wide">
    <div class="label-row">
      <label class="label" for="f-tags">Tags</label>
      <span class="count" class:over={tags.length < 3 || tags.length > 5} aria-hidden="true">{tags.length} of 3 to 5</span>
    </div>
    {#if tags.length}
      <ul class="chips" aria-label="Tags of this post">
        {#each tags as t (t)}
          <li class="chip">{t}<button type="button" aria-label="Remove tag {t}" onclick={() => removeTag(t)}>×</button></li>
        {/each}
      </ul>
    {/if}
    <input id="f-tags" type="text" bind:value={tagText} onkeydown={tagKey} onblur={() => addTag(tagText)} list="f-tags-list" autocomplete="off" aria-describedby="f-tags-hint" />
    <datalist id="f-tags-list">{#each site.tags as t (t)}<option value={t}></option>{/each}</datalist>
    <p class="hint" id="f-tags-hint">Press Enter to add. Reuse the site's spelling; existing tags are suggested.</p>
  </div>

  <div class="field wide">
    <div class="label-row">
      <label class="label" for="f-excerpt">Excerpt</label>
      <span class="count" class:over={count('excerpt') > 0 && (count('excerpt') < 120 || count('excerpt') > 160)} aria-hidden="true">{count('excerpt')} of 120 to 160</span>
    </div>
    <textarea id="f-excerpt" rows="3" value={s('excerpt')} oninput={(e) => set('excerpt', e.currentTarget.value.replace(/\n/g, ' '))} aria-describedby="f-excerpt-hint"></textarea>
    <p class="hint" id="f-excerpt-hint">What the reader will learn, 120 to 160 characters. No hype.</p>
  </div>

  <details class="wide more">
    <summary>Search, author and pictures</summary>
    <div class="fields inner">
      <div class="field wide">
        <div class="label-row">
          <label class="label" for="f-metaTitle">Search title</label>
          <span class="count" class:over={count('metaTitle') > 60} aria-hidden="true">{count('metaTitle')} of 60</span>
        </div>
        <input id="f-metaTitle" type="text" value={s('metaTitle')} oninput={(e) => set('metaTitle', e.currentTarget.value)} aria-describedby="f-metaTitle-hint" />
        <p class="hint" id="f-metaTitle-hint">Optional. A shorter title for search results.</p>
      </div>
      <div class="field wide">
        <div class="label-row">
          <label class="label" for="f-metaDescription">Search description</label>
          <span class="count" class:over={count('metaDescription') > 0 && (count('metaDescription') < 70 || count('metaDescription') > 160)} aria-hidden="true">{count('metaDescription')} of 70 to 160</span>
        </div>
        <textarea id="f-metaDescription" rows="2" value={s('metaDescription')} oninput={(e) => set('metaDescription', e.currentTarget.value.replace(/\n/g, ' '))} aria-describedby="f-metaDescription-hint"></textarea>
        <p class="hint" id="f-metaDescription-hint">Optional. 70 to 160 characters, unique to this post.</p>
      </div>
      <div class="field">
        <label for="f-author">Author</label>
        {#if canPickAuthor}
          <select id="f-author" value={s('author') || myName} onchange={(e) => set('author', e.currentTarget.value)}>
            {#each authors as a (a)}<option value={a}>{a}</option>{/each}
          </select>
        {:else}
          <input id="f-author" type="text" value={s('author') || myName} readonly aria-describedby="f-author-hint" />
          <p class="hint" id="f-author-hint">Posts carry the name of the person who writes them.</p>
        {/if}
      </div>
      <div class="field">
        <span class="label">Home page</span>
        <label class="check"><input id="f-featured" type="checkbox" checked={data.featured === true} onchange={(e) => set('featured', e.currentTarget.checked)} />Editor's pick</label>
      </div>
      <div class="field wide">
        <label for="f-image">Cover picture</label>
        <input id="f-image" type="text" value={s('image')} oninput={(e) => set('image', e.currentTarget.value)} placeholder="assets/posts/name.webp" aria-describedby="f-image-hint" spellcheck="false" />
        <p class="hint" id="f-image-hint">A picture in assets/posts. WebP, about 1400 px wide, under 250 KB.</p>
      </div>
      <div class="field wide">
        <label for="f-imageAlt">Cover alt text</label>
        <input id="f-imageAlt" type="text" value={s('imageAlt')} oninput={(e) => set('imageAlt', e.currentTarget.value)} aria-describedby="f-imageAlt-hint" />
        <p class="hint" id="f-imageAlt-hint">A literal description of the picture.</p>
      </div>
      <div class="field">
        <label for="f-imageCredit">Picture credit</label>
        <input id="f-imageCredit" type="text" value={s('imageCredit')} oninput={(e) => set('imageCredit', e.currentTarget.value)} />
      </div>
      <div class="field">
        <label for="f-imageSource">Picture source address</label>
        <input id="f-imageSource" type="url" value={s('imageSource')} oninput={(e) => set('imageSource', e.currentTarget.value)} spellcheck="false" />
      </div>
      <div class="field">
        <label for="f-imageFocus">Preview focus</label>
        <input id="f-imageFocus" type="text" inputmode="numeric" value={s('imageFocus')} oninput={(e) => set('imageFocus', e.currentTarget.value)} aria-describedby="f-imageFocus-hint" />
        <p class="hint" id="f-imageFocus-hint">0 to 100: how far down the cover the link preview looks.</p>
      </div>
      <div class="field">
        <label for="f-aliases">Old addresses</label>
        <input id="f-aliases" type="text" value={list('aliases').join(', ')} onchange={(e) => set('aliases', e.currentTarget.value.split(',').map((x) => x.trim()).filter(Boolean))} aria-describedby="f-aliases-hint" spellcheck="false" />
        <p class="hint" id="f-aliases-hint">Only after renaming a post. Old slugs, separated by commas.</p>
      </div>
      <div class="field">
        <label for="f-heroImage">Hero picture</label>
        <input id="f-heroImage" type="text" value={s('heroImage')} oninput={(e) => set('heroImage', e.currentTarget.value)} spellcheck="false" />
      </div>
      <div class="field">
        <label for="f-heroImageAlt">Hero alt text</label>
        <input id="f-heroImageAlt" type="text" value={s('heroImageAlt')} oninput={(e) => set('heroImageAlt', e.currentTarget.value)} />
      </div>
      <div class="field">
        <label for="f-emailImage">Email picture</label>
        <input id="f-emailImage" type="text" value={s('emailImage')} oninput={(e) => set('emailImage', e.currentTarget.value)} spellcheck="false" />
      </div>
      <div class="field">
        <label for="f-emailImageAlt">Email alt text</label>
        <input id="f-emailImageAlt" type="text" value={s('emailImageAlt')} oninput={(e) => set('emailImageAlt', e.currentTarget.value)} />
      </div>
    </div>
  </details>
</div>

<style>
  .fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 1rem; }
  .wide { grid-column: 1 / -1; }
  .fields select { width: 100%; }
  .fields .field { align-content: start; }
  .row-start { grid-column-start: 1; }
  .sections { border: 0; padding: 0; margin: 0 0 1rem; }
  .checks { display: flex; flex-wrap: wrap; gap: 0.4rem 1rem; }
  .checks .check { font-weight: 500; }
  .chips { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 0.35rem; }
  .chip {
    display: inline-flex; align-items: center; gap: 0.25rem; padding: 0.15rem 0.25rem 0.15rem 0.6rem; font-size: 0.875rem;
    background: var(--soft); color: var(--text); border-radius: 999px;
  }
  .chip button {
    width: 1.5rem; height: 1.5rem; display: inline-grid; place-items: center; font: inherit; line-height: 1;
    color: var(--text); background: none; border: 0; border-radius: 999px; cursor: pointer;
  }
  .chip button:hover { background: var(--bg-alt); }
  .more { margin: 0 0 1rem; border: 1px solid var(--line-soft); border-radius: 10px; padding: 0.6rem 0.9rem; }
  .more summary { cursor: pointer; font-weight: 600; }
  .more[open] summary { margin-bottom: 0.75rem; }
  .inner { margin: 0; }
  .hint .count { margin-left: 0.4rem; }
</style>
