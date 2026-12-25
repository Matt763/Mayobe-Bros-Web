<script lang="ts">
  // Ads (the owner only; the server refuses everyone else): the ads manager's setting of the CURRENT website, the key "ads" of its
  // settings file. The owner adds each ad once and the website places it; the rest of the page is where, how many and on which
  // pages. All reading and every change is in lib/ads.ts (the websites' own rules); this screen keeps the newest setting, asks the
  // server and says what it answered. A pasted tag is never run, framed or drawn here, and only its fields are kept.
  // ONE Save for the page: it asks for the authenticator OTP when the server says so, a refused value's reasons stand at the head
  // of the part they belong to, and the build is followed here. Leaving with changes asks first (lib/unsaved.ts).
  // AdSense is another, older setting and is not part of this screen.
  import { onMount, onDestroy } from 'svelte';
  import { siteCms, safe } from '../lib/cms';
  import { siteNow } from '../lib/sites';
  import { SITE_ORIGIN } from '../lib/publish';
  import { saveFailure, SITE_SETTINGS_TEXT } from '../lib/siteSettings';
  import { guardUnsaved } from '../lib/unsaved';
  import {
    ADS_TEXT as T, AUTO_INFO, AUTO_ORDER, LIMITS, PAGE_INFO, VIDEO_INFO, VIDEO_NUMBERS,
    asAds, asAdsGroup, asAdsSaved, errorsByPart, fieldErrors, localErrors, pagesOf, rangeText, sameAds, setAuto, setVideo, stateLine, stillOff, todo, turnOn, videoNumber,
    type Ads, type AdsSaved, type AutoTag, type PartId, type TodoId, type VideoNumber, type VideoTag,
  } from '../lib/ads';
  import PageHeader from '../ui/PageHeader.svelte';
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';
  import Loader from '../ui/Loader.svelte';
  import Switch from '../ui/Switch.svelte';
  import BuildStatus from '../components/BuildStatus.svelte';
  import Part from '../components/ads/Part.svelte';
  import YourAds from '../components/ads/YourAds.svelte';
  import WhereAds from '../components/ads/WhereAds.svelte';
  import SideAds from '../components/ads/SideAds.svelte';
  import TagField from '../components/ads/TagField.svelte';
  import StepUpDialog from './StepUpDialog.svelte';
  // This screen's calls stay with the website it was made on, also the ones made later (lib/cms.ts siteCms).
  const cms = siteCms();
  // the website this screen was made for (the shell makes the screen again when the website changes)
  const site = siteNow();
  const siteKind = site?.kind ?? 'mayobe';
  const siteName = site?.name ?? 'this website';
  const origin = site?.origin ?? SITE_ORIGIN;
  const pages = pagesOf(siteKind);

  let saved = $state.raw<Ads | null>(null);
  let draft = $state.raw<Ads | null>(null);
  let rev = $state('');
  let loading = $state(true);
  let loadError = $state('');
  let notReady = $state(false);
  let saving = $state(false);
  let failure = $state('');
  let conflict = $state.raw<{ ads: Ads; rev: string } | null>(null);
  let result = $state.raw<AdsSaved | null>(null);
  // the reasons of the last refused save, and the value they were given for (a change of the value puts them away)
  let refused = $state.raw<{ for: Ads; errors: Record<string, string> } | null>(null);
  let tried = $state(false);
  let firstOn = $state(false);
  let stepAsk = $state<((ok: boolean) => void) | null>(null);
  let numbers = $state<Record<VideoNumber, string>>({ skipAfter: '', everyMinutes: '', perVisit: '', minSeconds: '' });
  let pool: ReturnType<typeof YourAds> | undefined = $state();
  let gone = false;

  const numbersOk = $derived(VIDEO_NUMBERS.every((k) => videoNumber(k, numbers[k]) !== null));
  // a number that is being typed wrong counts as a change too: leaving asks, and Save says what is wrong with it
  const dirty = $derived(!!draft && !!saved && (!sameAds(saved, draft) || !numbersOk));
  const errors = $derived(draft && tried ? { ...(refused && sameAds(refused.for, draft) ? refused.errors : {}), ...localErrors(draft, siteKind) } : {});
  const byPart = $derived(draft ? errorsByPart(errors, draft) : {});
  const firstBad = $derived((['master', 'pool', 'where', 'side', 'pages', 'auto', 'video'] as PartId[]).find((p) => byPart[p]?.length || (p === 'video' && !numbersOk)));
  // "Some values need fixing" goes away with the last of them, without another press of Save
  const said = $derived(failure === T.fix && numbersOk && !Object.keys(errors).length ? '' : failure);
  const steps = $derived(draft ? todo(draft, siteKind) : []);

  function take(ads: Ads, r: string) {
    saved = ads;
    draft = ads;
    rev = r;
    for (const k of VIDEO_NUMBERS) numbers[k] = String(ads.video[k]);
  }
  /** The newest setting; what was said about the last save is about an older one. */
  function change(next: Ads) {
    draft = next;
    result = null;
    if (failure !== T.fix && !conflict) failure = '';
  }

  async function load() {
    loading = !draft;
    loadError = '';
    notReady = false;
    const r = await safe(() => cms.call('site.get'));
    if (gone) return;
    loading = false;
    if (!r.ok) {
      loadError = r.status === 403 ? T.notOwner : r.status === 503 || r.error === 'catalog_unavailable' ? T.unreachable : T.loadFailed;
      return;
    }
    const g = asAdsGroup(r.data);
    if (!g) loadError = T.loadFailed;
    else if (g.state === 'ok') take(g.ads, g.rev);
    else if (g.state === 'missing') notReady = true;
    else loadError = g.state === 'none' ? T.notOwner : T.unknown;
  }

  async function save() {
    if (!draft || saving) return;
    tried = true;
    failure = '';
    conflict = null;
    result = null;
    refused = null;
    const values = draft;
    if (!numbersOk || Object.keys(localErrors(values, siteKind)).length) {
      failure = T.fix;
      return;
    }
    saving = true;
    try {
      for (let turn = 0; turn < 2; turn++) {
        const r = await safe(() => cms.call('site.put', { group: 'ads' }, { rev, values: { ads: values } }));
        if (gone) return;
        if (r.ok) {
          const s = asAdsSaved(r.data);
          if (!s) {
            failure = T.unread;
            return;
          }
          saved = values; // what the website holds now
          tried = false;
          firstOn = false;
          await fresh();
          result = s;
          return;
        }
        const f = saveFailure(r);
        if (f.kind === 'step_up' && turn === 0) {
          // the authenticator OTP, then the same save once more
          const ok = await new Promise<boolean>((resolve) => (stepAsk = resolve));
          stepAsk = null;
          if (gone) return;
          if (ok) continue;
          failure = SITE_SETTINGS_TEXT.stepUpNeeded;
          return;
        }
        if (f.kind === 'invalid') {
          refused = { for: values, errors: fieldErrors(f.fields) };
          failure = T.fix;
        } else if (f.kind === 'conflict') {
          const live = asAds(f.live?.ads);
          conflict = live && f.rev ? { ads: live, rev: f.rev } : null;
          failure = T.conflict;
        } else failure = f.message;
        return;
      }
    } finally {
      saving = false;
    }
  }
  /** After a save: the stored value and its new revision. What was typed while it was saving stays. */
  async function fresh() {
    const sent = saved;
    const r = await safe(() => cms.call('site.get'));
    if (gone) return;
    const g = r.ok ? asAdsGroup(r.data) : null;
    if (g?.state !== 'ok') return;
    if (draft === sent) take(g.ads, g.rev);
    else {
      saved = g.ads;
      rev = g.rev;
    }
  }
  function back(to: { ads: Ads; rev: string } | null) {
    if (!to) return;
    take(to.ads, to.rev);
    conflict = null;
    failure = '';
    tried = false;
    firstOn = false;
  }

  // ---------- the switches and the numbers ----------
  function master(on: boolean) {
    if (!draft) return;
    const next = turnOn(draft, on, siteKind);
    firstOn = on && !sameAds(next.pages, draft.pages);
    change(next);
  }
  function typed(k: VideoNumber) {
    const v = videoNumber(k, numbers[k]);
    if (v !== null && draft) change({ ...draft, video: { ...draft.video, [k]: v } });
    else result = null;
  }

  // ---------- links to a part of the page (at once: the page is long, and a long glide is not calm) ----------
  async function show(part: PartId, focus = `ads-${part}-title`) {
    document.getElementById(`ads-${part}`)?.scrollIntoView({ block: 'start' });
    document.getElementById(focus)?.focus({ preventScroll: true });
  }
  async function step(id: TodoId) {
    if (id === 'on') document.querySelector<HTMLElement>('[data-testid="ads-switch-on"]')?.focus();
    else if (id === 'pages') await show('pages');
    else {
      await pool?.add();
      await show('pool', 'ads-add-tag');
    }
  }

  onDestroy(guardUnsaved(() => dirty));
  onMount(() => void load());
  onDestroy(() => {
    gone = true;
    stepAsk?.(false);
    saved = draft = null; // nothing stays behind on sign-out or on another website
  });
</script>

<div class="ads-page">
  <PageHeader title={T.title} />

  {#if loading}
    <p class="line" role="status"><Loader label={T.loading} size="sm" inline /></p>
  {:else if loadError}
    <div class="fail" role="alert" data-testid="ads-load-error">
      <p class="line err">{loadError}</p>
      <div><Button variant="secondary" icon="refresh-cw" onclick={() => load()}>{T.retry}</Button></div>
    </div>
  {:else if notReady}
    <section class="master flat" data-testid="ads-not-ready">
      <h2 class="state">{T.notReady}</h2>
      <p class="muted-line">{T.notReadyNote}</p>
    </section>
  {:else if draft && saved}
    {@const d = draft}
    <!-- 1 and 2: the state in one sentence, the website's own switch, and what is left to do -->
    <section class="master flat" id="ads-master" aria-labelledby="ads-master-title" data-testid="ads-master">
      <div class="top">
        <h2 class="state" id="ads-master-title" tabindex="-1" data-testid="ads-line">{stateLine(d, siteKind, saved.on)}</h2>
        <div class="turn">
          <span class="turn-name" aria-hidden="true">{T.master.replace('this website', siteName)}</span>
          <Switch checked={d.on} label={T.master.replace('this website', siteName)} describedBy="ads-master-title" onchange={master} data-testid="ads-switch-on" />
        </div>
      </div>
      {#if firstOn}<p class="muted-line" role="status" data-testid="ads-first-on">{T.firstOn}</p>{/if}
      {#each byPart.master ?? [] as e (e)}<p class="field-error">{e}</p>{/each}
      {#if steps.some((s) => !s.done)}
        <div class="todo" data-testid="ads-todo">
          <p id="ads-todo-h">{T.todoLead}</p>
          <ol aria-labelledby="ads-todo-h">
            {#each steps as s, i (s.id)}
              <li>
                {#if s.done}
                  <span class="step done"><Icon name="circle-check" size={20} label="Done" />{T.todo[s.id]}</span>
                {:else}
                  <button type="button" class="step" data-testid="ads-step-{s.id}" onclick={() => step(s.id)}><span class="num" aria-hidden="true">{i + 1}</span>{T.todo[s.id]}</button>
                {/if}
              </li>
            {/each}
          </ol>
        </div>
      {/if}
    </section>

    <!-- 3 -->
    <YourAds bind:this={pool} ads={d} live={saved.on} {siteKind} errors={byPart.pool ?? []} onchange={change} ongo={(p) => show(p)} />
    <!-- 4 -->
    <WhereAds ads={d} {siteKind} errors={byPart.where ?? []} onchange={change} />
    <!-- 5 -->
    <SideAds ads={d} errors={byPart.side ?? []} onchange={change} />

    <!-- 6: the kinds of page -->
    <Part id="pages" title={T.pagesTitle} errors={byPart.pages ?? []}>
      {#if stillOff(d, siteKind)}
        <div class="stilloff" data-testid="ads-still-off">
          <p>{T.stillOff}</p>
          <Button variant="secondary" data-testid="ads-still-off-turn" onclick={() => { master(true); document.getElementById('ads-pages-title')?.focus({ preventScroll: true }); }}>{T.stillOffTurn}</Button>
        </div>
      {/if}
      <ul class="pages">
        {#each pages as k (k)}
          <li>
            <p class="words"><span class="name">{PAGE_INFO[k].label}</span><span class="note" id="ads-page-{k}-n">{PAGE_INFO[k].note}</span></p>
            <Switch checked={d.pages[k]} label="Ads on {PAGE_INFO[k].label}" describedBy="ads-page-{k}-n" onchange={(on) => change({ ...d, pages: { ...d.pages, [k]: on } })} data-testid="ads-switch-page-{k}" />
          </li>
        {/each}
      </ul>
      <p class="muted-line" data-testid="ads-never">{siteKind === 'mayobe' ? T.pagesNever : T.pagesNeverPlain}</p>
    </Part>

    <!-- 7: the formats that need no place -->
    <Part id="auto" title={T.autoTitle} lead={pages.includes('papers') ? T.autoLead : T.autoLeadPlain} errors={byPart.auto ?? []}>
      <ul class="formats">
        {#each AUTO_ORDER as s (s)}
          {@const a = d.auto[s]}
          <li data-testid="ads-format-{s}">
            <div class="words">
              <h3>{AUTO_INFO[s].label}</h3>
              <p class="note" id="ads-auto-{s}-n">{AUTO_INFO[s].what}{#if AUTO_INFO[s].warn}{' '}<strong>{AUTO_INFO[s].warn}</strong>{/if}</p>
            </div>
            <Switch checked={a.on} disabled={!a.tag} label={AUTO_INFO[s].label} describedBy={a.tag ? `ads-auto-${s}-n` : `ads-auto-${s}-first`} onchange={(on) => change({ ...d, auto: { ...d.auto, [s]: { ...a, on } } })} data-testid="ads-switch-auto-{s}" />
            <div class="its-tag"><TagField id="ads-auto-{s}" name={AUTO_INFO[s].label} slot={s} value={a.tag} onset={(t) => change(setAuto(d, s, t as AutoTag | null))} /></div>
            {#if !a.tag}<span class="visually-hidden" id="ads-auto-{s}-first">{T.tagFirst}</span>{/if}
          </li>
        {/each}
      </ul>
    </Part>

    <!-- 8: video adverts -->
    <Part id="video" title={T.videoTitle} lead={T.videoLead} errors={byPart.video ?? []}>
      {#snippet side()}
        <Switch checked={d.video.on} disabled={!d.video.tag} label={T.videoSwitch} describedBy={d.video.tag ? undefined : 'ads-video-first'} onchange={(on) => change({ ...d, video: { ...d.video, on } })} data-testid="ads-switch-video" />
      {/snippet}
      <TagField id="ads-video-tag" name={T.videoTitle} value={d.video.tag} onset={(t) => change(setVideo(d, t as VideoTag | null))} />
      {#if !d.video.tag}<span class="visually-hidden" id="ads-video-first">{T.videoFirst}</span>{/if}
      {#if d.video.on && !d.pages.post}<p class="warn" data-testid="ads-video-needs-posts">{T.videoNeedsPosts}</p>{/if}
      <div class="numbers">
        {#each VIDEO_NUMBERS as k (k)}
          {@const bad = videoNumber(k, numbers[k]) === null}
          <div class="number">
            <label for="ads-video-{k}">{VIDEO_INFO[k].label}</label>
            <div class="number-row">
              <input id="ads-video-{k}" type="text" inputmode="numeric" autocomplete="off" maxlength="5" bind:value={numbers[k]} oninput={() => typed(k)} aria-invalid={bad ? 'true' : undefined}
                aria-describedby={bad ? `ads-video-${k}-e` : `ads-video-${k}-n`} />
              <span>{VIDEO_INFO[k].unit}</span>
            </div>
            {#if bad}<p class="field-error" id="ads-video-{k}-e">{rangeText(k)}</p>
            {:else}<p class="hint" id="ads-video-{k}-n">{VIDEO_INFO[k].note}. {LIMITS[k].least} to {LIMITS[k].most.toLocaleString('en')}.</p>{/if}
          </div>
        {/each}
      </div>
    </Part>

    <p class="muted-line consent">{T.consent}</p>

    {#if result?.state === 'published'}
      <div id="ads-progress" class="progress">
        {#key result.commit}<BuildStatus kind="site" commit={result.commit} title={T.title} url={origin} />{/key}
      </div>
    {/if}

    <!-- 9: the one Save. It stays in sight at the foot of the window while there is something to save or to say. -->
    <div class="savebar" class:afloat={dirty || !!said || saving || !!result} data-testid="ads-savebar">
      <div class="save-words">
        {#if said}
          <div role="alert" data-testid="ads-failure">
            <p class="bad">{said}</p>
            {#each byPart.save ?? [] as e (e)}<p class="field-error">{e}</p>{/each}
          </div>
        {:else}
          <p class="now" class:ok={!dirty && !!result} role="status" data-testid="ads-state">
            {#if saving}{T.saving}{:else if dirty}{T.changes}{:else if result?.state === 'published'}{T.saved}{:else if result?.state === 'unchanged'}{T.unchanged}{:else}{T.noChanges}{/if}
          </p>
          {#if stillOff(d, siteKind) && (dirty || result) && !saving}<p class="offnote" data-testid="ads-still-off-save">{T.stillOffSave}</p>{/if}
          {#if dirty && !saving}<p class="hint">{T.otp}</p>{/if}
        {/if}
      </div>
      <div class="save-acts">
        {#if conflict}<Button variant="secondary" icon="refresh-cw" data-testid="ads-use-live" onclick={() => back(conflict)}>{SITE_SETTINGS_TEXT.useLive}</Button>{/if}
        {#if said === T.fix && firstBad}<Button variant="secondary" data-testid="ads-show-bad" onclick={() => show(firstBad)}>{T.show}</Button>{/if}
        {#if result?.state === 'published' && !dirty}
          <Button variant="secondary" data-testid="ads-progress-go" onclick={() => { document.getElementById('ads-progress')?.scrollIntoView({ block: 'center' }); document.getElementById('bs-title')?.focus({ preventScroll: true }); }}>{T.progress}</Button>
        {:else}
          <Button variant="ghost" disabled={!dirty || saving} data-testid="ads-discard" onclick={() => back({ ads: saved!, rev })}>{T.discard}</Button>
          <Button variant="primary" icon="save" disabled={!dirty || saving} data-testid="ads-save" onclick={() => void save()}>{saving ? T.saving : T.save}</Button>
        {/if}
      </div>
    </div>
  {/if}
</div>

{#if stepAsk}
  <StepUpDialog onDone={() => stepAsk?.(true)} onCancel={() => stepAsk?.(false)} />
{/if}

<style>
  .ads-page { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1.25rem; max-width: 76rem; }
  .ads-page > :global(.ph) { margin-bottom: 0; }
  .line { margin: 0; display: flex; align-items: center; gap: 0.5rem; font-weight: 500; }
  .line.err { color: var(--err); }
  .fail { display: grid; gap: 0.75rem; }
  .muted-line { margin: 0; max-width: 46rem; font-size: 0.875rem; color: var(--t-text-muted); }

  .stilloff { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.75rem 1rem; padding-bottom: 1rem; }
  .stilloff p, .offnote { margin: 0; max-width: 40rem; font-size: 0.875rem; font-weight: 500; color: var(--t-warn); }

  /* the state in the serif, the switch at the right, what is left to do under them */
  .master { display: grid; gap: 1rem; padding: 1.5rem 1.75rem; border-radius: var(--radius-lg); min-width: 0; scroll-margin-top: calc(var(--topbar-h) + 1rem); }
  .top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.75rem 2rem; }
  /* a class twice, so it outranks the shell's rule for every h2 of a page */
  .master h2.state { flex: 1 1 20rem; min-width: 0; margin: 0; font-family: var(--font-display); font-size: 1.625rem; font-weight: 500; line-height: 1.25; letter-spacing: -0.01em; font-variant-numeric: lining-nums; text-wrap: balance; }
  .state:focus { outline: none; }
  .turn { display: flex; align-items: center; gap: 0.875rem; }
  .turn-name { font-weight: 500; }
  .todo { display: flex; flex-wrap: wrap; align-items: center; gap: 0.625rem 1rem; padding-top: 1rem; border-top: 1px solid var(--t-hairline); }
  .todo p { margin: 0; font-size: 0.9375rem; }
  .todo ol { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 0.5rem; }
  .step { display: inline-flex; align-items: center; gap: 0.5rem; min-height: 2.5rem; padding: 0.25rem 1rem 0.25rem 0.5rem; font: inherit; font-size: 0.9375rem; font-weight: 500; color: var(--t-text); border-radius: 999px; border: 1px solid var(--t-border); background: var(--t-surface-strong); }
  button.step { cursor: pointer; }
  button.step:hover { background: var(--t-hover); }
  button.step:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .num { display: grid; place-items: center; width: 1.625rem; height: 1.625rem; border-radius: 50%; background: var(--t-accent-soft); font-size: 0.875rem; font-weight: 600; font-variant-numeric: tabular-nums; }
  .step.done { border-color: transparent; background: none; color: var(--t-text-muted); font-weight: 400; }
  .step.done :global(.icon) { color: var(--t-ok); }

  .words { margin: 0; min-width: 0; display: grid; gap: 0.0625rem; }
  .name, .formats h3 { font-size: 0.9375rem; font-weight: 600; }
  .formats h3 { margin: 0; }
  .note { margin: 0; font-size: var(--fs-small); color: var(--t-text-muted); }
  .note strong { font-weight: 500; color: var(--t-warn); }
  .warn { margin: 0; font-size: 0.875rem; font-weight: 500; color: var(--t-warn); }
  .pages, .formats { list-style: none; margin: 0; padding: 0; }
  .pages { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 3rem; }
  .pages li { display: flex; align-items: center; justify-content: space-between; gap: 1rem; padding: 0.5rem 0; border-top: 1px solid var(--t-hairline); }
  .pages li:nth-child(-n + 2) { border-top: 0; }
  .formats li { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 0.5rem 1.5rem; padding: 1rem 0; border-top: 1px solid var(--t-hairline); }
  .formats li:first-child { border-top: 0; padding-top: 0; }
  .formats li:last-child { padding-bottom: 0; }
  .its-tag { grid-column: 1 / -1; min-width: 0; }

  .numbers { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 1.25rem 1.5rem; }
  .number { display: grid; gap: 0.375rem; align-content: start; min-width: 0; }
  .number label { font-size: 0.875rem; font-weight: 500; }
  .number-row { display: flex; align-items: center; gap: 0.5rem; font-size: 0.875rem; color: var(--t-text-muted); }
  .number-row input { width: 5rem; font-variant-numeric: tabular-nums; }
  .consent { padding-inline: 0.25rem; }
  .progress { scroll-margin-bottom: 6rem; }

  .savebar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.75rem 1.5rem; padding: 0.75rem 0.875rem 0.75rem 1.25rem; border-radius: var(--radius); background: var(--t-surface-strong); border: 1px solid var(--t-hairline); }
  .savebar.afloat { position: sticky; bottom: 1rem; z-index: 5; border-color: var(--t-border); box-shadow: var(--shadow-raised); }
  .save-words { flex: 1 1 15rem; min-width: 0; }
  .save-words p { margin: 0; }
  .now { font-weight: 500; }
  .now.ok { color: var(--t-ok); }
  .bad { font-weight: 500; color: var(--t-danger); }
  .save-acts { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-left: auto; }

  @media (max-width: 62rem) { .numbers { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
  @media (max-width: 44rem) {
    .master { padding: 1.25rem 1.125rem; }
    .pages, .numbers { grid-template-columns: minmax(0, 1fr); }
    .pages li:nth-child(2) { border-top: 1px solid var(--t-hairline); }
    .savebar { padding: 0.75rem; }
    .save-acts { margin-left: 0; }
  }
</style>
