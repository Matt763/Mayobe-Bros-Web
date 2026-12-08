<script lang="ts">
  // The app's screens: sign-in, first-login setup, then Posts. The lock is an overlay above the open screen, which
  // stays mounted (inert) underneath so nothing typed is lost.
  import { onMount } from 'svelte';
  import { cms } from './lib/cms';
  import { MESSAGES } from './lib/forms';
  import { locked, screen, me, reloadMe, route, signedOut } from './lib/stores';
  import SignIn from './screens/SignIn.svelte';
  import Setup from './screens/Setup.svelte';
  import Posts from './screens/Posts.svelte';
  import Unlock from './screens/Unlock.svelte';

  onMount(() => {
    const offOut = cms.on('app:signed-out', () => signedOut(MESSAGES.signedOut));
    const offLock = cms.on('app:locked', () => locked.set(true));
    void (async () => {
      const st = await cms.state();
      if (!st.signedIn) route(null);
      else if (st.locked) locked.set(true); // a remembered session starts locked; me is read after unlocking
      else await reloadMe();
    })();
    return () => {
      offOut();
      offLock();
    };
  });
</script>

<div class="under" inert={$locked}>
  {#if $screen === 'signin'}
    <SignIn />
  {:else if $screen === 'setup' && $me}
    <Setup />
  {:else if $screen === 'posts' && $me}
    <Posts />
  {:else}
    <main class="screen" aria-busy="true"><p class="brand">Mayobe Bros Admin</p></main>
  {/if}
</div>
{#if $locked}
  <Unlock />
{/if}
