<script lang="ts">
  import Loader from '../../ui/Loader.svelte';
  // The author profile: name, slug (suggested from the name), role line, bio, optional photo (cropped square,
  // 400 px WebP, at most 120 KB) with alt text, optional social links. A live preview draws the byline and the
  // author box with the site's own classes (css: ../../author-preview.css).
  import { untrack, onMount } from 'svelte';
  import { cms, safe } from '../../lib/cms';
  import {
    LIMITS, MESSAGES, SOCIAL_KEYS, generalMessage, profileProblems, slugify, type Me, type Social,
  } from '../../lib/forms';
  import { makePhoto, type Photo } from '../../lib/photo';
  import { describedBy, focusFirstError } from '../../lib/focus';
  import { syncState } from '../../lib/stores';

  let { me, onDone }: { me: Me; onDone: () => Promise<void> } = $props();

  // The form starts from the user as read when the step opened; later reads do not overwrite what is being typed.
  const start = untrack(() => me.profile);
  const startName = untrack(() => start?.name ?? me.name ?? '');
  let name = $state(startName);
  let slug = $state(start?.slug ?? slugify(startName));
  let slugEdited = $state(Boolean(start?.slug));
  let roleLine = $state(start?.roleLine ?? '');
  let bio = $state(start?.bio ?? '');
  let photoAlt = $state(start?.photoAlt ?? '');
  let social = $state<Record<keyof Social, string>>({
    facebook: start?.social?.facebook ?? '',
    twitter: start?.social?.twitter ?? '',
    instagram: start?.social?.instagram ?? '',
    linkedin: start?.social?.linkedin ?? '',
  });
  let photo = $state<Photo | null>(null);
  let photoBusy = $state(false);
  // The photo already saved on the server (read as bytes), shown until a new one is chosen.
  let savedUrl = $state<string | null>(null);
  onMount(() => {
    let live = true;
    void safe(() => cms.call('me.photoGet')).then((r) => {
      if (!live || !r.ok || !(r.data instanceof Uint8Array) || !r.data.byteLength) return;
      let s = '';
      for (let i = 0; i < r.data.length; i += 0x8000) s += String.fromCharCode(...r.data.subarray(i, i + 0x8000));
      savedUrl = `data:image/webp;base64,${btoa(s)}`;
    });
    return () => { live = false; };
  });
  const shownPhoto = $derived(photo?.url ?? savedUrl);
  let errors = $state<Record<string, string>>({});
  let formError = $state('');
  let busy = $state(false);

  const SOCIAL_LABEL: Record<keyof Social, string> = { facebook: 'Facebook', twitter: 'X', instagram: 'Instagram', linkedin: 'LinkedIn' };
  const ORDER = ['name', 'slug', 'roleLine', 'bio', 'photo', 'photoAlt', ...SOCIAL_KEYS.map((k) => `social.${k}`)];
  const idOf = (k: string) => (k === 'photo' ? 'pf-photo-btn' : `pf-${k.replace('.', '-')}`);
  const len = (s: string) => [...s].length;

  function onName() {
    if (!slugEdited) slug = slugify(name);
  }

  const shownName = $derived(name.trim() || 'Your name');
  const shownRole = $derived(roleLine.trim());
  const shownBio = $derived(bio.trim() || 'Your bio appears here, as readers see it under each article.');
  const initials = $derived(
    shownName
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => [...w][0]?.toUpperCase() ?? '')
      .join(''),
  );
  const today = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

  async function choosePhoto() {
    const k = 'photo';
    const { [k]: _gone, ...rest } = errors;
    errors = rest;
    let pick;
    try {
      pick = await cms.pickPhoto();
    } catch {
      errors = { ...errors, photo: MESSAGES.photoRead };
      return;
    }
    if (!pick) return;
    if ('error' in pick) {
      errors = { ...errors, photo: pick.error === 'too_big' ? MESSAGES.photoBig : pick.error === 'too_large_px' ? MESSAGES.photoPx : MESSAGES.photoType };
      return;
    }
    photoBusy = true;
    const made = await makePhoto(pick.bytes, pick.type);
    photoBusy = false;
    if ('error' in made) {
      errors = { ...errors, photo: made.error };
      return;
    }
    photo = made;
  }

  function removePhoto() {
    photo = null;
  }

  async function save(e: SubmitEvent) {
    e.preventDefault();
    if (busy) return;
    formError = '';
    const profile = { name, slug, roleLine, bio, photoAlt, social };
    const f = profileProblems(profile, photo != null);
    errors = f;
    if (Object.keys(f).length) return focusFirstError(f, ORDER, idOf);
    busy = true;
    try {
      if (photo) {
        const up = await safe(() => cms.call('me.photoPut', {}, photo!.bytes));
        if (!up.ok) return await refused(up);
      }
      const links = Object.fromEntries(SOCIAL_KEYS.map((k) => [k, social[k].trim()]).filter(([, v]) => v));
      const body = {
        name: name.trim(),
        slug: slug.trim(),
        roleLine: roleLine.trim(),
        bio: bio.trim(),
        photoAlt: photo ? photoAlt.trim() : photoAlt.trim() || null,
        social: Object.keys(links).length ? links : null,
      };
      const r = await safe(() => cms.call('me.profile', {}, body));
      if (!r.ok) return await refused(r);
      if (photo) savedUrl = photo.url;
      await onDone();
    } finally {
      busy = false;
    }
  }

  async function refused(r: { ok: false; status: number; error: string; fields?: Record<string, string> } & Record<string, unknown>) {
    if (r.status === 422 && r.fields && Object.keys(r.fields).length) {
      errors = { ...r.fields };
      await focusFirstError(errors, ORDER, idOf);
      return;
    }
    formError = r.error === 'catalog_unavailable' ? 'The site’s author list cannot be read right now. Try again.' : generalMessage(r);
    await syncState();
  }
</script>

<h2 id="step-title" tabindex="-1">Your author profile</h2>
<p class="lead">{#if me.authorPage === false}Your name and a few words about you, as the team sees them in this app.{:else}This is how readers see you on every article you publish and on your author page.{/if}</p>

<div class="profile">
  <form novalidate onsubmit={save} aria-describedby={formError ? 'pf-form-error' : undefined}>
    <div class="field">
      <div class="label-row"><label for="pf-name">Name</label><span class="count" class:over={len(name) > LIMITS.name[1]}>{len(name)} / {LIMITS.name[1]}</span></div>
      <input id="pf-name" type="text" autocomplete="name" bind:value={name} oninput={onName}
        aria-invalid={errors.name ? 'true' : undefined} aria-describedby={describedBy(errors.name && 'pf-name-error')} />
      {#if errors.name}<p class="field-error" id="pf-name-error">{errors.name}</p>{/if}
    </div>
    <div class="field">
      <div class="label-row"><label for="pf-slug">Slug</label><span class="count">{slug.length} / {LIMITS.slug[1]}</span></div>
      <input id="pf-slug" type="text" spellcheck="false" bind:value={slug} oninput={() => (slugEdited = true)}
        aria-invalid={errors.slug ? 'true' : undefined} aria-describedby={describedBy('pf-slug-hint', errors.slug && 'pf-slug-error')} />
      <p class="hint" id="pf-slug-hint">{#if me.authorPage === false}A short form of your name: lower-case letters, digits and hyphens.{:else}Your author page: mayobebros.com/author/{slug || 'slug'}/{/if}</p>
      {#if errors.slug}<p class="field-error" id="pf-slug-error">{errors.slug}</p>{/if}
    </div>
    <div class="field">
      <div class="label-row"><label for="pf-roleLine">Role line</label><span class="count" class:over={len(roleLine) > LIMITS.roleLine[1]}>{len(roleLine)} / {LIMITS.roleLine[1]}</span></div>
      <input id="pf-roleLine" type="text" bind:value={roleLine}
        aria-invalid={errors.roleLine ? 'true' : undefined} aria-describedby={describedBy('pf-roleLine-hint', errors.roleLine && 'pf-roleLine-error')} />
      <p class="hint" id="pf-roleLine-hint">For example: Writer and editor{me.authorPage === false ? '' : ', Mayobe Bros'}. {LIMITS.roleLine[0]} to {LIMITS.roleLine[1]} characters.</p>
      {#if errors.roleLine}<p class="field-error" id="pf-roleLine-error">{errors.roleLine}</p>{/if}
    </div>
    <div class="field">
      <div class="label-row"><label for="pf-bio">Bio</label><span class="count" class:over={len(bio.trim()) > LIMITS.bio[1]}>{len(bio.trim())} / {LIMITS.bio[1]}</span></div>
      <textarea id="pf-bio" rows="6" bind:value={bio}
        aria-invalid={errors.bio ? 'true' : undefined} aria-describedby={describedBy('pf-bio-hint', errors.bio && 'pf-bio-error')}></textarea>
      <p class="hint" id="pf-bio-hint">{LIMITS.bio[0]} to {LIMITS.bio[1]} characters, in the third person: what you write about and how you check it.</p>
      {#if errors.bio}<p class="field-error" id="pf-bio-error">{errors.bio}</p>{/if}
    </div>

    <fieldset class="group">
      <legend class="label">Photo (optional)</legend>
      <div class="photo-row">
        <button id="pf-photo-btn" type="button" class="btn btn-secondary" onclick={choosePhoto} disabled={photoBusy}
          aria-describedby={describedBy('pf-photo-hint', errors.photo && 'pf-photo-error')}>{photo || savedUrl ? 'Choose another photo' : 'Choose photo'}</button>
        {#if photo}<button type="button" class="link-btn" onclick={removePhoto}>Remove photo</button>{/if}
      </div>
      <p class="hint" id="pf-photo-hint">JPEG, PNG or WebP up to 10 MB. The centre square is used, made 400 × 400.</p>
      <p class="status" role="status">{photoBusy ? 'Preparing the photo…' : photo ? `Photo ready: ${photo.px} × ${photo.px}, ${Math.ceil(photo.size / 1024)} KB` : savedUrl ? 'Your saved photo is shown.' : ''}</p>
      {#if errors.photo}<p class="field-error" id="pf-photo-error">{errors.photo}</p>{/if}
      <div class="field">
        <label for="pf-photoAlt">Photo alt text</label>
        <input id="pf-photoAlt" type="text" bind:value={photoAlt}
          aria-invalid={errors.photoAlt ? 'true' : undefined} aria-describedby={describedBy('pf-photoAlt-hint', errors.photoAlt && 'pf-photoAlt-error')} />
        <p class="hint" id="pf-photoAlt-hint">What the photo shows, for readers who cannot see it. Needed with a photo.</p>
        {#if errors.photoAlt}<p class="field-error" id="pf-photoAlt-error">{errors.photoAlt}</p>{/if}
      </div>
    </fieldset>

    <fieldset class="group">
      <legend class="label">Links (optional)</legend>
      {#each SOCIAL_KEYS as k (k)}
        {@const key = `social.${k}`}
        <div class="field">
          <label for={`pf-social-${k}`}>{SOCIAL_LABEL[k]}</label>
          <input id={`pf-social-${k}`} type="url" spellcheck="false" placeholder={k === 'twitter' ? 'https://x.com/…' : `https://${k}.com/…`} bind:value={social[k]}
            aria-invalid={errors[key] ? 'true' : undefined} aria-describedby={describedBy(errors[key] && `pf-social-${k}-error`)} />
          {#if errors[key]}<p class="field-error" id={`pf-social-${k}-error`}>{errors[key]}</p>{/if}
        </div>
      {/each}
    </fieldset>

    <button class="btn btn-primary" type="submit" disabled={busy || photoBusy}>{#if busy}<Loader label="Saving…" size="sm" inline status={false} />{:else}Save profile{/if}</button>
    {#if formError}<p class="form-error" id="pf-form-error" role="alert">{formError}</p>{/if}
  </form>

  <aside class="preview" aria-labelledby="pv-title">
    <h3 id="pv-title">Preview</h3>
    <p class="hint">As it appears on an article.</p>
    <div class="pv-hero">
      <p class="pv-title">Your next article’s title</p>
      <div class="post-meta">
        <span class="meta-item"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg> <span class="pv-link">{shownName}</span></span>
        <span class="meta-item">{today}</span>
      </div>
    </div>
    <div class="post">
      <div class="author-box">
        <span class="ap-ring ap-sm">
          {#if shownPhoto}
            <img class="ap-avatar ap-photo" src={shownPhoto} alt={photoAlt.trim() || `Portrait of ${shownName}`} width="256" height="256" />
          {:else}
            <span class="ap-avatar" aria-hidden="true">{initials}</span>
          {/if}
        </span>
        <div>
          <p class="author-name">Written by <span class="pv-link">{shownName}</span>{#if shownRole}<span class="author-role">{shownRole}</span>{/if}</p>
          <p>{shownBio}</p>
          <span class="author-more">All articles by {shownName} →</span>
        </div>
      </div>
    </div>
  </aside>
</div>

<style>
  .profile { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 26rem); gap: 2.5rem; align-items: start; }
  .group { margin: 0.5rem 0 1.25rem; padding: 0; border: 0; display: grid; gap: 0.5rem; }
  .group legend { margin-bottom: 0.5rem; }
  .photo-row { display: flex; gap: 1rem; align-items: center; }
  .preview { position: sticky; top: 1rem; align-self: start; }
  .preview h3 { margin: 0; font-size: 1rem; }
  .preview .hint { margin-bottom: 0.75rem; }
  .pv-hero { padding: 1.5rem 1.25rem 1.25rem; border-radius: var(--radius) var(--radius) 0 0; background: #0a1a55; color: #ffffff; }
  .pv-title { margin: 0; font-size: 1.25rem; font-weight: 500; line-height: 1.25; }
  .pv-link { color: inherit; font-weight: 500; }
  .author-name .pv-link { color: var(--link); }
  @media (max-width: 62rem) { .profile { grid-template-columns: 1fr; } .preview { position: static; } }
</style>
