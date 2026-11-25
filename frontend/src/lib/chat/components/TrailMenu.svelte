<script>
  /*
   * Trail 메뉴: more_vert 아이콘 버튼(원형 ripple)과 popover.
   * popover에는 이전 Trail 최대 8개(최근 갱신순)와 "새로운 트레일 시작하기"가 있다.
   * 이전 Trail을 고르면 D-6의 "병합"이다: 지금 Trail에 질문이 없을 때만 가능하고(canMergeIntoPrevious),
   * 합치면 그 Trail의 대화로 이어지며 지금 읽는 논문은 질문하면 그 Trail에 추가된다.
   * 지금 Trail에 질문이 있으면 항목은 비활성으로 보이고, 누르면 이유를 안내한다.
   */
  import { tick } from 'svelte';
  import { trailChatStore } from '../chatStore.svelte';
  import { ripple } from './ripple.ts';
  import { formatRelativeTime } from '../relativeTime.ts';

  const MENU_ID = 'trail-menu-popover';

  let open = $state(false);
  /** @type {'loading' | 'ready' | 'error'} */
  let loadState = $state('loading');
  /** @type {import('../trailStore.ts').TrailSummary[]} */
  let trails = $state([]);
  let notice = $state('');
  let busy = $state(false);
  let now = $state(Date.now());

  /** @type {HTMLElement | undefined} */
  let root = $state();
  /** @type {HTMLButtonElement | undefined} */
  let trigger = $state();
  /** @type {HTMLElement | undefined} */
  let menu = $state();
  /** 열 때마다 올려, 늦게 도착한 이전 목록이 지금 목록을 덮어쓰지 않게 한다. */
  let openSeq = 0;

  /** 합치기를 시도한 뒤 실패한 이유(목록을 연 뒤 상태가 바뀐 경우 등). */
  const REASONS = {
    'has-questions': '지금 Trail에 질문이 있어 이전 Trail에 합칠 수 없습니다.',
    busy: '답변을 생성하는 중에는 옮길 수 없습니다.',
    'not-found': '이 Trail을 불러오지 못했습니다. 메뉴를 다시 열어 주세요.',
    unavailable: '이 환경에서는 이전 Trail을 불러올 수 없습니다.',
  };

  async function openMenu() {
    const seq = ++openSeq;
    open = true;
    notice = '';
    now = Date.now();
    loadState = 'loading';
    try {
      const list = await trailChatStore.listPreviousTrails();
      if (seq !== openSeq) return;
      trails = list;
      loadState = 'ready';
    } catch (err) {
      if (seq !== openSeq) return;
      console.warn('[TrailMenu] 이전 Trail 목록을 불러오지 못했습니다:', err);
      loadState = 'error';
    }
    await tick();
    if (seq === openSeq && open) items()[0]?.focus();
  }

  /** @param {boolean} [returnFocus] */
  function closeMenu(returnFocus = false) {
    openSeq++;
    open = false;
    busy = false;
    if (returnFocus) trigger?.focus();
  }

  function toggle() {
    if (open) closeMenu();
    else void openMenu();
  }

  /** @returns {HTMLElement[]} */
  function items() {
    return menu ? Array.from(menu.querySelectorAll('[role="menuitem"]')) : [];
  }

  /** @param {KeyboardEvent} e */
  function onMenuKeydown(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeMenu(true);
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const list = items();
    if (list.length === 0) return;
    const at = list.indexOf(/** @type {HTMLElement} */ (document.activeElement));
    const next =
      e.key === 'Home' ? 0
      : e.key === 'End' ? list.length - 1
      : e.key === 'ArrowDown' ? (at + 1) % list.length
      : (at - 1 + list.length) % list.length;
    list[next].focus();
  }

  // 메뉴 밖을 누르면 닫는다.
  $effect(() => {
    if (!open) return;
    /** @param {PointerEvent} e */
    const onOutside = (e) => {
      if (root && !root.contains(/** @type {Node} */ (e.target))) closeMenu();
    };
    window.addEventListener('pointerdown', onOutside, true);
    return () => window.removeEventListener('pointerdown', onOutside, true);
  });

  /** @param {string} id */
  async function pick(id) {
    // 합칠 수 없는 상태(질문이 있거나 답변 생성 중)의 이유는 목록 위 안내에 이미 있으므로 알림을 또 띄우지 않는다.
    if (busy || !trailChatStore.canMergeIntoPrevious) return;
    busy = true;
    notice = '';
    const result = await trailChatStore.switchToTrail(id);
    busy = false;
    if (result.ok) closeMenu(true);
    else notice = REASONS[result.reason];
  }

  function startNew() {
    trailChatStore.resetTrail();
    closeMenu(true);
  }

  /** @param {import('../trailStore.ts').TrailSummary} t */
  function paperLabel(t) {
    if (t.paperCount === 0) return '논문 없음';
    return t.paperCount === 1 ? t.firstPaper : `${t.firstPaper} 외 ${t.paperCount - 1}편`;
  }

  let canMerge = $derived(trailChatStore.canMergeIntoPrevious);
</script>

<div class="trail-menu" bind:this={root}>
  <button
    bind:this={trigger}
    class="icon-btn"
    class:open
    type="button"
    aria-label="Trail 메뉴"
    title="Trail 메뉴"
    aria-haspopup="menu"
    aria-expanded={open}
    aria-controls={MENU_ID}
    onclick={toggle}
    use:ripple
  >
    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true" focusable="false">
      <circle cx="12" cy="5" r="2" />
      <circle cx="12" cy="12" r="2" />
      <circle cx="12" cy="19" r="2" />
    </svg>
  </button>

  {#if open}
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div
      bind:this={menu}
      id={MENU_ID}
      class="popover"
      role="menu"
      aria-label="Trail"
      tabindex="-1"
      onkeydown={onMenuKeydown}
    >
      <div class="scroll">
      <div class="section-label">이전 Trail</div>

      {#if loadState === 'loading'}
        <div class="state-text" role="status">불러오는 중…</div>
      {:else if loadState === 'error'}
        <div class="state-text">이전 Trail 목록을 불러오지 못했습니다.</div>
      {:else if trails.length === 0}
        <div class="state-text">이전 Trail이 없습니다.</div>
      {:else}
        {#if !canMerge}
          <div class="hint">지금 Trail에 질문이 있어 이전 Trail로 옮길 수 없습니다. 아래 "새로운 트레일 시작하기"로 새로 시작한 뒤 선택하세요.</div>
        {/if}
        <div class="trail-list">
          {#each trails as t (t.id)}
            <button
              type="button"
              class="item"
              class:disabled={!canMerge || busy}
              role="menuitem"
              aria-disabled={!canMerge || busy}
              title={t.title || paperLabel(t)}
              onclick={() => pick(t.id)}
            >
              <span class="item-title">{t.title || '제목 없음'}</span>
              <span class="item-meta">
                <span class="item-papers">{paperLabel(t)}</span>
                <span class="item-time">{formatRelativeTime(t.updatedAt, now)}</span>
              </span>
            </button>
          {/each}
        </div>
      {/if}

      {#if notice}
        <div class="notice" role="alert">{notice}</div>
      {/if}
      </div>

      <div class="footer">
      <button type="button" class="item new-item" role="menuitem" onclick={startNew}>
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false">
          <path d="M12 5v14M5 12h14" />
        </svg>
        새로운 트레일 시작하기
      </button>
      </div>
    </div>
  {/if}
</div>

<style>
  .trail-menu {
    position: relative;
  }
  .icon-btn {
    position: relative;
    overflow: hidden;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    padding: 0;
    margin: -4px -6px -4px 0;
    border: none;
    border-radius: 50%;
    background: transparent;
    color: #64748b;
    cursor: pointer;
    transition: background-color 0.15s ease;
  }
  .icon-btn:hover,
  .icon-btn.open {
    background: rgba(100, 116, 139, 0.14);
  }
  .icon-btn:focus-visible {
    outline: 2px solid #3b82f6;
    outline-offset: 1px;
  }
  .popover {
    position: absolute;
    top: calc(100% + 6px);
    right: -6px;
    z-index: 100;
    width: 292px;
    max-width: calc(100vw - 20px);
    max-height: min(70vh, 520px);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    padding: 8px 0;
    background: #ffffff;
    border: 1px solid #e2e8f0;
    border-radius: 10px;
    box-shadow: 0 8px 24px rgba(15, 23, 42, 0.14);
    outline: none;
  }
  @media (prefers-reduced-motion: no-preference) {
    .popover {
      transform-origin: top right;
      animation: pop-in 0.14s ease-out;
    }
  }
  @keyframes pop-in {
    from {
      opacity: 0;
      transform: scale(0.96);
    }
    to {
      opacity: 1;
      transform: scale(1);
    }
  }
  /* 목록만 스크롤하고 "새로운 트레일 시작하기"는 항상 보이게 고정한다. */
  .scroll {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
  }
  .footer {
    flex: none;
    margin-top: 6px;
    padding-top: 6px;
    border-top: 1px solid #f1f5f9;
  }
  .section-label {
    padding: 2px 14px 6px;
    font-size: 11px;
    font-weight: 700;
    color: #64748b;
  }
  .state-text {
    padding: 8px 14px 10px;
    font-size: 12px;
    color: #94a3b8;
  }
  .hint {
    margin: 0 10px 4px;
    padding: 6px 8px;
    font-size: 11px;
    line-height: 1.45;
    color: #92400e;
    background: #fffbeb;
    border-radius: 6px;
  }
  .notice {
    margin: 6px 10px 2px;
    padding: 6px 8px;
    font-size: 11px;
    line-height: 1.45;
    color: #b91c1c;
    background: #fef2f2;
    border-radius: 6px;
  }
  .trail-list {
    display: flex;
    flex-direction: column;
  }
  .item {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 2px;
    width: 100%;
    padding: 7px 14px;
    border: none;
    background: transparent;
    text-align: left;
    font: inherit;
    color: #1e293b;
    cursor: pointer;
  }
  .item:hover,
  .item:focus-visible {
    background: #f1f5f9;
    outline: none;
  }
  .item:focus-visible {
    box-shadow: inset 2px 0 0 #3b82f6;
  }
  .item.disabled {
    color: #94a3b8;
    cursor: not-allowed;
  }
  .item.disabled:hover {
    background: transparent;
  }
  .item-title {
    font-size: 13px;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .item-meta {
    display: flex;
    gap: 8px;
    font-size: 11px;
    color: #94a3b8;
  }
  .item-papers {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .item-time {
    flex: none;
    white-space: nowrap;
  }
  .new-item {
    flex-direction: row;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    font-weight: 600;
    color: #1d4ed8;
  }
</style>
