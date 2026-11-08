
<script>
  /**
   * @type {{
   *   index: number,
   *   reference: {
   *     title?: string | null,
   *     authors?: string[] | null,
   *     publication?: string | null,
   *     year?: string | null
   *   }
   * }}
   */
  let { index, reference } = $props();
</script>

<div class="reference-item">
  <span class="reference-number">[{index + 1}]</span>

  <div class="reference-content">
    <div class="reference-title">
      {reference.title || '제목 정보 없음'}
      {#if reference.year}
        <span class="reference-year">({reference.year})</span>
      {/if}
    </div>

    {#if reference.authors?.length}
      <div class="reference-authors">
        {reference.authors.join(', ')}
      </div>
    {/if}

    {#if reference.publication}
      <div class="reference-publication">
        {reference.publication}
      </div>
    {/if}
  </div>
</div>

<style>
  .reference-item {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 9px 12px;
    font-size: 11px;
    line-height: 1.5;
    color: #334155;
  }

  .reference-number {
    flex-shrink: 0;
    color: #059669;
    font-weight: 700;
  }

  .reference-content {
    min-width: 0;
  }

  .reference-title {
    font-weight: 600;
    color: #1e293b;
  }

  .reference-year {
    margin-left: 3px;
    color: #64748b;
    font-weight: 400;
  }

  .reference-authors,
  .reference-publication {
    color: #64748b;
    font-size: 10px;
  }
</style>
