<script lang="ts">
  let { data } = $props();
</script>

<article>
  <h1>{data.title}</h1>
  {@html data.bodyHtml}
</article>
