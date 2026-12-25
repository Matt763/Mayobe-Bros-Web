<script lang="ts">
  // "Video" in the editor: choose a video file, make it small (WebM, at most 8 MB, 720 p or 480 p, no sound unless asked) with ffmpeg
  // in main, see the progress, then upload it with its poster picture to this draft and put the site's own ::video line at the cursor.
  // The path of the file never reaches this screen; the poster goes through the same picture module as every picture.
  import { onMount, onDestroy } from 'svelte';
  import { siteCms, safe } from '../lib/cms';
  import { toWebp, kb, PICTURE_TEXT } from '../lib/picture';
  import { VIDEO_TEXT as T, videoNames, videosInBody, videoLine, captionProblem, videoFailure, type VideoToolsView, type VideoStateView } from '../lib/video';
  import Button from '../ui/Button.svelte';
  import Loader from '../ui/Loader.svelte';
  // This screen's calls stay with the website it was made on, also the ones made later (lib/cms.ts siteCms).
  const cms = siteCms();

  let {
    slug, taken, body, ensureDraft, onMedia, onInsert,
  }: {
    slug: string;
    /** Picture names already used (the site's, this draft's, the text's). */
    taken: Set<string>;
    body: string;
    ensureDraft: () => Promise<string | null>;
    onMedia: (name: string, url: string | null) => void;
    onInsert: (line: string) => void;
  } = $props();

  let tools = $state<VideoToolsView | null>(null);
  let picked = $state<{ name: string; size: number } | null>(null);
  let height = $state<720 | 480>(720);
  let keepSound = $state(false);
  let caption = $state('');
  let touched = $state(false);
  let run = $state<VideoStateView>({ state: 'idle' });
  let busy = $state<'pick' | 'making' | 'uploading' | ''>('');
  let error = $state('');
  let added = $state(false);
  let gone = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  const capProblem = $derived(touched ? captionProblem(caption) : '');

  onMount(async () => {
    let t: unknown = null;
    try {
      t = await cms.video('tools');
    } catch {
      t = null;
    }
    if (!gone) tools = (t && typeof t === 'object' && 'found' in (t as object) ? t : { found: false, webm: false, mp4: false, sound: false }) as VideoToolsView;
  });
  onDestroy(() => {
    gone = true;
    if (timer) clearInterval(timer);
    void cms.video('discard'); // the picked file and anything made are forgotten
  });

  async function pick() {
    if (busy) return;
    error = '';
    added = false;
    busy = 'pick';
    try {
      const r = (await cms.video('pick')) as { name: string; size: number } | { error: string } | null;
      if (!r) return;
      if ('error' in r) {
        error = r.error === 'too_big' ? T.tooBigInput : T.notVideo;
        return;
      }
      picked = r;
      made = null;
      run = { state: 'idle' };
    } catch {
      error = T.failed;
    } finally {
      busy = '';
    }
  }

  async function poll() {
    const s = (await cms.video('status')) as VideoStateView;
    if (!gone && s && s.state === 'running') run = s;
  }

  async function make(h: 720 | 480 = height) {
    touched = true;
    if (busy || !picked || captionProblem(caption)) return;
    height = h;
    error = '';
    added = false;
    made = null;
    busy = 'making';
    run = { state: 'running', percent: 0, step: 'Reading the video' };
    timer = setInterval(() => void poll(), 400);
    try {
      run = (await cms.video('start', { height: h, keepSound: keepSound && !!tools?.sound })) as VideoStateView;
    } catch {
      run = { state: 'failed', error: 'failed' };
    } finally {
      if (timer) clearInterval(timer);
      timer = null;
      busy = '';
    }
  }

  async function cancel() {
    await cms.video('cancel');
  }

  type Made = { webm: Uint8Array; poster: Uint8Array };
  let made: Made | null = null;
  async function add() {
    if (busy || run.state !== 'done') return;
    error = '';
    const names = videoNames(slug, videosInBody(body), taken);
    if (!names) {
      error = T.slugFirst;
      return;
    }
    busy = 'uploading';
    try {
      made ??= (await cms.video('take')) as Made | null; // main gives them once: kept here until they are on the server
      const files = made;
      if (!files) {
        error = T.failed;
        return;
      }
      const draftId = await ensureDraft();
      if (!draftId) {
        error = T.noDraft;
        return;
      }
      // the poster is a picture like any other: through the one module (budget 150 KB, 1280 px), then the picture route
      let poster;
      try {
        poster = await toWebp(new Blob([files.poster as Uint8Array<ArrayBuffer>], { type: 'image/webp' }), { kind: 'poster' });
      } catch {
        error = PICTURE_TEXT.unreadable;
        return;
      }
      const pBytes = new Uint8Array(await poster.blob.arrayBuffer());
      const v = await safe(() => cms.call('media.put', { draftId, name: names.webm }, files.webm));
      if (!v.ok) {
        error = v.error === 'too_many_files' || v.error === 'files_too_large' ? 'This post already holds as much video as it can.' : T.uploadFailed;
        return;
      }
      const p = await safe(() => cms.call('media.put', { draftId, name: names.poster }, pBytes));
      if (!p.ok) {
        await safe(() => cms.call('media.delete', { draftId, name: names.webm }));
        error = T.uploadFailed;
        return;
      }
      made = null;
      onMedia(names.poster, null);
      onInsert(videoLine(caption, names.webm, names.poster));
      added = true;
      run = { state: 'idle' };
      picked = null;
      caption = '';
      touched = false;
    } catch {
      error = T.uploadFailed;
    } finally {
      busy = '';
    }
  }
</script>

<section class="video" aria-labelledby="video-title" data-testid="video-picker">
  <h3 id="video-title">{T.title}</h3>
  {#if tools === null}
    <p class="status" role="status"><Loader label="Looking for ffmpeg" size="sm" inline /></p>
  {:else if !tools.found}
    <p class="err" role="alert" data-testid="video-noffmpeg">{T.noFfmpeg}</p>
  {:else if !tools.webm}
    <p class="err" role="alert">{T.noEncoder}</p>
  {:else}
    <p class="hint">{T.intro}</p>
    <div class="row">
      <Button variant="secondary" icon="video" disabled={busy !== ''} onclick={pick}>{picked ? T.chooseAnother : T.choose}</Button>
      {#if picked}<span class="muted" data-testid="video-picked">{picked.name}, {kb(picked.size)}</span>{/if}
    </div>

    {#if picked}
      <fieldset class="opts" disabled={busy !== ''}>
        <legend class="visually-hidden">Video size</legend>
        <label><input type="radio" name="video-height" checked={height === 720} onchange={() => (height = 720)} /> {T.size720}</label>
        <label><input type="radio" name="video-height" checked={height === 480} onchange={() => (height = 480)} /> {T.size480}</label>
        <label class="check"><input type="checkbox" bind:checked={keepSound} disabled={!tools.sound} /> {T.sound}</label>
      </fieldset>
      <div class="field">
        <label for="video-caption">{T.caption}</label>
        <input id="video-caption" type="text" bind:value={caption} onblur={() => (touched = true)} maxlength="300" autocomplete="off"
          aria-describedby="video-caption-hint{capProblem ? ' video-caption-err' : ''}" aria-invalid={capProblem ? 'true' : undefined} />
        <p class="hint" id="video-caption-hint">{T.captionHint}</p>
        {#if capProblem}<p class="err" id="video-caption-err">{capProblem}</p>{/if}
      </div>

      {#if run.state === 'done'}
        <div class="result" role="status" data-testid="video-result">
          <span>Ready</span><span>{run.width} x {run.height} px</span><span>WebM {kb(run.webm)}</span><span>Poster {kb(run.poster)}</span>
        </div>
        <div class="row">
          <Button icon="upload" disabled={busy !== ''} onclick={add}>{busy === 'uploading' ? T.uploading : T.add}</Button>
        </div>
      {:else}
        <div class="row">
          <Button icon="video" disabled={busy !== ''} onclick={() => make()}>{busy === 'making' ? T.converting : T.convert}</Button>
          {#if busy === 'making'}<Button variant="ghost" onclick={cancel}>{T.cancel}</Button>{/if}
        </div>
      {/if}

      {#if run.state === 'running'}
        <div class="progress" role="status" data-testid="video-progress">
          <progress max="100" value={run.percent} aria-label="Making the video"></progress>
          <span>{run.step}, {run.percent}%</span>
        </div>
      {:else if run.state === 'cancelled'}
        <p class="muted" role="status">{T.cancelled}</p>
      {:else if run.state === 'failed'}
        <p class="err" role="alert" data-testid="video-error">{videoFailure(run)}</p>
        {#if run.error === 'too_big' && height === 720}
          <div class="row"><Button variant="secondary" disabled={busy !== ''} onclick={() => make(480)}>Try 480 p</Button></div>
        {/if}
      {/if}
    {/if}
    {#if error}<p class="err" role="alert" data-testid="video-error">{error}</p>{/if}
    {#if added}<p class="ok" role="status">{T.uploaded}</p>{/if}
  {/if}
</section>

<style>
  .video { display: grid; gap: 0.5rem; border: 1px solid var(--t-border); border-radius: var(--radius); padding: 1rem; margin-bottom: 0.75rem; }
  h3 { margin: 0; font-size: 1rem; }
  .row { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; }
  .opts { border: 0; padding: 0; margin: 0; display: flex; flex-wrap: wrap; gap: 0.5rem 1.25rem; }
  .field { display: grid; gap: 0.25rem; }
  .hint, .muted { color: var(--t-text-muted); font-size: 0.875rem; margin: 0; }
  .err { color: var(--err); margin: 0; font-weight: 500; }
  .ok { margin: 0; font-weight: 500; }
  .result { display: flex; flex-wrap: wrap; gap: 0.5rem 1rem; font-weight: 500; }
  .progress { display: grid; gap: 0.25rem; }
  progress { width: 100%; max-width: 24rem; }
</style>
