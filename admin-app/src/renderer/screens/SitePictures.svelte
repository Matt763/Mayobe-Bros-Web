<script lang="ts">
  // The "Pictures" tab of the Website screen (owner and admin): every hero, page and category picture of the site. Choosing one
  // makes it a WebP at the hero budget (lib/picture.ts, 1920 px, 250 KB) and shows the size before and after and how close it is to
  // the original; "Publish this picture" sends it in ONE commit with the one changed picture path, and the build is followed here.
  import { onMount, onDestroy } from 'svelte';
  import { siteCms, safe } from '../lib/cms';
  import { SITE_ORIGIN } from '../lib/publish';
  import { toWebp, convertErrorOf, dataUrlOf, kb, ssimWords, PICTURE_TEXT, type Converted } from '../lib/picture';
  import { PICTURES_TEXT as T, asPictureView, groupSlots, toBase64, isBanner, pictureFailure, type PictureView } from '../lib/sitePictures';
  import Button from '../ui/Button.svelte';
  import Loader from '../ui/Loader.svelte';
  import BuildStatus from '../components/BuildStatus.svelte';
  // This screen's calls stay with the website it was made on, also the ones made later (lib/cms.ts siteCms).
  const cms = siteCms();

  let view = $state<PictureView | null>(null);
  let loading = $state(true);
  let loadError = $state('');
  let open = $state<string | null>(null); // the slot being changed
  let busy = $state<'making' | 'saving' | ''>('');
  let error = $state('');
  let made = $state<(Converted & { url: string; bytes: Uint8Array }) | null>(null);
  let done = $state<{ slot: string; commit: string; label: string } | null>(null);
  let gone = false;
  onDestroy(() => {
    gone = true;
    view = null;
  });

  const groups = $derived(view ? groupSlots(view.slots) : []);

  async function load() {
    loading = !view;
    loadError = '';
    const r = await safe(() => cms.call('site.pictures'));
    if (gone) return;
    loading = false;
    const v = r.ok ? asPictureView(r.data) : null;
    if (!v) loadError = T.loadFailed;
    else view = v;
  }
  onMount(() => void load());

  function reset() {
    made = null;
    error = '';
    open = null;
  }

  async function choose(slot: string) {
    if (busy) return;
    if (open !== slot) reset();
    open = slot;
    error = '';
    done = null;
    let pick;
    try {
      pick = await cms.pickPhoto();
    } catch {
      error = PICTURE_TEXT.unreadable;
      return;
    }
    if (!pick) return;
    if ('error' in pick) {
      error = pick.error === 'too_big' ? PICTURE_TEXT.fileTooBig : pick.error === 'too_large_px' ? PICTURE_TEXT.tooManyPx : PICTURE_TEXT.notImage;
      return;
    }
    busy = 'making';
    try {
      const out = await toWebp(new Blob([pick.bytes as Uint8Array<ArrayBuffer>], { type: pick.type }), { kind: 'hero' });
      if (gone) return;
      if (!isBanner(out.width, out.height)) {
        error = T.shapeBad;
        return;
      }
      made = { ...out, url: await dataUrlOf(out.blob), bytes: new Uint8Array(await out.blob.arrayBuffer()) };
    } catch (e) {
      error = convertErrorOf(e);
    } finally {
      busy = '';
    }
  }

  async function publish(slot: string, label: string) {
    if (!made || !view || busy) return;
    busy = 'saving';
    error = '';
    const r = await safe(() => cms.call('site.pictureSave', undefined, { slot, rev: view!.rev, bytes: toBase64(made!.bytes) }));
    if (gone) return;
    busy = '';
    if (!r.ok) {
      const f = pictureFailure(r);
      error = f.message;
      if (f.live) {
        view = f.live;
        reset();
        open = slot;
      }
      return;
    }
    const d = r.data as { state?: string; commit?: string } | null;
    if (d?.state === 'unchanged') {
      error = T.unchanged;
      return;
    }
    if (typeof d?.commit !== 'string') {
      error = 'The picture could not be published. Try again.';
      return;
    }
    done = { slot, commit: d.commit, label };
    reset();
    await load();
  }
</script>

<section class="card" aria-labelledby="site-pictures-title" data-testid="site-pictures">
  <h2 id="site-pictures-title">{T.title}</h2>
  <p class="muted">{T.subtitle}</p>

  {#if loading}
    <p class="line" role="status"><Loader label="Loading pictures" size="sm" inline /></p>
  {:else if loadError}
    <p class="line err" role="alert">{loadError}</p>
    <Button variant="secondary" icon="refresh-cw" onclick={() => load()}>Try again</Button>
  {:else if groups.length === 0}
    <p class="muted">{T.empty}</p>
  {:else}
    {#each groups as g (g.group)}
      <h3>{g.group}</h3>
      <ul class="slots">
        {#each g.slots as s (s.id)}
          <li class="slot" data-testid="slot-{s.id}">
            <img class="thumb" src="{SITE_ORIGIN}/{s.path}" alt="" loading="lazy" width="160" height="90" />
            <div class="body">
              <strong>{s.label}</strong>
              <span class="muted path">{s.path}</span>
              <div class="row">
                <Button variant="secondary" icon="image" disabled={busy !== ''} onclick={() => choose(s.id)}>{open === s.id && made ? T.change : T.choose}</Button>
              </div>

              {#if open === s.id}
                {#if busy === 'making'}<p class="status" role="status"><Loader label="Making the picture" size="sm" inline /></p>{/if}
                {#if error}<p class="line err" role="alert" data-testid="picture-error">{error}</p>{/if}
                {#if made}
                  <div class="result" role="status" data-testid="picture-made">
                    <img class="after" src={made.url} alt="The new version, as it will look on the site" width="320" />
                    <dl>
                      <div><dt>Before</dt><dd data-testid="made-before">{made.sourceWidth} x {made.sourceHeight} px, {kb(made.sourceBytes ?? 0)}</dd></div>
                      <div><dt>After</dt><dd data-testid="made-after">{made.width} x {made.height} px, {kb(made.blob.size)}, WebP</dd></div>
                      {#if made.ssim !== undefined}<div><dt>Match</dt><dd data-testid="made-ssim">{made.ssim.toFixed(3)}. {ssimWords(made.ssim)}</dd></div>{/if}
                    </dl>
                    <div class="row">
                      <Button icon="upload" disabled={busy !== ''} onclick={() => publish(s.id, s.label)}>{busy === 'saving' ? T.publishing : T.publish}</Button>
                      <Button variant="ghost" disabled={busy === 'saving'} onclick={reset}>{T.cancel}</Button>
                    </div>
                    {#if busy === 'saving'}<p class="status" role="status"><Loader label="Publishing" size="sm" inline /></p>{/if}
                  </div>
                {:else if !busy && !error}
                  <p class="muted">{T.chosenHint}</p>
                {/if}
              {/if}

              {#if done?.slot === s.id}
                {#key done.commit}
                  <BuildStatus kind="site" commit={done.commit} title={done.label} url={SITE_ORIGIN} />
                {/key}
              {/if}
            </div>
          </li>
        {/each}
      </ul>
    {/each}
  {/if}
</section>

<style>
  .card h2 { margin: 0 0 0.25rem; font-size: 1.125rem; }
  .card h3 { margin: 1.25rem 0 0.5rem; font-size: 0.9375rem; }
  .muted { color: var(--t-text-muted); font-size: 0.875rem; margin: 0; }
  .path { word-break: break-all; }
  .slots { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.75rem; }
  .slot { display: flex; gap: 1rem; align-items: flex-start; border: 1px solid var(--t-border); border-radius: var(--radius); padding: 0.75rem; }
  .thumb { width: 10rem; height: auto; aspect-ratio: 16 / 9; object-fit: cover; border-radius: var(--radius-sm); background: var(--t-surface-strong); flex: none; }
  .body { display: grid; gap: 0.25rem; min-width: 0; flex: 1; }
  .row { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; margin-top: 0.25rem; }
  .line { margin: 0; display: flex; align-items: center; gap: 0.5rem; font-weight: 500; }
  .line.err { color: var(--err); }
  .status { margin: 0.25rem 0 0; }
  .result { display: grid; gap: 0.5rem; margin-top: 0.5rem; }
  .after { max-width: 100%; height: auto; border-radius: var(--radius-sm); border: 1px solid var(--t-border); }
  dl { margin: 0; display: grid; gap: 0.25rem; }
  dl div { display: flex; gap: 0.5rem; flex-wrap: wrap; }
  dt { font-weight: 500; min-width: 4rem; }
  dd { margin: 0; }
  @media (max-width: 40rem) { .slot { flex-direction: column; } .thumb { width: 100%; } }
</style>
