
<script>
  import ReferenceItem from './ReferenceItem.svelte';
  import { sortByPrintedNumber } from '../../../hopper/references/referenceLabel.ts';

  let { references = {} } = $props();

  // 논문의 인쇄 번호가 모두 있으면 그 순서로 보여 본문의 "[23]"과 목록을 맞춰 볼 수 있게 한다.
  let referenceEntries = $derived(
    sortByPrintedNumber(Object.entries(references))
  );
</script>

<div class="citation-wrapper">
  <button class="cite-meta" type="button">
    참고문헌 {referenceEntries.length}편
    <span class="cite-icon">⌄</span>
  </button>

  <div class="citation-popover">
    <div class="popover-header">
      References
      <span>{referenceEntries.length}편</span>
    </div>

    <div class="reference-list">
      {#each referenceEntries as [key, reference], idx (key)}
        <ReferenceItem
          index={idx}
          {reference}
        />
      {/each}
    </div>
  </div>
</div>
<style>
  .citation-wrapper {
    position: relative;
    display: inline-block;
    margin-top: 2px;
  }

  .cite-meta {
    display: flex;
    align-items: center;
    gap: 4px;
    font-size: 11px;
    color: #059669;
    background: transparent;
    border: none;
    padding: 2px 0;
    cursor: pointer;
  }

  .cite-meta:hover {
    color: #047857;
  }

  .cite-icon {
    transition: transform 0.2s ease;
  }

  .citation-wrapper:hover .cite-icon,
  .citation-wrapper:focus-within .cite-icon {
    transform: rotate(180deg);
  }

  .citation-popover {
    display: none;
    position: absolute;
    top: 100%;
    left: 0;
    width: 320px;
    max-height: 280px;
    overflow-y: auto;
    background: #ffffff;
    border: 1px solid #e2e8f0;
    border-radius: 8px;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.12);
    z-index: 100;
    padding: 10px 0;
  }

  .citation-wrapper:hover .citation-popover,
  .citation-wrapper:focus-within .citation-popover {
    display: block;
  }

  .popover-header {
    display: flex;
    justify-content: space-between;
    padding: 4px 12px 8px;
    font-size: 11px;
    font-weight: 700;
    color: #64748b;
    border-bottom: 1px solid #f1f5f9;
  }
</style>