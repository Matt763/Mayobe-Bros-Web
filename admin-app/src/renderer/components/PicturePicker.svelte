<script lang="ts">
  // One picture of a post, made to the site's rules before upload (lib/picture.ts toWebp): choose a JPEG, PNG or WebP,
  // see the result (size in px, KB, quality), write the literal alt text and the credit, then upload it to the draft
  // (PUT /v1/drafts/:id/media/<name>). Kinds:
  //   cover  - front matter image, imageAlt, imageCredit, imageSource, imageFocus, with the 1200 x 630 link-preview crop;
  //   hero / email - heroImage + heroImageAlt, emailImage + emailImageAlt (the credit is the cover's imageCredit);
  //   inline - a picture in the text: onInsert gets the Markdown (picture line + credit line) for the cursor.
  // Upload is blocked until the alt text (and, for cover and inline, the credit) is filled. Remove deletes the draft's
  // file (a picture already on the site is only unlinked) and clears the fields.
  import { siteCms, safe } from '../lib/cms';
  import {
    toWebp, convertErrorOf, convertKindOf, ssimWords, kb as kbOf, putFreeName, pictureName, pictureBlock, ownCredit, focusOf, dataUrlOf, PICTURE_TEXT, type PictureKind,
  } from '../lib/picture';
  import { SITE_ORIGIN } from '../lib/preview';
  import { PICTURE_SPECS } from '../../shared/media';
  import { photoFromFile } from '../lib/drop';
  import type { PhotoPick } from '../../shared/ipc';
  import Button from '../ui/Button.svelte';
  import Loader from '../ui/Loader.svelte';
  // This screen's calls stay with the website it was made on, also the ones made later (lib/cms.ts siteCms).
  const cms = siteCms();

  let {
    kind,
    data = $bindable(),
    slug,
    taken,
    media,
    ownName,
    ensureDraft,
    onMedia,
    onChange,
    onInsert,
  }: {
    kind: PictureKind;
    data: Record<string, unknown>;
    slug: string;
    /** Every picture name in use (site pictures, this draft's files, names in the text and fields). */
    taken: Set<string>;
    /** This draft's pictures (file name -> data: URL). */
    media: Map<string, string>;
    /** The author's name, for "I made this picture". */
    ownName: string;
    /** The server draft's id, saving a new post first; null when it cannot be had now. */
    ensureDraft: () => Promise<string | null>;
    /** A draft file was added (url) or removed (url null). */
    onMedia: (name: string, url: string | null) => void;
    onChange: () => void;
    onInsert?: (markdown: string) => void;
  } = $props();

  const KEYS = {
    cover: { path: 'image', alt: 'imageAlt', credit: 'imageCredit', source: 'imageSource', focus: 'imageFocus', title: 'Cover picture' },
    hero: { path: 'heroImage', alt: 'heroImageAlt', credit: '', source: '', focus: '', title: 'Hero picture' },
    email: { path: 'emailImage', alt: 'emailImageAlt', credit: '', source: '', focus: '', title: 'Email picture' },
    inline: { path: '', alt: 'alt', credit: 'credit', source: '', focus: '', title: 'Picture in the text' },
  } as const;
  const k = $derived(KEYS[kind]);
  const id = (key: string) => (kind === 'inline' ? `f-inline-${key}` : `f-${key}`);

  // inline pictures keep their words here until they are inserted
  let local = $state<Record<string, string>>({ alt: '', credit: '' });
  const get = (key: string): string => {
    if (!key) return '';
    const v = kind === 'inline' ? local[key] : data[key];
    return typeof v === 'string' ? v : v == null ? '' : String(v);
  };
  function put(key: string, v: string) {
    if (kind === 'inline') {
      local = { ...local, [key]: v };
      return;
    }
    if (v === '') delete data[key];
    else data[key] = v;
    onChange();
  }

  const path = $derived(get(k.path));
  const fileName = $derived(/^\/?assets\/posts\/([a-z0-9]+(?:-[a-z0-9]+)*\.webp)$/.exec(path)?.[1] ?? null);
  const isDraftFile = $derived(!!fileName && media.has(fileName));
  const currentUrl = $derived(
    fileName && media.has(fileName) ? media.get(fileName)! : /^\/?assets\//.test(path) ? `${SITE_ORIGIN}/${path.replace(/^\//, '')}` : '',
  );

  let pending = $state<{ blob: Blob; url: string; width: number; height: number; quality: number } | null>(null);
  // what the last picture became (shown until another is chosen or it is removed)
  let made = $state<{ width: number; height: number; size: number; quality: number; uploaded: boolean; before?: number; ssim?: number } | null>(null);
  let busy = $state<'' | 'making' | 'uploading' | 'removing'>('');
  let error = $state('');
  let altError = $state('');
  let creditError = $state('');

  const own = $derived(!!k.credit && !!ownName && get(k.credit) === ownCredit(ownName));
  const shown = $derived(pending?.url || currentUrl);
  const focus = $derived(focusOf(get(k.focus)));

  async function choose() {
    error = '';
    made = null;
    let pick;
    try {
      pick = await cms.pickPhoto();
    } catch {
      error = PICTURE_TEXT.unreadable;
      return;
    }
    await take(pick);
  }

  /** A picture dropped or pasted onto the cover (spec 5.9): its bytes only (lib/drop.ts, the open dialog's own checks),
   * then the same making, words and upload as a chosen one. Null (text, a link) is refused like any other kind. */
  export async function takeFile(file: File | null) {
    if (busy) return;
    error = '';
    made = null;
    await take(file ? await photoFromFile(file) : { error: 'not_image' });
  }

  async function take(pick: PhotoPick) {
    if (!pick) return;
    if ('error' in pick) {
      error = pick.error === 'too_big' ? PICTURE_TEXT.fileTooBig : pick.error === 'too_large_px' ? PICTURE_TEXT.tooManyPx : PICTURE_TEXT.notImage;
      return;
    }
    busy = 'making';
    try {
      const out = await toWebp(new Blob([pick.bytes as Uint8Array<ArrayBuffer>], { type: pick.type }), { kind: convertKindOf(kind) });
      pending = { ...out, url: await dataUrlOf(out.blob) };
      made = { width: out.width, height: out.height, size: out.blob.size, quality: out.quality, uploaded: false, before: out.sourceBytes, ssim: out.ssim };
    } catch (e) {
      error = convertErrorOf(e);
    } finally {
      busy = '';
    }
  }

  function cancel() {
    pending = null;
    made = null;
    error = '';
  }

  async function upload() {
    if (!pending) return;
    error = '';
    altError = get(k.alt).trim() ? '' : PICTURE_TEXT.altRequired;
    creditError = k.credit && !get(k.credit).trim() ? PICTURE_TEXT.creditRequired : '';
    if (altError || creditError) {
      document.getElementById(id(altError ? k.alt : k.credit))?.focus();
      return;
    }
    // a draft file this place already holds is replaced under its own name; anything else gets a free name
    const mine = kind !== 'inline' && isDraftFile ? fileName : null;
    if (!pictureName(kind, slug, taken, mine)) {
      error = PICTURE_TEXT.slugFirst;
      return;
    }
    busy = 'uploading';
    try {
      const draftId = await ensureDraft();
      if (!draftId) {
        error = PICTURE_TEXT.noDraft;
        return;
      }
      const bytes = new Uint8Array(await pending.blob.arrayBuffer());
      const sent = await putFreeName(kind, slug, taken, mine, (name) => safe(() => cms.call('media.put', { draftId, name }, bytes)));
      if (!sent.ok) {
        error = sent.error;
        return;
      }
      const name = sent.name;
      onMedia(name, pending.url);
      if (kind === 'inline') {
        onInsert?.(pictureBlock(get('alt'), name, get('credit')));
        local = { alt: '', credit: '' };
      } else {
        put(k.path, `assets/posts/${name}`);
      }
      pending = null;
      if (made) made = { ...made, uploaded: true };
    } catch {
      error = PICTURE_TEXT.uploadFailed;
    } finally {
      busy = '';
    }
  }

  async function remove() {
    error = '';
    made = null;
    if (isDraftFile && fileName) {
      busy = 'removing';
      try {
        const draftId = await ensureDraft();
        const r = draftId ? await safe(() => cms.call('media.delete', { draftId, name: fileName })) : null;
        if (!r || (!r.ok && r.status !== 404)) {
          error = PICTURE_TEXT.removeFailed;
          return;
        }
        onMedia(fileName, null);
      } catch {
        error = PICTURE_TEXT.removeFailed;
        return;
      } finally {
        busy = '';
      }
    }
    for (const key of [k.path, k.alt, k.credit, k.source, k.focus]) if (key) delete data[key];
    onChange();
  }

  function setOwn(on: boolean) {
    if (on) put(k.credit, ownCredit(ownName));
    else if (own) put(k.credit, '');
    creditError = '';
  }

  const kb = kbOf;
  const describedAlt = $derived(`${id(k.alt)}-hint${altError ? ` ${id(k.alt)}-err` : ''}`);
</script>

<fieldset class="picker" class:inline={kind === 'inline'} aria-busy={busy ? 'true' : undefined}>
  <legend class="label">{k.title}</legend>

  <div class="row">
    {#if shown}
      <img class="thumb" src={shown} alt="" />
    {/if}
    <div class="grow">
      {#if kind !== 'inline'}
        <label class="visually-hidden" for={id(k.path)}>{k.title} file</label>
        <input id={id(k.path)} type="text" value={path} oninput={(e) => put(k.path, e.currentTarget.value)} placeholder="assets/posts/name.webp"
          aria-describedby="{id(k.path)}-hint" spellcheck="false" autocomplete="off" />
        <p class="hint" id="{id(k.path)}-hint">WebP, at most {PICTURE_SPECS[convertKindOf(kind)].maxSide} px and 250 KB. A picture you choose is made to fit.</p>
      {/if}
      <div class="buttons">
        <Button size="sm" icon="plus" onclick={choose} disabled={!!busy}>{shown && kind !== 'inline' ? 'Choose another picture' : 'Choose a picture'}</Button>
        {#if kind !== 'inline' && path}
          <Button size="sm" icon="trash-2" onclick={remove} disabled={!!busy}>Remove picture</Button>
        {/if}
      </div>
    </div>
  </div>

  {#if busy === 'making'}<p class="status"><Loader label="Making the picture" size="sm" inline /></p>{/if}
  {#if busy === 'removing'}<p class="status"><Loader label="Removing" size="sm" inline /></p>{/if}

  {#if made && (pending || kind !== 'inline')}
    <div class="result" role="status" data-testid="picture-result-{kind}">
      <span>{made.uploaded ? 'Uploaded' : 'Ready'}</span><span>{made.width} x {made.height} px</span><span>{kb(made.size)}</span><span>Quality {Math.round(made.quality * 100)}%</span>
      {#if made.before}<span data-testid="picture-before">From {kb(made.before)}</span>{/if}
      {#if made.ssim !== undefined}<span data-testid="picture-ssim">Match {made.ssim.toFixed(3)}. {ssimWords(made.ssim)}</span>{/if}
    </div>
  {/if}

  <div class="field">
    <label for={id(k.alt)}>Alt text</label>
    <input id={id(k.alt)} type="text" value={get(k.alt)} oninput={(e) => { put(k.alt, e.currentTarget.value); altError = ''; }}
      aria-required="true" aria-invalid={altError ? 'true' : undefined} aria-describedby={describedAlt} />
    <p class="hint" id="{id(k.alt)}-hint">{PICTURE_TEXT.altHint}</p>
    {#if altError}<p class="field-error" id="{id(k.alt)}-err">{altError}</p>{/if}
  </div>

  {#if k.credit}
    <div class="field">
      <label for={id(k.credit)}>Credit</label>
      <input id={id(k.credit)} type="text" value={get(k.credit)} readonly={own}
        oninput={(e) => { put(k.credit, e.currentTarget.value); creditError = ''; }}
        aria-required="true" aria-invalid={creditError ? 'true' : undefined}
        aria-describedby="{id(k.credit)}-hint{creditError ? ` ${id(k.credit)}-err` : ''}" />
      <p class="hint" id="{id(k.credit)}-hint">Who made it and the licence, for example: Photo: Name, CC BY 4.0, via Wikimedia Commons.</p>
      {#if creditError}<p class="field-error" id="{id(k.credit)}-err">{creditError}</p>{/if}
      <label class="check"><input type="checkbox" checked={own} onchange={(e) => setOwn(e.currentTarget.checked)} disabled={!ownName} />I made this picture</label>
    </div>
  {/if}

  {#if k.source}
    <div class="field">
      <label for={id(k.source)}>Source address</label>
      <input id={id(k.source)} type="url" value={get(k.source)} oninput={(e) => put(k.source, e.currentTarget.value)} spellcheck="false"
        aria-describedby="{id(k.source)}-hint" />
      <p class="hint" id="{id(k.source)}-hint">Optional. The page the picture came from.</p>
    </div>
  {/if}

  {#if pending}
    <div class="buttons">
      <Button size="sm" icon={busy === 'uploading' ? undefined : 'circle-check'} onclick={upload} disabled={!!busy}>{#if busy === 'uploading'}<Loader label="Uploading" size="sm" inline status={false} />{:else}{kind === 'inline' ? 'Upload and insert' : 'Upload picture'}{/if}</Button>
      <Button size="sm" variant="ghost" onclick={cancel} disabled={!!busy}>Cancel</Button>
    </div>
  {/if}
  {#if error}<p class="field-error" role="alert">{error}</p>{/if}

  {#if k.focus}
    <div class="field focus">
      <div class="label-row">
        <label class="label" for={id(k.focus)}>Link preview focus</label>
        <output for={id(k.focus)} class="count" id="{id(k.focus)}-value">{focus}{get(k.focus) === '' ? ' (default)' : ''}</output>
      </div>
      <input id={id(k.focus)} type="range" min="0" max="100" step="1" value={focus}
        oninput={(e) => put(k.focus, e.currentTarget.value)} aria-describedby="{id(k.focus)}-hint" aria-valuetext="{focus} of 100" />
      <p class="hint" id="{id(k.focus)}-hint">How far down the cover the 1200 x 630 link preview looks: 0 top, 100 bottom.</p>
      <div class="crop" data-testid="crop-preview" aria-label="Link preview crop, 1200 x 630" role="img">
        {#if shown}
          <img src={shown} alt="" style:object-position="50% {focus}%" />
        {:else}
          <span class="empty">No cover yet</span>
        {/if}
      </div>
    </div>
  {/if}
</fieldset>

<style>
  .picker { margin: 0 0 1rem; padding: 0.75rem 1rem 0.25rem; border: 1px solid var(--line-soft); border-radius: var(--radius-sm); background: var(--surface); min-width: 0; }
  .picker legend { padding: 0 0.25rem; }
  .row { display: flex; gap: 0.75rem; align-items: flex-start; margin-bottom: 0.75rem; }
  .grow { flex: 1; min-width: 0; display: grid; gap: 0.5rem; }
  .thumb { width: 6.5rem; height: 4.5rem; object-fit: cover; border-radius: 6px; border: 1px solid var(--line-soft); background: var(--bg-alt); flex: none; }
  .buttons { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-bottom: 0.75rem; }
  .row .buttons { margin-bottom: 0; }
  .status { margin: 0 0 0.75rem; font-size: 0.875rem; color: var(--text-2); }
  .result {
    display: flex; flex-wrap: wrap; gap: 0.25rem 1rem; margin: 0 0 0.75rem; padding: 0.5rem 0.75rem; font-size: 0.875rem; font-weight: 500;
    font-variant-numeric: tabular-nums; color: var(--text); background: var(--soft); border-radius: var(--radius-sm);
  }
  .check { margin-top: 0.125rem; }
  /* no edge of its own (the browser's default grey, 2.8:1 on the light page, is replaced by the text colour); the track and thumb carry the accent */
  /* 24 px tall (hit target), and the role colour that passes 3:1 on the card (the bright fill does not in light) */
  input[type='range'] { width: 100%; min-height: 1.5rem; border: 0; color: var(--t-text); accent-color: var(--t-accent); }
  input[type='range']:focus-visible { outline: 2px solid var(--text); outline-offset: 2px; }
  input[readonly] { color: var(--text-2); background: var(--bg-alt); }
  .crop {
    position: relative; width: 100%; aspect-ratio: 1200 / 630; overflow: hidden; border-radius: var(--radius-sm);
    border: 1px solid var(--line); background: var(--bg-alt); display: grid; place-items: center;
  }
  .crop img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  .empty { font-size: 0.875rem; color: var(--text-3); }
</style>
