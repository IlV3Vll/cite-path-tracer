<script>
  import { printedReferenceNumber } from '../../../hopper/references/referenceLabel.ts';
  /**
   * @type {{
   *   index: number,
   *   reference: {
   *     label?: string | null,
   *     title?: string | null,
   *     authors?: string[] | null,
   *     publication?: string | null,
   *     year?: string | null,
   *     externalLink?: string | null,
   *     linkSource?: 'html' | 'openalex',
   *     linkStatus?: 'pending' | 'resolved' | 'unresolved'
   *   }
   * }}
   */
  let { index, reference } = $props();

  // 논문이 붙인 번호("[23]")를 우선 쓰고, 번호 방식이 아니면 목록 순번으로 대체한다.
  let number = $derived(printedReferenceNumber(reference.label) ?? String(index + 1));

  let href = $derived(reference.externalLink ?? null);

  let linkHint = $derived(
    reference.linkSource === 'openalex'
      ? 'OpenAlex에서 제목으로 찾은 링크입니다 (새 탭에서 열기)'
      : '원문 링크 (새 탭에서 열기)'
  );
</script>

<!-- 링크가 있으면 항목 전체가 <a>, 없으면 기존처럼 <div> -->
<svelte:element
  this={href ? 'a' : 'div'}
  class="reference-item"
  class:linked={!!href}
  href={href ?? undefined}
  target={href ? '_blank' : undefined}
  rel={href ? 'noopener noreferrer' : undefined}
  title={href ? linkHint : undefined}
>
  <span class="reference-number">[{number}]</span>

  <div class="reference-content">
    <div class="reference-title">
      {reference.title || '제목 정보 없음'}
      {#if reference.year}
        <span class="reference-year">({reference.year})</span>
      {/if}
      {#if href}
        <span class="reference-link-icon" aria-hidden="true">↗</span>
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

    {#if reference.linkStatus === 'pending'}
      <div class="reference-link-pending">링크 검색 중…</div>
    {/if}
  </div>
</svelte:element>

<style>
  .reference-item {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 9px 12px;
    font-size: 11px;
    line-height: 1.5;
    color: #334155;
    text-decoration: none;
  }

  .reference-item.linked {
    cursor: pointer;
  }

  .reference-item.linked:hover {
    background: #f1f5f9;
  }

  .reference-item.linked:hover .reference-title {
    color: #047857;
    text-decoration: underline;
  }

  /* [3]·[23]·[123]처럼 자릿수가 달라도 제목 시작 위치가 같도록 오른쪽 정렬한 고정 폭을 둔다 */
  .reference-number {
    flex-shrink: 0;
    min-width: 5ch;
    text-align: right;
    font-variant-numeric: tabular-nums;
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

  .reference-link-icon {
    margin-left: 2px;
    color: #059669;
    font-weight: 700;
  }

  .reference-authors,
  .reference-publication {
    color: #64748b;
    font-size: 10px;
  }

  .reference-link-pending {
    color: #94a3b8;
    font-size: 10px;
  }
</style>
