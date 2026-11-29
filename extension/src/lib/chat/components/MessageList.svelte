<script>
  import { tick } from 'svelte';
  import { evidenceNumber, resolveEvidence } from '../citations.ts';
  import { parseMarkdown } from '../markdown.ts';
  import { DISCLOSURE } from '../disclosure.ts';
  import { missingTrailSuggestions, referenceOpenTarget, referenceTrailStatus } from '../../retrieval/evidence.ts';

  /**
   * @typedef {{ refKey: string, number?: string, title: string, authors: string[], year?: string, link?: string, arxivId?: string }} EvidenceReference
   * @typedef {{ evidenceId: string, paperId: string, paperTitle: string, chunkId: string, sectionHeading?: string, rank: number, score: number, preview: string, source?: 'abstract', references?: EvidenceReference[] }} EvidenceItem
   * @typedef {{ id: string, role: 'user' | 'bot', content: string, evidence?: EvidenceItem[], evidenceSent?: boolean, noEvidence?: boolean, searchQueries?: string[], planFallback?: boolean, planFallbackReason?: string, disclosure?: boolean }} MessageItem
   */

  /**
   * @type {{
   *   messages: MessageItem[],
   *   onLocate?: (item: EvidenceItem) => void,
   *   trailPaperIds?: string[]
   * }}
   */
  let { messages = [], onLocate = () => {}, trailPaperIds = [] } = $props();

  /** 현재 Trail의 논문 ID. 인용 문헌의 Trail 포함 여부는 화면을 그릴 때 이것과 비교한다(질문 시점 값을 저장하지 않는다). */
  const trailIds = $derived(new Set(trailPaperIds));

  /** @type {HTMLDivElement | undefined} */
  let listElement = $state();

  /** 근거 창(details)이 열린 메시지. 사용자가 직접 여닫은 것도 여기에 반영된다. @type {Record<string, boolean>} */
  let openMap = $state({});
  /** 배지를 눌러 이동한 근거 줄을 잠깐 강조한다. */
  let flashKey = $state('');
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let flashTimer;
  /** 배지 위에 커서를 올렸을 때의 세부 내용 위치. @type {{ item: EvidenceItem, left: number, width: number, maxHeight: number, top?: number, bottom?: number } | null} */
  let hover = $state(null);
  /** 배지에서 팝오버로 커서를 옮기는 동안 닫히지 않도록 닫기를 잠깐 미룬다. @type {ReturnType<typeof setTimeout> | undefined} */
  let hideTimer;
  const HIDE_DELAY_MS = 200;
  /** 환영 메시지 끝의 ? 아이콘 위에 커서를 올렸을 때의 전송 범위 안내 위치. @type {{ left: number, width: number, maxHeight: number, top?: number, bottom?: number } | null} */
  let disclosureTip = $state(null);

  $effect(() => {
    // messages 배열의 변경을 추적
    if (messages.length && listElement) {
      // DOM이 새 메시지를 렌더링한 직후 바닥으로 스크롤 이동
      tick().then(() => {
        if (listElement) {
          listElement.scrollTop = listElement.scrollHeight;
        }
      });
    }
  });

  /**
   * @param {string} messageId
   * @param {string} evidenceId
   */
  function evidenceKey(messageId, evidenceId) {
    return `${messageId}:${evidenceId}`;
  }

  /**
   * 배지 클릭: 근거 창을 열고 그 줄로 이동해 강조한다.
   * @param {string} messageId 근거가 들어 있는 메시지
   * @param {string} evidenceId
   */
  async function showEvidence(messageId, evidenceId) {
    clearTimeout(hideTimer);
    hover = null;
    openMap[messageId] = true;
    const key = evidenceKey(messageId, evidenceId);
    flashKey = key;
    await tick();
    const row = listElement
      ? Array.from(listElement.querySelectorAll('[data-ev]')).find((el) => /** @type {HTMLElement} */ (el).dataset.ev === key)
      : undefined;
    row?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      if (flashKey === key) flashKey = '';
    }, 2000);
  }

  /**
   * 기준 요소 옆에 띄울 팝오버의 위치. 아래 공간이 모자라고 위쪽이 더 넓으면 위쪽에 띄운다. 넘치는 내용은 팝오버 안에서 스크롤한다.
   * @param {DOMRect} rect
   */
  function placeTip(rect) {
    const width = Math.min(320, window.innerWidth - 16);
    const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));
    const below = window.innerHeight - rect.bottom - 14;
    const above = rect.top - 14;
    return below >= 200 || below >= above
      ? { left, width, maxHeight: Math.max(120, Math.min(340, below)), top: rect.bottom + 6 }
      : { left, width, maxHeight: Math.max(120, Math.min(340, above)), bottom: window.innerHeight - rect.top + 6 };
  }

  /**
   * @param {Event} event
   * @param {EvidenceItem} item
   */
  function showHover(event, item) {
    clearTimeout(hideTimer);
    hover = { item, ...placeTip(/** @type {HTMLElement} */ (event.currentTarget).getBoundingClientRect()) };
  }

  /** @param {Event} event */
  function showDisclosure(event) {
    disclosureTip = placeTip(/** @type {HTMLElement} */ (event.currentTarget).getBoundingClientRect());
  }

  function hideHover() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => (hover = null), HIDE_DELAY_MS);
  }

  function keepHover() {
    clearTimeout(hideTimer);
  }

  /** @param {KeyboardEvent} event @param {EvidenceItem} item */
  function onRowKey(event, item) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onLocate(item);
    }
  }
</script>

{#snippet refItems(/** @type {EvidenceReference[]} */ refs)}
  <ul class="ev-ref-list">
    {#each refs as ref (ref.refKey)}
      {@const target = referenceOpenTarget(ref)}
      <li>
        {#if target}
          <a
            class="ev-ref"
            href={target.href}
            target="_blank"
            rel="noopener noreferrer"
            title={target.kind === 'direct'
              ? '인용 문헌 링크 (새 탭에서 열기)'
              : '링크를 찾지 못해 arXiv에서 제목으로 검색합니다 (새 탭에서 열기)'}
          >
            <span class="ev-ref-title">{ref.number ? `[${ref.number}] ` : ''}{ref.title}{ref.year ? ` (${ref.year})` : ''}</span>
            <span class="ev-ref-kind" aria-hidden="true">{target.kind === 'direct' ? '↗' : '🔍'}</span>
          </a>
          {#if referenceTrailStatus(ref, trailIds) === 'out'}
            <span class="ev-trail-tag out" title="이 논문은 현재 Trail에 없습니다. 열면 Trail에 추가되어 다음 질문부터 본문이 근거로 쓰일 수 있습니다.">Trail에 없음</span>
          {:else if referenceTrailStatus(ref, trailIds) === 'in'}
            <span class="ev-trail-tag in" title="이 논문은 현재 Trail에 있습니다.">Trail에 있음</span>
          {/if}
        {:else}
          <span class="ev-ref nolink"><span class="ev-ref-title">{ref.number ? `[${ref.number}] ` : ''}{ref.title}{ref.year ? ` (${ref.year})` : ''}</span></span>
        {/if}
        {#if ref.authors.length > 0}<div class="ev-ref-authors">{ref.authors.join(', ')}</div>{/if}
      </li>
    {/each}
  </ul>
{/snippet}

{#snippet disclosureIcon()}<button type="button" class="disclosure-icon" aria-label="서버 전송 범위 안내" onmouseenter={showDisclosure} onmouseleave={() => (disclosureTip = null)} onfocus={showDisclosure} onblur={() => (disclosureTip = null)} onclick={showDisclosure}><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9.5" /><path d="M9.2 9.4a2.9 2.9 0 0 1 5.6 1c0 1.9-2.8 2.4-2.8 4.1" /><circle cx="12" cy="17.6" r="0.6" fill="currentColor" /></svg></button>{/snippet}

{#snippet cite(/** @type {string} */ evidenceId, /** @type {string} */ messageId)}{@const found = resolveEvidence(evidenceId, messageId, messages)}{#if found}<button type="button" class="cite-badge" aria-label={`근거 ${evidenceNumber(evidenceId)}번`} onclick={() => showEvidence(found.messageId, evidenceId)} onmouseenter={(e) => showHover(e, found.item)} onmouseleave={hideHover} onfocus={(e) => showHover(e, found.item)} onblur={hideHover}>{evidenceNumber(evidenceId)}</button>{:else}<span class="cite-badge unknown" title="이 근거는 현재 대화의 근거 목록에 없습니다">{evidenceNumber(evidenceId)}</span>{/if}{/snippet}

{#snippet inline(/** @type {import('../markdown.ts').InlineNode[]} */ nodes, /** @type {string} */ messageId)}{#each nodes as n}{#if n.type === 'text'}{n.text}{:else if n.type === 'strong'}<strong>{@render inline(n.children, messageId)}</strong>{:else if n.type === 'em'}<em>{@render inline(n.children, messageId)}</em>{:else if n.type === 'code'}<code>{n.text}</code>{:else if n.type === 'sub'}<sub>{@render inline(n.children, messageId)}</sub>{:else if n.type === 'sup'}<sup>{@render inline(n.children, messageId)}</sup>{:else if n.type === 'math'}<span class="math">{@render inline(n.children, messageId)}</span>{:else if n.type === 'link'}<a href={n.href} target="_blank" rel="noopener noreferrer">{@render inline(n.children, messageId)}</a>{:else}{@render cite(n.evidenceId, messageId)}{/if}{/each}{/snippet}

{#snippet mdList(/** @type {import('../markdown.ts').ListBlock} */ block, /** @type {string} */ messageId)}<svelte:element this={block.ordered ? 'ol' : 'ul'} start={block.ordered && block.start !== 1 ? block.start : undefined}>{#each block.items as item}<li>{@render inline(item.children, messageId)}{#each item.sublists as sub}{@render mdList(sub, messageId)}{/each}</li>{/each}</svelte:element>{/snippet}

<div class="message-list" bind:this={listElement} onscroll={() => { hover = null; disclosureTip = null; }}>
  {#each messages as msg (msg.id)}
    <div class="message {msg.role === 'user' ? 'msg-user' : 'msg-bot'}">
      {#if msg.role === 'bot'}
        <div class="bubble-content md">{#each parseMarkdown(msg.content.trim()) as block, i}{#if block.type === 'paragraph'}<p>{@render inline(block.children, msg.id)}{#if msg.disclosure && i === 0}{@render disclosureIcon()}{/if}</p>{:else if block.type === 'heading'}<div class="md-h md-h{block.level}" role="heading" aria-level={block.level}>{@render inline(block.children, msg.id)}</div>{:else if block.type === 'list'}{@render mdList(block, msg.id)}{:else if block.type === 'table'}<div class="md-table-wrap"><table><thead><tr>{#each block.header as cell, c}<th style:text-align={block.align[c] ?? undefined}>{@render inline(cell, msg.id)}</th>{/each}</tr></thead><tbody>{#each block.rows as row}<tr>{#each row as cell, c}<td style:text-align={block.align[c] ?? undefined}>{@render inline(cell, msg.id)}</td>{/each}</tr>{/each}</tbody></table></div>{:else if block.type === 'quote'}<blockquote>{@render inline(block.children, msg.id)}</blockquote>{:else}<pre><code>{block.text}</code></pre>{/if}{/each}</div>
      {:else}
        <div class="bubble-content">{msg.content.trim()}</div>
      {/if}
      {#if msg.noEvidence}
        <div class="evidence-note">논문 근거 없이 일반 지식으로 답한 내용입니다.</div>
      {/if}
      {#if msg.evidence && msg.evidence.length > 0}
        <details class="evidence" bind:open={openMap[msg.id]}>
          <summary>
            {msg.evidenceSent
              ? `서버로 보낸 근거 ${msg.evidence.length}건`
              : `검색된 근거 ${msg.evidence.length}건 (서버로 전송되지 않음)`}
          </summary>
          {#if msg.searchQueries && msg.searchQueries.length > 0}
            <div class="evidence-note">검색어: {msg.searchQueries.join(' · ')}</div>
          {:else if msg.planFallback}
            <div class="evidence-note">검색 계획을 받지 못해 질문 그대로 검색했습니다.{msg.planFallbackReason ? ` (사유: ${msg.planFallbackReason})` : ''}</div>
          {/if}
          <ul class="evidence-list">
            {#each msg.evidence as item (item.paperId + '#' + item.chunkId)}
              <li class="evidence-row" class:flash={flashKey === evidenceKey(msg.id, item.evidenceId)} data-ev={evidenceKey(msg.id, item.evidenceId)}>
                <div
                  class="evidence-open"
                  role="button"
                  tabindex="0"
                  title="클릭하면 논문 페이지의 이 위치로 이동합니다"
                  onclick={() => onLocate(item)}
                  onkeydown={(e) => onRowKey(e, item)}
                >
                  <span class="ev-num">{evidenceNumber(item.evidenceId)}</span>
                  <div class="ev-body">
                    <div class="evidence-meta">
                      {item.paperTitle}{item.sectionHeading ? ` · ${item.sectionHeading}` : ''}
                      <span class="evidence-score">{item.source === 'abstract' ? '초록' : `유사도 ${item.score.toFixed(3)}`}</span>
                    </div>
                    <div class="evidence-text">{item.preview}</div>
                  </div>
                </div>
                {#if item.references && item.references.length > 0}
                  <details class="ev-refs">
                    <summary>이 근거가 인용한 문헌 {item.references.length}건</summary>
                    {@render refItems(item.references)}
                  </details>
                {/if}
              </li>
            {/each}
          </ul>
        </details>
        {@const suggestions = missingTrailSuggestions(msg.evidence, trailIds)}
        {#if suggestions.length > 0}
          <div class="trail-suggest">
            <div class="trail-suggest-title">근거가 인용한 문헌 중 Trail에 없는 논문</div>
            <div class="trail-suggest-note">논문 페이지를 열어 Trail에 추가하면, 다음 질문부터 그 논문의 내용이 근거로 쓰일 수 있습니다. 후보는 이 답변의 근거 순서대로 고른 것이며 관련도 점수는 쓰지 않았습니다.</div>
            <ul>
              {#each suggestions as s (s.arxivId)}
                <li>
                  <a href={s.href} target="_blank" rel="noopener noreferrer" title="논문 페이지 열기 (새 탭)">{s.title}{s.year ? ` (${s.year})` : ''} ↗</a>
                  {#if s.citedBy > 1}<span class="trail-suggest-count">근거 {s.citedBy}건이 인용</span>{/if}
                </li>
              {/each}
            </ul>
          </div>
        {/if}
      {/if}
    </div>
  {/each}
</div>

{#if disclosureTip}
  <div
    class="cite-tooltip"
    role="tooltip"
    style:left="{disclosureTip.left}px"
    style:width="{disclosureTip.width}px"
    style:max-height="{disclosureTip.maxHeight}px"
    style:top={disclosureTip.top !== undefined ? `${disclosureTip.top}px` : undefined}
    style:bottom={disclosureTip.bottom !== undefined ? `${disclosureTip.bottom}px` : undefined}
  >
    <div class="tip-title">서버로 전송되는 범위</div>
    <div class="tip-text">{DISCLOSURE}</div>
  </div>
{/if}

{#if hover}
  <div
    class="cite-tooltip"
    role="tooltip"
    onmouseenter={keepHover}
    onmouseleave={hideHover}
    style:left="{hover.left}px"
    style:width="{hover.width}px"
    style:max-height="{hover.maxHeight}px"
    style:top={hover.top !== undefined ? `${hover.top}px` : undefined}
    style:bottom={hover.bottom !== undefined ? `${hover.bottom}px` : undefined}
  >
    <div class="tip-title">{hover.item.paperTitle}{hover.item.sectionHeading ? ` · ${hover.item.sectionHeading}` : ''}</div>
    <div class="tip-meta">{hover.item.source === 'abstract' ? '초록' : `유사도 ${hover.item.score.toFixed(3)}`}</div>
    <div class="tip-text">{hover.item.preview}</div>
    {#if hover.item.references && hover.item.references.length > 0}
      <div class="tip-refs">
        <div class="tip-refs-title">이 근거가 인용한 문헌 {hover.item.references.length}건</div>
        {@render refItems(hover.item.references)}
      </div>
    {/if}
    <div class="tip-hint">배지를 누르면 아래 근거 목록의 해당 줄로 이동합니다</div>
  </div>
{/if}

<style>
  .message-list {
    flex: 1;
    overflow-y: auto;
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .message {
    max-width: 88%;
    padding: 9px 13px;
    border-radius: 8px;
    font-size: 13px;
    line-height: 1.5;
    word-break: break-word;
  }
  /* 줄바꿈 보존은 본문에만 건다. 말풍선 전체에 걸면 템플릿의 공백 텍스트 노드가 빈 줄로 그려진다. */
  .bubble-content {
    white-space: pre-wrap;
  }
  /* 답변은 블록 요소로 그리므로 줄바꿈 보존은 문단·인용·코드 안에서만 한다. */
  .bubble-content.md {
    white-space: normal;
  }
  .md > * + * {
    margin-top: 6px;
  }
  .md p,
  .md .md-table-wrap {
    overflow-x: auto;
  }
  .md table {
    border-collapse: collapse;
    font-size: 0.92em;
  }
  .md th,
  .md td {
    border: 1px solid #d8dce3;
    padding: 3px 8px;
    vertical-align: top;
  }
  .md th {
    background: #f3f5f8;
    font-weight: 600;
  }
  .md .math {
    font-style: italic;
  }
  .md blockquote {
    margin: 0;
    white-space: pre-wrap;
  }
  .md ul,
  .md ol {
    margin: 0;
    padding-left: 18px;
  }
  .md li + li {
    margin-top: 2px;
  }
  .md li > ul,
  .md li > ol {
    margin-top: 2px;
  }
  .md .md-h {
    font-weight: 700;
  }
  .md .md-h1,
  .md .md-h2 {
    font-size: 14px;
  }
  .md blockquote {
    padding-left: 8px;
    border-left: 3px solid #cbd5e1;
    color: #475569;
  }
  .md code {
    padding: 0 3px;
    border-radius: 3px;
    background: #f1f5f9;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 12px;
  }
  .md pre {
    margin: 0;
    padding: 6px 8px;
    border-radius: 6px;
    background: #f1f5f9;
    overflow-x: auto;
  }
  .md pre code {
    padding: 0;
    background: none;
    white-space: pre;
  }
  .md a {
    color: #1d4ed8;
  }
  .cite-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 17px;
    height: 17px;
    padding: 0 5px;
    margin: 0 1px;
    border: none;
    border-radius: 9px;
    background: #e0e7ff;
    color: #3730a3;
    font-size: 11px;
    font-weight: 700;
    line-height: 1;
    vertical-align: 1px;
    cursor: pointer;
  }
  .cite-badge:hover,
  .cite-badge:focus-visible {
    background: #c7d2fe;
    outline: none;
  }
  .cite-badge.unknown {
    background: #f1f5f9;
    color: #94a3b8;
    cursor: default;
  }
  .disclosure-icon {
    display: inline-flex;
    margin: 0 0 0 4px;
    padding: 0;
    border: none;
    background: none;
    color: #64748b;
    vertical-align: -3px;
    cursor: help;
  }
  .disclosure-icon:hover,
  .disclosure-icon:focus-visible {
    color: #0056b3;
    outline: none;
  }
  .evidence {
    margin-top: 8px;
    font-size: 12px;
    color: #475569;
    white-space: normal;
  }
  .evidence summary {
    cursor: pointer;
  }
  .evidence-list {
    margin: 6px 0 0;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .evidence-row {
    border-radius: 6px;
    transition: background-color 0.4s;
  }
  .evidence-row.flash {
    background: #fef3c7;
  }
  .evidence-open {
    display: flex;
    gap: 8px;
    padding: 4px 6px;
    border-radius: 6px;
    cursor: pointer;
  }
  .evidence-open:hover,
  .evidence-open:focus-visible {
    background: #f1f5f9;
    outline: none;
  }
  .ev-refs {
    margin: 2px 0 4px 31px;
    font-size: 11px;
    color: #475569;
  }
  .ev-refs summary {
    cursor: pointer;
    color: #3730a3;
  }
  .ev-ref-list {
    margin: 4px 0 0;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .ev-ref {
    display: inline-flex;
    gap: 4px;
    align-items: baseline;
    color: #1d4ed8;
    text-decoration: none;
  }
  .ev-ref:hover,
  .ev-ref:focus-visible {
    text-decoration: underline;
  }
  .ev-ref.nolink {
    color: #475569;
  }
  .ev-ref-kind {
    flex: none;
  }
  .ev-ref-authors {
    color: #64748b;
  }
  .ev-num {
    flex: none;
    min-width: 17px;
    height: 17px;
    padding: 0 5px;
    border-radius: 9px;
    background: #e0e7ff;
    color: #3730a3;
    font-size: 11px;
    font-weight: 700;
    line-height: 17px;
    text-align: center;
    box-sizing: border-box;
  }
  .ev-body {
    min-width: 0;
  }
  .ev-trail-tag {
    display: inline-block;
    margin-left: 6px;
    padding: 0 6px;
    border-radius: 8px;
    font-size: 11px;
    line-height: 16px;
    white-space: nowrap;
  }
  .ev-trail-tag.out {
    background: #fef3c7;
    color: #92400e;
  }
  .ev-trail-tag.in {
    background: #dcfce7;
    color: #166534;
  }
  .trail-suggest {
    margin-top: 8px;
    padding: 8px 10px;
    border: 1px solid #fde68a;
    border-radius: 8px;
    background: #fffbeb;
    font-size: 12px;
    color: #78350f;
  }
  .trail-suggest-title {
    font-weight: 600;
  }
  .trail-suggest-note {
    margin-top: 2px;
    color: #92400e;
  }
  .trail-suggest ul {
    margin: 6px 0 0;
    padding-left: 16px;
  }
  .trail-suggest a {
    color: #1d4ed8;
    word-break: break-word;
  }
  .trail-suggest-count {
    margin-left: 6px;
    color: #92400e;
  }
  .evidence-note {
    margin-top: 6px;
    font-size: 12px;
    color: #64748b;
    white-space: normal;
  }
  .evidence-meta {
    font-weight: 600;
  }
  .evidence-score {
    margin-left: 6px;
    font-weight: 400;
    color: #64748b;
  }
  .evidence-text {
    color: #334155;
  }
  .cite-tooltip {
    position: fixed;
    z-index: 10;
    box-sizing: border-box;
    padding: 8px 10px;
    border-radius: 8px;
    background: #1e293b;
    color: #f8fafc;
    font-size: 12px;
    line-height: 1.45;
    box-shadow: 0 4px 14px rgba(15, 23, 42, 0.25);
    /* 인용 문헌 링크를 누를 수 있도록 커서를 받는다. 넘치는 내용은 안에서 스크롤한다. */
    overflow-y: auto;
  }
  .tip-refs {
    margin-top: 6px;
    padding-top: 6px;
    border-top: 1px solid #334155;
  }
  .tip-refs-title {
    margin-bottom: 4px;
    color: #cbd5e1;
    font-weight: 700;
  }
  .cite-tooltip .ev-ref {
    color: #93c5fd;
  }
  .cite-tooltip .ev-ref.nolink {
    color: #e2e8f0;
  }
  .cite-tooltip .ev-ref-authors {
    color: #94a3b8;
  }
  .tip-title {
    font-weight: 700;
  }
  .tip-meta {
    margin: 1px 0 4px;
    color: #cbd5e1;
  }
  .tip-text {
    color: #e2e8f0;
  }
  .tip-hint {
    margin-top: 5px;
    font-size: 11px;
    color: #94a3b8;
  }
  .msg-user {
    align-self: flex-end;
    background-color: #0056b3;
    color: #ffffff;
    border-bottom-right-radius: 2px;
  }
  .msg-bot {
    align-self: flex-start;
    background-color: #ffffff;
    color: #1e293b;
    border: 1px solid #e2e8f0;
    border-bottom-left-radius: 2px;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.03);
  }
</style>
