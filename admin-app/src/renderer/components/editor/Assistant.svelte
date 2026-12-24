<script lang="ts">
  // The assistant of both editors: one side panel with five tabs (Write, Improve, Title and SEO, Share, Picture). Claude writes,
  // OpenAI is the second writer, Gemini makes the pictures; the keys are on the server and the work runs in main (src/main/ai.ts),
  // one job at a time. This panel starts a job, shows the text as it arrives, and hands a finished answer to the editor ONLY when
  // the writer presses a button: nothing is put into the article by itself. It stays in the page while it is closed, so an
  // answer that arrives meanwhile is there when it opens again. The pure parts and every sentence are in lib/ai.ts.
  import { onMount, onDestroy, tick, untrack } from 'svelte';
  import { get } from 'svelte/store';
  import { siteCms } from '../../lib/cms';
  import { me, editorFlush, openPage } from '../../lib/stores';
  import {
    AI_TABS, AI_WORDS, PART_TOOLS, REWRITE_LABEL, SHAPE_LABEL, TONES, TOOL_TITLE, textRequest, imageRequest, failureText, writerLine, noteParts, noteCount, previewOfHtml,
    bytesOfDataUrl, type AiInfo, type AiTab, type EditorText,
  } from '../../lib/ai';
  import { acceptedHtml } from '../../lib/wildlife';
  import { AI_REWRITE_MODES, AI_SHAPES, type AiData, type AiHeadlines, type AiProofread, type AiSeo, type AiShape, type AiSocial, type AiState, type AiTextTool, type AiTone, type AiUse, type AiWriter } from '../../../shared/ai';
  import Button from '../../ui/Button.svelte';
  import Icon from '../../ui/Icon.svelte';
  import Loader from '../../ui/Loader.svelte';
  import Dialog from '../../ui/Dialog.svelte';
  // This panel's calls, and its questions about the job, stay with the website it was made on (lib/cms.ts siteCms).
  const cms = siteCms();

  export type Range = { from: number; to: number; text: string };
  export type SeoKey = 'seoTitle' | 'metaDescription' | 'keywords' | 'excerpt';

  let {
    open,
    info,
    read,
    selection,
    heading,
    seoLabels,
    credit,
    canUsePictures = true,
    pictureNote = '',
    onClose,
    onInsert,
    onTitle,
    onSeo,
    onCorrection,
    onPicture,
  }: {
    open: boolean;
    /** What the server says is switched on for this person on this website. */
    info: AiInfo;
    /** The article as it is now. */
    read: () => EditorText;
    /** The selection in the text as it is now (from === to: only a cursor). */
    selection: () => Range;
    /** The heading above the cursor, for a section picture. */
    heading: () => string;
    /** The name of the field each search answer goes to. */
    seoLabels: Record<SeoKey, string>;
    /** Whether a picture needs a credit line here. */
    credit: boolean;
    /** False when this person cannot add a picture to this website: the Picture tab then only says so. */
    canUsePictures?: boolean;
    pictureNote?: string;
    onClose: () => void;
    /** Puts text into the article: at the cursor, over a range (when it still holds the text it had), or over everything.
     * Answers false when the range had changed and the text went to the cursor instead. */
    onInsert: (text: string, how: 'cursor' | 'range' | 'all', range?: Range) => boolean;
    onTitle: (title: string) => void;
    onSeo: (key: SeoKey, value: string | string[]) => void;
    /** Makes one correction in the article; false when the words are no longer there. */
    onCorrection: (original: string, suggestion: string) => boolean;
    /** Makes the picture a site picture and uses it; answers '' or the sentence to show. */
    onPicture: (picture: Blob, alt: string, credit: string, as: 'cover' | 'inline') => Promise<string>;
  } = $props();

  const owner = $derived($me?.role === 'owner');
  const html = $derived(info.format === 'html');

  let tab = $state<AiTab>('write');
  let job = $state<AiState>({ state: 'idle' });
  /** The tab the running job or the shown answer belongs to. */
  let jobTab = $state<AiTab>('write');
  let problem = $state('');
  let status = $state('');
  /** Said to a screen reader only: the answer itself is what a sighted person sees arrive. */
  let announce = $state('');
  type TextResult = { tool: AiTextTool; text: string; data: AiData | null; provider: AiWriter | null; second: boolean; cutOff: boolean; stopped: boolean };
  let result = $state<TextResult | null>(null);
  /** What an Improve job was started on: the selection it will replace, or null for the whole text. */
  let scope: Range | null = null;
  let hadScope = $state(false);
  let askAll = $state(false);
  let cleaned = $state(false);

  // Write
  let instruction = $state('');
  let tone = $state<AiTone | ''>('');
  // Picture
  let use = $state<AiUse>('cover');
  let shape = $state<AiShape>('16:9');
  let subject = $state('');
  let subjectTouched = false;
  let picture = $state<{ url: string } | null>(null);
  let alt = $state('');
  let creditText = $state('');
  let pictureBusy = $state<'' | 'cover' | 'inline'>('');
  // answers that are applied one by one
  let applied = $state<Record<string, 'done' | 'gone'>>({});
  let titleBefore = $state<string | null>(null);

  const running = $derived(job.state === 'running');
  const textRunning = $derived(job.state === 'running' && job.kind === 'text' ? job : null);
  const liveText = $derived(textRunning ? textRunning.text : (result?.text ?? ''));
  const liveTool = $derived(textRunning?.tool ?? result?.tool ?? null);
  const showResult = $derived((running && job.state === 'running' && job.kind === 'text') || !!result);
  const sel = $state({ n: 0 });

  // the text as it arrives: what was there, and the part that just came (it fades in)
  let settledLen = $state(0);
  $effect(() => {
    const n = liveText.length;
    if (n < settledLen) settledLen = 0;
    const t = setTimeout(() => (settledLen = n), 220);
    return () => clearTimeout(t);
  });

  async function refresh() {
    let st: AiState;
    try {
      st = await cms.ai('status');
    } catch {
      return;
    }
    if (st.state === 'running') {
      job = st;
      return;
    }
    if (st.state === 'done' && st.kind === 'text') {
      result = { tool: st.tool, text: st.text, data: st.data, provider: st.provider, second: st.second, cutOff: st.cutOff, stopped: false };
      applied = {};
      titleBefore = null;
      announce = `${TOOL_TITLE[st.tool]} ready.`;
      void cms.ai('clear');
    } else if (st.state === 'done') {
      const got = await cms.ai('take').catch(() => null);
      if (got?.kind === 'image') {
        picture = { url: got.url };
        alt = subject.trim();
        creditText = credit ? AI_WORDS.aiCredit : '';
        announce = 'The picture is ready.';
      } else problem = failureText({ kind: 'image', error: 'no_picture' }, owner);
    } else if (st.state === 'failed') {
      problem = failureText(st, owner);
      void cms.ai('clear');
    } else if (st.state === 'cancelled') {
      if (st.kind === 'text' && st.text && job.state === 'running' && job.kind === 'text') {
        result = { tool: job.tool, text: st.text, data: null, provider: job.provider, second: job.second, cutOff: false, stopped: true };
      }
      status = AI_WORDS.stoppedEmpty;
      void cms.ai('clear');
    }
    job = { state: 'idle' };
  }

  let off: (() => void) | null = null;
  onMount(() => {
    off = cms.on('app:ai-state', () => void refresh());
    void refresh();
  });
  onDestroy(() => {
    off?.();
    // leaving the editor: a job still running is given up, and nothing of it is kept in main
    void cms.ai('cancel').then(() => cms.ai('clear')).catch(() => {});
  });

  // opening: the subject of a picture follows the title until someone types one, and the count of selected characters is read
  $effect(() => {
    if (!open) return;
    // only opening runs this: what it reads (the tab, the picture's use) must not run it again and move the focus
    untrack(() => {
      look();
      void tick().then(() => document.getElementById(`ai-tab-${tab}`)?.focus({ preventScroll: true }));
    });
  });
  function look() {
    const s = selection();
    sel.n = s.to > s.from ? s.text.length : 0;
    if (!subjectTouched && !picture) subject = defaultSubject();
  }
  const defaultSubject = () => ((use === 'section' && heading()) || read().title).replace(/\s+/g, ' ').trim().slice(0, 400);

  function reset() {
    problem = '';
    status = '';
    announce = '';
    cleaned = false;
  }

  async function start(tool: AiTextTool, more: Parameters<typeof textRequest>[2] = {}) {
    if (running) return;
    reset();
    const e = read();
    const s = selection();
    const improving = tool === 'expand' || tool === 'rewrite' || tool === 'proofread';
    const asked = textRequest(tool, { ...e, selected: improving && s.to > s.from ? s.text : '' }, more);
    if (!asked.ok) {
      problem = asked.problem;
      return;
    }
    scope = improving && s.to > s.from ? s : null;
    hadScope = !!scope;
    result = null;
    jobTab = tab;
    settledLen = 0;
    const st = await cms.ai('start', asked.start).catch(() => null);
    if (!st || st.state === 'failed') {
      problem = failureText(st && st.state === 'failed' ? st : { kind: 'text', error: 'failed' }, owner);
      return;
    }
    job = st;
    await tick();
    document.getElementById('ai-stop')?.focus({ preventScroll: true });
  }

  async function makePicture() {
    if (running) return;
    reset();
    const asked = imageRequest(info.format, { subject, shape, use, heading: heading(), category: read().category });
    if (!asked.ok) {
      problem = asked.problem;
      document.getElementById('ai-subject')?.focus();
      return;
    }
    picture = null;
    jobTab = 'picture';
    const st = await cms.ai('start', asked.start).catch(() => null);
    if (!st || st.state === 'failed') {
      problem = failureText(st && st.state === 'failed' ? st : { kind: 'image', error: 'failed' }, owner);
      return;
    }
    job = st;
  }

  async function stop() {
    await cms.ai('cancel').catch(() => null);
    await refresh();
    await tick();
    document.getElementById(`ai-tab-${tab}`)?.focus({ preventScroll: true });
  }

  async function back() {
    result = null;
    picture = null;
    reset();
    look();
    await tick();
    document.getElementById(`ai-tab-${tab}`)?.focus({ preventScroll: true });
  }

  /** The answer as it goes into the article: an HTML answer only with what the website accepts. */
  function forArticle(text: string): string {
    if (!html) return text;
    const a = acceptedHtml(text);
    cleaned = a.changed;
    return a.html;
  }

  async function insert(how: 'cursor' | 'range' | 'all') {
    if (!result) return;
    const text = forArticle(result.text);
    const whereItWent = onInsert(text, how, how === 'range' ? (scope ?? undefined) : undefined);
    const wasCleaned = cleaned;
    result = null;
    scope = null;
    askAll = false;
    status = [whereItWent ? 'Added to the article.' : AI_WORDS.moved, wasCleaned ? AI_WORDS.htmlCleaned : ''].filter(Boolean).join(' ');
    await tick();
    document.getElementById(`ai-tab-${tab}`)?.focus({ preventScroll: true });
  }

  function useTitle(t: string) {
    if (titleBefore === null) titleBefore = read().title;
    onTitle(t.replace(/\s+/g, ' ').trim());
    status = 'Title changed.';
  }
  function undoTitle() {
    if (titleBefore === null) return;
    onTitle(titleBefore);
    titleBefore = null;
    status = 'The earlier title is back.';
  }

  const SEO_KEYS: SeoKey[] = ['seoTitle', 'metaDescription', 'excerpt', 'keywords'];
  function applySeo(seo: AiSeo, key: SeoKey) {
    onSeo(key, seo[key]);
    applied = { ...applied, [key]: 'done' };
  }
  function applyAllSeo(seo: AiSeo) {
    for (const k of SEO_KEYS) if ((Array.isArray(seo[k]) ? seo[k].length : seo[k]) && !applied[k]) applySeo(seo, k);
    status = 'Search fields filled in.';
  }

  function correct(c: AiProofread['corrections'][number], i: number) {
    applied = { ...applied, [`c${i}`]: onCorrection(c.original, c.suggestion) ? 'done' : 'gone' };
  }
  function correctAll(p: AiProofread) {
    p.corrections.forEach((c, i) => {
      if (!applied[`c${i}`]) correct(c, i);
    });
    const n = p.corrections.filter((_, i) => applied[`c${i}`] === 'done').length;
    status = `${n} correction${n === 1 ? '' : 's'} made.`;
  }

  let copiedKey = $state('');
  async function copy(key: string, text: string) {
    // the clipboard bridge takes 1,000 characters; a longer post is copied from its own box
    if (text.length <= 1000) await cms.copyText(text).catch(() => {});
    else {
      const box = document.getElementById(`ai-post-${key}`) as HTMLTextAreaElement | null;
      box?.select();
      document.execCommand('copy');
    }
    copiedKey = key;
    status = AI_WORDS.copied;
  }

  let altError = $state('');
  let creditError = $state('');
  async function usePicture(as: 'cover' | 'inline') {
    if (!picture || pictureBusy) return;
    problem = '';
    altError = alt.trim() ? '' : AI_WORDS.needAlt;
    creditError = credit && !creditText.trim() ? AI_WORDS.needCredit : '';
    if (altError || creditError) {
      document.getElementById(altError ? 'ai-alt' : 'ai-credit')?.focus();
      return;
    }
    const data = bytesOfDataUrl(picture.url);
    if (!data) {
      problem = failureText({ kind: 'image', error: 'no_picture' }, owner);
      return;
    }
    pictureBusy = as;
    let said = '';
    try {
      said = await onPicture(new Blob([data.bytes], { type: data.type }), alt.trim(), creditText.trim(), as);
    } catch {
      said = 'The picture could not be added. Try again.';
    }
    pictureBusy = '';
    if (said) {
      problem = said;
      return;
    }
    status = as === 'cover' ? 'The picture is the cover now.' : 'The picture is in the article.';
    if (as === 'inline') picture = null;
  }

  async function toSettings() {
    await get(editorFlush)?.().catch(() => false);
    openPage('settings');
  }

  function pickTab(id: AiTab, focus = false) {
    if (id !== tab) reset();
    tab = id;
    look();
    if (focus) void tick().then(() => document.getElementById(`ai-tab-${id}`)?.focus());
  }
  function tabKey(e: KeyboardEvent) {
    const at = AI_TABS.findIndex((t) => t.id === tab);
    const to = e.key === 'ArrowRight' ? at + 1 : e.key === 'ArrowLeft' ? at - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? AI_TABS.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    pickTab(AI_TABS[(to + AI_TABS.length) % AI_TABS.length].id, true);
  }
  function keys(e: KeyboardEvent) {
    if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('dialog[open]')) {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  }
  function setUse(u: AiUse) {
    use = u;
    shape = u === 'cover' ? '16:9' : '4:3';
    if (!subjectTouched) subject = defaultSubject();
  }

  const ready = $derived(tab === 'picture' ? info.image.ready : info.text.ready);
  const here = $derived(jobTab === tab);
  const parts = $derived(html ? [] : noteParts(liveText));
  const settledParts = $derived(html ? [] : noteParts(liveText.slice(0, settledLen)));
  const freshText = $derived(html ? '' : liveText.slice(settledLen));
  const notes = $derived(noteCount(liveText));
  const asHeadlines = (d: AiData | null) => d as AiHeadlines;
  const asSeo = (d: AiData | null) => d as AiSeo;
  const asProof = (d: AiData | null) => d as AiProofread;
  const asSocial = (d: AiData | null) => d as AiSocial;
  const SOCIAL: { key: keyof AiSocial['posts']; label: string }[] = [{ key: 'x', label: 'X' }, { key: 'facebook', label: 'Facebook' }, { key: 'linkedin', label: 'LinkedIn' }, { key: 'instagram', label: 'Instagram' }];
  const seoValue = (v: string | string[]) => (Array.isArray(v) ? v.join(', ') : v);
</script>

{#if askAll && result}
  <Dialog title={AI_WORDS.replaceAllTitle} describedBy="ai-all-text" onCancel={() => (askAll = false)}>
    <p class="ask" id="ai-all-text">{AI_WORDS.replaceAllText}</p>
    {#snippet actions()}
      <Button variant="secondary" onclick={() => (askAll = false)}>Cancel</Button>
      <Button variant="primary" onclick={() => insert('all')}>Replace everything</Button>
    {/snippet}
  </Dialog>
{/if}

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<aside class="assistant" id="assistant" aria-label="Assistant" hidden={!open} onkeydown={keys} data-testid="assistant">
  <header class="head">
    <h2><Icon name="sparkles" size={18} />Assistant</h2>
    <button type="button" class="close" aria-label="Close the assistant" title="Close (Esc)" onclick={onClose}><Icon name="x" size={18} /></button>
  </header>

  <div class="tabs" role="tablist" aria-label="What the assistant can do" tabindex="-1" onkeydown={tabKey}>
    {#each AI_TABS as t (t.id)}
      <button type="button" role="tab" class="tab" id="ai-tab-{t.id}" aria-selected={tab === t.id} aria-controls={tab === t.id ? 'ai-panel' : undefined}
        tabindex={tab === t.id ? 0 : -1} onclick={() => pickTab(t.id)}>{t.label}{#if running && jobTab === t.id && tab !== t.id}<span class="busy-dot" aria-hidden="true"></span><span class="visually-hidden"> (working)</span>{/if}</button>
    {/each}
  </div>

  <div class="scroll" role="tabpanel" id="ai-panel" aria-labelledby="ai-tab-{tab}">
    <p class="status" role="status" data-testid="ai-status">{status}</p>
    <p class="visually-hidden" role="status">{announce}</p>
    {#if problem}<p class="problem" role="alert" data-testid="ai-problem"><Icon name="circle-alert" size={16} /><span>{problem}</span></p>{/if}

    {#if !ready}
      <div class="off" data-testid="ai-off">
        <p>{tab === 'picture' ? (owner ? AI_WORDS.picturesOffOwner : AI_WORDS.picturesOffOther) : owner ? AI_WORDS.notSetUpOwner : AI_WORDS.notSetUpOther}</p>
        {#if owner}<Button variant="primary" icon="settings" onclick={toSettings}>{AI_WORDS.toSettings}</Button>{/if}
      </div>
    {:else if tab === 'picture'}
      {#if !canUsePictures}
        <div class="off" data-testid="ai-off"><p>{AI_WORDS.wildNoPictures}</p></div>
      {:else if running && job.state === 'running' && job.kind === 'image'}
        <div class="frame making" style:aspect-ratio={shape.replace(':', ' / ')} data-testid="ai-picture-making">
          <Loader label="Making the picture" size="sm" />
        </div>
        <div class="row"><Button id="ai-stop" icon="x" onclick={stop}>Stop</Button></div>
      {:else if picture}
        <div class="frame" data-testid="ai-picture"><img class="resolve" src={picture.url} alt="" /></div>
        <p class="by">Made by Gemini. Look closely before you use it.</p>
        <div class="field">
          <label for="ai-alt">Description</label>
          <input id="ai-alt" type="text" bind:value={alt} maxlength="300" aria-required="true" aria-invalid={altError ? 'true' : undefined} aria-describedby="ai-alt-hint{altError ? ' ai-alt-err' : ''}" oninput={() => (altError = '')} />
          <p class="hint" id="ai-alt-hint">Read aloud to people who cannot see the picture.</p>
          {#if altError}<p class="field-error" id="ai-alt-err">{altError}</p>{/if}
        </div>
        {#if credit}
          <div class="field">
            <label for="ai-credit">Credit</label>
            <input id="ai-credit" type="text" bind:value={creditText} maxlength="300" aria-required="true" aria-invalid={creditError ? 'true' : undefined} aria-describedby={creditError ? 'ai-credit-err' : undefined} oninput={() => (creditError = '')} />
            {#if creditError}<p class="field-error" id="ai-credit-err">{creditError}</p>{/if}
          </div>
        {/if}
        {#if pictureNote}<p class="hint">{pictureNote}</p>{/if}
        <div class="row">
          <Button variant="primary" icon="image" disabled={!!pictureBusy} onclick={() => usePicture('cover')}>{#if pictureBusy === 'cover'}<Loader label="Adding" size="sm" inline status={false} />{:else}Use as cover{/if}</Button>
          <Button icon="image-plus" disabled={!!pictureBusy} onclick={() => usePicture('inline')}>{#if pictureBusy === 'inline'}<Loader label="Adding" size="sm" inline status={false} />{:else}Insert in the article{/if}</Button>
          <Button variant="ghost" disabled={!!pictureBusy} onclick={back}>Make another</Button>
        </div>
      {:else}
        <fieldset class="seg" aria-label="Where the picture goes">
          <label class:on={use === 'cover'}><input type="radio" name="ai-use" checked={use === 'cover'} onchange={() => setUse('cover')} />Cover</label>
          <label class:on={use === 'section'}><input type="radio" name="ai-use" checked={use === 'section'} onchange={() => setUse('section')} />In the article</label>
        </fieldset>
        <div class="field">
          <label for="ai-subject">What it shows</label>
          <textarea id="ai-subject" rows="3" maxlength="400" value={subject} oninput={(e) => { subject = e.currentTarget.value.replace(/\n/g, ' '); subjectTouched = true; }}></textarea>
        </div>
        <fieldset class="shapes">
          <legend class="label">Shape</legend>
          {#each AI_SHAPES as s (s)}
            <label class:on={shape === s}><input type="radio" name="ai-shape" checked={shape === s} onchange={() => (shape = s)} /><span class="glyph" style:aspect-ratio={s.replace(':', ' / ')} aria-hidden="true"></span>{SHAPE_LABEL[s]}<span class="visually-hidden"> ({s.replace(':', ' to ')})</span></label>
          {/each}
        </fieldset>
        <div class="row"><Button variant="primary" icon="sparkles" disabled={running} onclick={makePicture}>Make the picture</Button></div>
      {/if}
    {:else if here && showResult}
      <section class="result" aria-labelledby="ai-result-title" data-testid="ai-result">
        <h3 id="ai-result-title">{liveTool ? TOOL_TITLE[liveTool] : ''}</h3>
        {#if textRunning}
          {#if textRunning.second}<p class="by" data-testid="ai-second">Claude could not answer this one. Asking OpenAI.</p>{/if}
          {#if liveText}
            <div class="preview" class:html data-testid="ai-preview" aria-live="off">
              {#if html}
                <!-- eslint-disable-next-line svelte/no-at-html-tags -- previewOfHtml lets through only rebuilt, allow-listed tags (lib/wildlife.ts previewHtml) -->
                {@html previewOfHtml(liveText)}
              {:else}{#each settledParts as p, i (i)}{#if p.note}<mark class="ai-note">{p.text}</mark>{:else}{p.text}{/if}{/each}{#key settledLen}<span class="fresh">{freshText}</span>{/key}{/if}
            </div>
          {:else}
            <p class="waiting"><Loader label={textRunning.tool === 'headlines' || textRunning.tool === 'seo' || textRunning.tool === 'proofread' || textRunning.tool === 'social' ? 'Thinking' : 'Writing'} size="sm" inline /></p>
          {/if}
          <div class="row"><Button id="ai-stop" icon="x" onclick={stop}>Stop</Button></div>
        {:else if result}
          {#if result.stopped}<p class="by" data-testid="ai-stopped">{AI_WORDS.stopped}</p>{/if}
          {#if result.cutOff}<p class="warn" data-testid="ai-cutoff"><Icon name="info" size={16} /><span>{AI_WORDS.stoppedEarly}</span></p>{/if}

          {#if result.tool === 'headlines'}
            {@const d = asHeadlines(result.data)}
            <ul class="ideas cascade" data-testid="ai-headlines">
              {#each d.headlines as h, i (i)}
                <li><button type="button" class="idea" onclick={() => useTitle(h.title)}><span class="idea-t">{h.title}</span>{#if h.why}<span class="idea-w">{h.why}</span>{/if}</button></li>
              {/each}
            </ul>
            <p class="hint">Press one to use it as the title.</p>
            <div class="row">{#if titleBefore !== null}<Button variant="ghost" icon="undo-2" onclick={undoTitle}>Put the earlier title back</Button>{/if}<Button variant="ghost" onclick={back}>Back</Button></div>
          {:else if result.tool === 'seo'}
            {@const d = asSeo(result.data)}
            <dl class="pairs" data-testid="ai-seo">
              {#each SEO_KEYS as k (k)}
                {#if seoValue(d[k])}
                  <div class="pair">
                    <dt>{seoLabels[k]}</dt>
                    <dd>{seoValue(d[k])}</dd>
                    {#if applied[k]}<span class="tick"><Icon name="check" size={15} />{AI_WORDS.applied}</span>
                    {:else}<Button size="sm" variant="ghost" onclick={() => applySeo(d, k)}>Apply<span class="visually-hidden"> {seoLabels[k]}</span></Button>{/if}
                  </div>
                {/if}
              {/each}
            </dl>
            <div class="row"><Button variant="primary" icon="check" onclick={() => applyAllSeo(d)}>Apply all</Button><Button variant="ghost" onclick={back}>Back</Button></div>
          {:else if result.tool === 'proofread'}
            {@const d = asProof(result.data)}
            {#if d.summary}<p class="summary">{d.summary}</p>{/if}
            {#if d.corrections.length}
              <ul class="fixes cascade" data-testid="ai-corrections">
                {#each d.corrections as c, i (i)}
                  <li class="fix">
                    <p class="change"><del>{c.original}</del><Icon name="chevron-right" size={14} /><ins>{c.suggestion}</ins></p>
                    {#if c.reason}<p class="why">{c.reason}</p>{/if}
                    {#if applied[`c${i}`] === 'done'}<span class="tick"><Icon name="check" size={15} />{AI_WORDS.applied}</span>
                    {:else if applied[`c${i}`] === 'gone'}<span class="tick gone">{AI_WORDS.notFound}</span>
                    {:else}<Button size="sm" variant="ghost" onclick={() => correct(c, i)}>Apply<span class="visually-hidden"> correction {i + 1}</span></Button>{/if}
                  </li>
                {/each}
              </ul>
              <div class="row"><Button variant="primary" icon="check" onclick={() => correctAll(d)}>Apply all</Button><Button variant="ghost" onclick={back}>Back</Button></div>
            {:else}
              <p class="summary" data-testid="ai-clean">{AI_WORDS.noMistakes}</p>
              <div class="row"><Button variant="ghost" onclick={back}>Back</Button></div>
            {/if}
          {:else if result.tool === 'social'}
            {@const d = asSocial(result.data)}
            <div class="posts" data-testid="ai-social">
              {#each SOCIAL as s (s.key)}
                <div class="post">
                  <div class="post-head"><label for="ai-post-{s.key}">{s.label}</label><Button size="sm" variant="ghost" icon={copiedKey === s.key ? 'check' : 'copy'} onclick={() => copy(s.key, d.posts[s.key])}>{copiedKey === s.key ? AI_WORDS.copied : 'Copy'}<span class="visually-hidden"> the {s.label} post</span></Button></div>
                  <textarea id="ai-post-{s.key}" readonly rows="4" value={d.posts[s.key]}></textarea>
                </div>
              {/each}
            </div>
            <div class="row"><Button variant="ghost" onclick={back}>Back</Button></div>
          {:else}
            <div class="preview done" class:html data-testid="ai-preview">
              {#if html}
                <!-- eslint-disable-next-line svelte/no-at-html-tags -- previewOfHtml lets through only rebuilt, allow-listed tags (lib/wildlife.ts previewHtml) -->
                {@html previewOfHtml(result.text)}
              {:else}{#each parts as p, i (i)}{#if p.note}<mark class="ai-note">{p.text}</mark>{:else}{p.text}{/if}{/each}{/if}
            </div>
            {#if notes}<p class="warn" data-testid="ai-notes"><Icon name="info" size={16} /><span>{notes === 1 ? 'One note marks something to check.' : `${notes} notes mark things to check.`}</span></p>{/if}
            <div class="row">
              {#if (result.tool === 'rewrite' || result.tool === 'expand') && hadScope}
                <Button variant="primary" icon="check" onclick={() => insert('range')}>Replace the selection</Button>
                <Button onclick={() => insert('cursor')}>Insert at the cursor</Button>
              {:else if result.tool === 'rewrite' || result.tool === 'expand'}
                <Button variant="primary" icon="check" onclick={() => (askAll = true)}>Replace everything</Button>
                <Button onclick={() => insert('cursor')}>Insert at the cursor</Button>
              {:else}
                <Button variant="primary" icon="check" onclick={() => insert('cursor')}>Insert at the cursor</Button>
                <Button variant="ghost" onclick={() => (askAll = true)}>Replace everything</Button>
              {/if}
              <Button variant="ghost" onclick={back}>Discard</Button>
            </div>
          {/if}
          {#if result.provider}<p class="by" data-testid="ai-by">{writerLine(result.provider, result.second)} {AI_WORDS.checkFacts}</p>{/if}
        {/if}
      </section>
    {:else if tab === 'write'}
      <div class="field">
        <label for="ai-instruction">What should it cover? <span class="opt">Optional</span></label>
        <textarea id="ai-instruction" rows="3" maxlength="600" bind:value={instruction} placeholder="The angle, the reader, what to leave out"></textarea>
      </div>
      <div class="field">
        <label for="ai-tone">Tone</label>
        <select id="ai-tone" bind:value={tone}>
          <option value="">The website’s own voice</option>
          {#each TONES as t (t)}<option value={t}>{t}</option>{/each}
        </select>
      </div>
      <div class="row"><Button variant="primary" icon="sparkles" disabled={running} onclick={() => start('draft', { instruction, tone })}>Write a draft from the title</Button></div>
      <p class="group-label" id="ai-parts">Or one part</p>
      <div class="chips" role="group" aria-labelledby="ai-parts">
        {#each PART_TOOLS as p (p.tool)}<Button size="sm" disabled={running} onclick={() => start(p.tool)}>{p.label}</Button>{/each}
      </div>
    {:else if tab === 'improve'}
      <p class="on-what" data-testid="ai-scope"><Icon name="text-search" size={16} />{sel.n ? `Works on the selected text (${sel.n.toLocaleString('en-US')} characters)` : 'Works on the whole text. Select a part to change only that.'}</p>
      <div class="chips" role="group" aria-label="Change the wording">
        {#each AI_REWRITE_MODES as m (m)}<Button size="sm" variant={m === 'improve' ? 'primary' : 'secondary'} disabled={running} onclick={() => start('rewrite', { mode: m })}>{REWRITE_LABEL[m]}</Button>{/each}
        <Button size="sm" disabled={running} onclick={() => start('expand')}>Expand</Button>
      </div>
      <p class="group-label">Mistakes</p>
      <div class="chips"><Button size="sm" icon="text-search" disabled={running} onclick={() => start('proofread')}>Proofread</Button></div>
    {:else if tab === 'seo'}
      <div class="stack">
        <Button variant="primary" icon="sparkles" disabled={running} onclick={() => start('headlines')}>Suggest headlines</Button>
        <Button icon="search" disabled={running} onclick={() => start('seo')}>Suggest search fields</Button>
      </div>
    {:else}
      <div class="stack"><Button variant="primary" icon="share-2" disabled={running} onclick={() => start('social')}>Write social posts</Button></div>
      <p class="hint">For X, Facebook, LinkedIn and Instagram. You copy them; nothing is posted.</p>
    {/if}
  </div>
</aside>

<style>
  /* a sheet at the right edge, under the top bar: the text stays reachable beside it (a selection is made there) */
  .assistant {
    position: fixed; top: var(--topbar-h); right: 0; bottom: 0; z-index: 40; width: min(var(--assistant-w), 100vw - 1.5rem); display: flex; flex-direction: column;
    color: var(--t-text); background: var(--t-surface); border-left: 1px solid var(--t-hairline); box-shadow: var(--shadow-float);
  }
  .assistant[hidden] { display: none; }
  @media (prefers-reduced-motion: no-preference) {
    .assistant:not([hidden]) { animation: ai-in var(--dur-enter) var(--ease) backwards; }
    .fresh { animation: ai-arrive var(--dur-small) var(--ease-move) backwards; }
    .resolve { animation: ai-resolve var(--dur-page) var(--ease) backwards; }
    .preview { animation: mbx-fade var(--dur-small) var(--ease-move) backwards; }
  }
  @keyframes ai-in { from { opacity: 0; transform: translateX(18px); } }
  @keyframes ai-arrive { from { opacity: 0.25; } }
  @keyframes ai-resolve { from { opacity: 0; transform: scale(0.97); } }

  .head { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; padding: 0.875rem 0.75rem 0.5rem 1.25rem; }
  .head h2 { display: flex; align-items: center; gap: 0.5rem; margin: 0; font-family: var(--font-display); font-size: 1.375rem; font-weight: 500; letter-spacing: -0.012em; }
  .head h2 :global(.icon) { color: var(--t-nav-active); }
  .close { display: grid; place-items: center; width: 2.25rem; height: 2.25rem; color: var(--t-text); background: transparent; border: 0; border-radius: var(--radius-sm); cursor: pointer; }
  .close:hover { background: var(--t-hover); }
  .close:focus-visible { outline: 2px solid var(--t-focus); outline-offset: -2px; }

  .tabs { flex: none; display: flex; flex-wrap: wrap; gap: 0 0.125rem; padding: 0 0.75rem; border-bottom: 1px solid var(--t-hairline); }
  .tabs:focus { outline: none; }
  .tab {
    position: relative; display: inline-flex; align-items: center; gap: 0.375rem; min-height: 2.5rem; padding: 0 0.5rem; font: inherit; font-size: var(--fs-small); font-weight: 500;
    white-space: nowrap; color: var(--t-text-muted); background: none; border: 0; border-radius: var(--radius-sm) var(--radius-sm) 0 0; cursor: pointer;
  }
  .tab:hover { color: var(--t-text); background: var(--t-hover); }
  .tab[aria-selected='true'] { color: var(--t-text); }
  .tab::after { content: ''; position: absolute; left: 0.5rem; right: 0.5rem; bottom: -1px; height: 2px; border-radius: 2px; background: var(--t-accent-fill); opacity: 0; }
  .tab[aria-selected='true']::after { opacity: 1; }
  .tab:focus-visible { outline: 2px solid var(--t-focus); outline-offset: -2px; }
  .busy-dot { width: 0.375rem; height: 0.375rem; border-radius: 50%; background: var(--t-nav-active); }

  /* each part keeps its own height (a row of a grid may otherwise shrink a clipped part, such as the picture, to fit) */
  .scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 1rem 1.25rem 1.5rem; display: grid; grid-auto-rows: max-content; gap: 0.75rem; align-content: start; }
  .status { margin: 0; font-size: var(--fs-small); font-weight: 500; color: var(--t-ok); }
  .status:empty { display: none; }
  .problem, .warn { display: flex; align-items: flex-start; gap: 0.5rem; margin: 0; padding: 0.625rem 0.75rem; font-size: var(--fs-small); border-radius: var(--radius-sm); }
  .problem { color: var(--t-danger); background: var(--t-surface-strong); border: 1px solid var(--t-danger); }
  .warn { color: var(--t-warn); background: var(--t-warn-bg); }
  .problem :global(.icon), .warn :global(.icon) { flex: none; margin-top: 0.125rem; }
  .off { display: grid; gap: 0.875rem; justify-items: start; padding: 1rem 0; }
  .off p { margin: 0; font-size: var(--fs-read); }

  .field { margin-bottom: 0; }
  .field textarea, .field input, .field select { width: 100%; }
  .opt { font-weight: 400; color: var(--t-text-muted); }
  .row { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; }
  .stack { display: grid; gap: 0.5rem; justify-items: start; }
  .chips { display: flex; flex-wrap: wrap; gap: 0.375rem; }
  .group-label { margin: 0.5rem 0 0; font-size: var(--fs-small); font-weight: 500; color: var(--t-text-muted); }
  .on-what { display: flex; align-items: flex-start; gap: 0.5rem; margin: 0; font-size: var(--fs-small); color: var(--t-text-muted); }
  .on-what :global(.icon) { flex: none; margin-top: 0.125rem; }

  .result { display: grid; gap: 0.75rem; min-width: 0; }
  .result h3 { margin: 0; font-family: var(--font-display); font-size: var(--fs-section); font-weight: 500; }
  .preview {
    max-height: 22rem; overflow-y: auto; padding: 0.875rem 1rem; font-size: 0.9375rem; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere;
    color: var(--t-text); background: var(--t-page); border: 1px solid var(--t-hairline); border-radius: var(--radius);
  }
  .preview.html { white-space: normal; }
  .preview.html :global(h2) { margin: 0 0 0.5rem; font-family: var(--font-display); font-size: 1.125rem; font-weight: 500; }
  .preview.html :global(h3), .preview.html :global(h4) { margin: 0.75rem 0 0.375rem; font-size: 1rem; font-weight: 500; }
  .preview.html :global(p) { margin: 0 0 0.625rem; }
  .preview.html :global(ul), .preview.html :global(ol) { margin: 0 0 0.625rem; padding-left: 1.25rem; }
  .preview.html :global(:last-child) { margin-bottom: 0; }
  .preview.html :global(.pv-link) { color: var(--link); text-decoration: underline; }
  .preview :global(.ai-note), .preview mark { padding: 0.0625rem 0.25rem; color: var(--t-warn); background: var(--t-warn-bg); border-radius: 4px; font-weight: 500; }
  .waiting { margin: 0; font-size: var(--fs-small); color: var(--t-text-muted); }
  .by { margin: 0; font-size: var(--fs-small); color: var(--t-text-muted); }
  .summary { margin: 0; font-size: 0.9375rem; }

  .ideas, .fixes { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.375rem; }
  .idea {
    display: grid; gap: 0.125rem; width: 100%; padding: 0.625rem 0.75rem; text-align: left; font: inherit; color: var(--t-text); background: var(--t-page);
    border: 1px solid var(--t-hairline); border-radius: var(--radius-sm); cursor: pointer;
  }
  .idea:hover { background: var(--t-hover); }
  .idea:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 1px; }
  .idea-t { font-family: var(--font-display); font-size: 1.0625rem; font-weight: 500; line-height: var(--lh-snug); }
  .idea-w { font-size: var(--fs-small); color: var(--t-text-muted); }

  .pairs { margin: 0; display: grid; gap: 0.375rem; }
  .pair { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0.125rem 0.75rem; align-items: start; padding: 0.625rem 0.75rem; background: var(--t-page); border: 1px solid var(--t-hairline); border-radius: var(--radius-sm); }
  .pair dt { grid-column: 1; font-size: var(--fs-caption); font-weight: 500; color: var(--t-text-muted); }
  .pair dd { grid-column: 1; margin: 0; font-size: 0.9375rem; overflow-wrap: anywhere; }
  .pair :global(.ui-btn), .pair .tick { grid-column: 2; grid-row: 1 / span 2; align-self: center; }
  .tick { display: inline-flex; align-items: center; gap: 0.25rem; font-size: var(--fs-small); font-weight: 500; color: var(--t-ok); white-space: nowrap; }
  .tick.gone { color: var(--t-text-muted); }

  .fix { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0.125rem 0.75rem; align-items: center; padding: 0.625rem 0.75rem; background: var(--t-page); border: 1px solid var(--t-hairline); border-radius: var(--radius-sm); }
  .change { grid-column: 1; display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem 0.375rem; margin: 0; font-size: 0.9375rem; overflow-wrap: anywhere; }
  .change del { color: var(--t-text-muted); }
  .change ins { text-decoration: none; font-weight: 500; }
  .why { grid-column: 1; margin: 0; font-size: var(--fs-small); color: var(--t-text-muted); }
  .fix :global(.ui-btn), .fix .tick { grid-column: 2; grid-row: 1 / span 2; }

  .posts { display: grid; gap: 0.75rem; }
  .post { display: grid; gap: 0.25rem; }
  .post-head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }
  .post-head label { font-size: var(--fs-small); font-weight: 500; }
  .post textarea { width: 100%; font-size: var(--fs-small); line-height: 1.5; resize: vertical; background: var(--t-page); }

  /* the picture: where it goes, what it shows, its shape */
  .seg { display: flex; gap: 0; margin: 0; padding: 0.1875rem; border: 1px solid var(--t-border); border-radius: var(--radius-sm); min-width: 0; background: var(--t-page); }
  .seg label { flex: 1; display: grid; place-items: center; min-height: 2rem; padding: 0 0.5rem; font-size: var(--fs-small); font-weight: 500; color: var(--t-text-muted); border-radius: calc(var(--radius-sm) - 3px); cursor: pointer; }
  .seg label.on { color: var(--t-text); background: var(--t-selected); }
  .seg input, .shapes input { position: absolute; opacity: 0; pointer-events: none; }
  .seg label:has(:focus-visible), .shapes label:has(:focus-visible) { outline: 2px solid var(--t-focus); outline-offset: 1px; }
  .shapes { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 0.375rem; margin: 0; padding: 0; border: 0; min-width: 0; }
  .shapes legend { padding: 0; margin-bottom: 0.375rem; }
  .shapes label {
    display: grid; justify-items: center; align-content: end; gap: 0.375rem; min-height: 4.25rem; padding: 0.5rem 0.25rem; font-size: var(--fs-caption); font-weight: 500;
    color: var(--t-text-muted); border: 1px solid var(--t-hairline); border-radius: var(--radius-sm); cursor: pointer;
  }
  .shapes label.on { color: var(--t-text); border-color: var(--t-text); background: var(--t-selected); }
  .glyph { height: 1.5rem; border: 1.5px solid currentColor; border-radius: 3px; }
  .frame { display: grid; place-items: center; overflow: hidden; background: var(--t-surface-strong); border: 1px solid var(--t-hairline); border-radius: var(--radius); }
  .frame.making { width: 100%; max-height: 20rem; }
  /* the whole picture, whatever its shape: a tall one is not taller than the buttons under it can stay in reach */
  .frame img { display: block; width: 100%; height: auto; max-height: 20rem; object-fit: contain; }
  .ask { margin: 0; }
</style>
