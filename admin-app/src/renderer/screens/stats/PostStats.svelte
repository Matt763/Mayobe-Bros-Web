<script lang="ts">
  // One post's own numbers since it was published (GET /v1/stats/post/:slug, range since-publish). The server decides
  // who may read it: another author's post answers 403, and this screen then shows only the sentence "This post's
  // numbers are for its author and the editors." and no figure (a stale screen or an old address cannot get around it).
  // 404 says the post was not found; any other failure says so with Retry.
  import { me } from '../../lib/stores';
  import { siteCms, safe } from '../../lib/cms';
    import { waitFlag } from '../../lib/loading';
  import { reveal } from '../../lib/reveal';
  import { eatDay } from '../../lib/stats';
  import { createPostsController, postFailure, type PostLoad } from '../../lib/statsPosts';
  import PostStatsView from './PostStatsView.svelte';
  import Loader from '../../ui/Loader.svelte';
  import Button from '../../ui/Button.svelte';
  // This screen's calls stay with the website it was made on, also the ones made later (lib/cms.ts siteCms).
  const cms = siteCms();

  let { slug, onback }: { slug: string; onback: () => void } = $props();

  let loaded = $state<PostLoad | null>(null);
  let loading = $state(false);
  let today = $state(eatDay(Date.now()));
  const wait = waitFlag();
  const waitShown = wait.shown;
  $effect.pre(() => wait.set(loading));
  const ctl = createPostsController({ call: (route, args) => safe(() => cms.call(route as 'stats.post', args as never)) as never, user: () => $me?.id });

  function load(s: string) {
    today = eatDay(Date.now());
    return ctl.post(s, (st) => {
      loading = st.loading;
      loaded = st.loaded;
    });
  }
  $effect(() => {
    void load(slug);
  });

  const fail = $derived(postFailure(loaded));
  const answer = $derived(loaded?.state === 'ok' ? loaded.data : null);
  // focus: to the post's name once its numbers are in (or to the message), so a keyboard user is not left on nothing
  let head = $state<HTMLElement | null>(null);
  $effect(() => {
    if (answer || fail) queueMicrotask(() => head?.focus({ preventScroll: true }));
  });
</script>

<div class="wrap" data-testid="stats-post" bind:this={head} tabindex="-1">
  <div class="bar"><Button variant="secondary" size="sm" icon="arrow-left" onclick={onback}>All posts</Button></div>
  {#if loading || $waitShown}
    <Loader label="Loading this post's numbers" shown={$waitShown} size="lg" />
  {:else if fail}
    <div class="fail card glass" role={fail.retry ? 'alert' : 'status'} data-testid="post-fail">
      <p class="none">{fail.text}</p>
      {#if fail.retry}<Button size="sm" icon="refresh-cw" onclick={() => load(slug)}>Retry</Button>{/if}
    </div>
  {:else if answer}
    <div use:reveal><PostStatsView {answer} {today} /></div>
  {/if}
</div>

<style>
  .wrap { display: grid; gap: 0.75rem; min-width: 0; }
  .bar { display: flex; }
  .card { padding: 1rem 1.25rem; border-radius: var(--radius); color: var(--t-text); }
  .none { margin: 0; font-size: 0.9375rem; font-weight: 500; color: var(--t-text-muted); }
  .fail { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; }
</style>
