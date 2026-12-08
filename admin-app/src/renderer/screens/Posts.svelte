<script lang="ts">
  // Placeholder until the editor (Task 16): the Posts heading and a draft box whose text must survive a lock.
  let draft = $state('');
</script>

<div class="content" id="posts">
  <h1 tabindex="-1">Posts</h1>
  <p class="lead">The editor comes in the next version of the app.</p>
  <div class="field">
    <label for="draft">Draft</label>
    <textarea id="draft" rows="10" bind:value={draft}></textarea>
  </div>
</div>

<style>
  .content { max-width: 60rem; }
</style>
