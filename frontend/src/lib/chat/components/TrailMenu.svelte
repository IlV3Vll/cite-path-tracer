<script>
  /*
   * Trail 메뉴: more_vert 아이콘 버튼(원형 ripple)과 popover.
   * - 처음 화면: 이전 Trail 최대 8개(최근 갱신순), 아래에 "새로운 트레일 시작하기"와 "설정".
   *   이전 Trail을 고르면 그 Trail의 대화로 옮겨 간다(D-6). 지금 Trail에 질문이 있어도 옮길 수 있고, 지금 Trail은 이력에 남는다.
   *   지금 읽는 논문은 질문하면 옮긴 Trail에 추가된다.
   * - 설정: popover가 "뒤로가기 | 기록 삭제" 화면으로 바뀐다. 기간(전체 / 지난 1시간 기본 / 지난 24시간 / 지난 7일)을 고르고 삭제한다.
   *   기준은 Trail의 마지막 갱신 시각이다. 지우는 것은 로컬 Trail 기록뿐이다(chatStore.clearTrails).
   *   "전체"는 되돌릴 수 없는 범위가 가장 크므로 삭제를 누르면 한 번 더 확인한다(취소가 기본 포커스). 나머지 기간은 바로 지운다.
   */
  import { tick } from 'svelte';
  import { trailChatStore } from '../chatStore.svelte';
  import { ripple } from './ripple.ts';
  import { formatRelativeTime } from '../relativeTime.ts';
  import { DEFAULT_HISTORY_RANGE, HISTORY_RANGES, historyRangeStart } from '../historyRange.ts';

  const MENU_ID = 'trail-menu-popover';

  let open = $state(false);
  /** @type {'main' | 'settings'} */
  let view = $state('main');
  /** @type {'loading' | 'ready' | 'error'} */
  let loadState = $state('loading');
  /** @type {import('../trailStore.ts').TrailSummary[]} */
  let trails = $state([]);
  let notice = $state('');
  let busy = $state(false);
  let now = $state(Date.now());

  /** @type {import('../historyRange.ts').HistoryRangeId} */
  let range = $state(DEFAULT_HISTORY_RANGE);
  /** @type {'loading' | 'ready' | 'error'} */
  let previewState = $state('loading');
  /** @type {import('../chatStore.svelte').ClearTrailsPreview | null} */
  let preview = $state(null);
  let clearMessage = $state('');
  let clearError = $state('');
  /** "전체" 삭제 확인 단계. 기간을 바꾸거나 화면을 떠나면 해제한다. */
  let confirming = $state(false);

  /** @type {HTMLElement | undefined} */
  let root = $state();
  /** @type {HTMLButtonElement | undefined} */
  let trigger = $state();
  /** @type {HTMLElement | undefined} */
  let menu = $state();
  /** 열 때마다 올려, 늦게 도착한 이전 목록이 지금 목록을 덮어쓰지 않게 한다. */
  let openSeq = 0;
  /** 기간을 바꿀 때마다 올려, 늦게 도착한 삭제 대상 수가 지금 선택을 덮어쓰지 않게 한다. */
  let previewSeq = 0;

  /** 옮기기를 시도한 뒤 실패한 이유(목록을 연 뒤 상태가 바뀐 경우 등). */
  const REASONS = {
    'not-found': '이 Trail을 불러오지 못했습니다. 메뉴를 다시 열어 주세요.',
    unavailable: '이 환경에서는 이전 Trail을 불러올 수 없습니다.',
  };

  /** 이전 Trail 목록을 다시 읽는다. 더 새로운 읽기가 시작되면 이 결과는 버린다. */
  async function loadTrails() {
    const seq = ++openSeq;
    notice = '';
    now = Date.now();
    loadState = 'loading';
    try {
      const list = await trailChatStore.listPreviousTrails();
      if (seq !== openSeq) return false;
      trails = list;
      loadState = 'ready';
    } catch (err) {
      if (seq !== openSeq) return false;
      console.warn('[TrailMenu] 이전 Trail 목록을 불러오지 못했습니다:', err);
      loadState = 'error';
    }
    return true;
  }

  async function openMenu() {
    open = true;
    view = 'main';
    const current = await loadTrails();
    await tick();
    if (current && open) items()[0]?.focus();
  }

  /** @param {boolean} [returnFocus] */
  function closeMenu(returnFocus = false) {
    openSeq++;
    previewSeq++;
    open = false;
    view = 'main';
    busy = false;
    confirming = false;
    if (returnFocus) trigger?.focus();
  }

  function toggle() {
    if (open) closeMenu();
    else void openMenu();
  }

  /** @returns {HTMLElement[]} */
  function items() {
    return menu ? Array.from(menu.querySelectorAll('[data-nav]:not([disabled])')) : [];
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
    if (busy) return;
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

  // ── 설정 → 기록 삭제

  async function openSettings() {
    view = 'settings';
    range = DEFAULT_HISTORY_RANGE;
    confirming = false;
    clearMessage = '';
    clearError = '';
    void refreshPreview();
    await tick();
    menu?.querySelector('[role="radio"][aria-checked="true"]')?.focus();
  }

  async function backToMain() {
    previewSeq++;
    confirming = false;
    view = 'main';
    // 설정에서 기록을 지웠을 수 있으므로 목록을 다시 읽는다.
    const current = await loadTrails();
    await tick();
    if (current && open && view === 'main') items().find((el) => el.dataset.nav === 'settings')?.focus();
  }

  async function refreshPreview() {
    const seq = ++previewSeq;
    previewState = 'loading';
    try {
      const result = await trailChatStore.previewClearTrails(historyRangeStart(range, Date.now()));
      if (seq !== previewSeq) return;
      preview = result;
      previewState = result ? 'ready' : 'error';
    } catch (err) {
      if (seq !== previewSeq) return;
      console.warn('[TrailMenu] 삭제 대상을 확인하지 못했습니다:', err);
      previewState = 'error';
    }
  }

  /** @param {import('../historyRange.ts').HistoryRangeId} id */
  function selectRange(id) {
    if (busy || id === range) return;
    range = id;
    confirming = false;
    clearMessage = '';
    clearError = '';
    void refreshPreview();
  }

  function canClear() {
    return !busy && previewState === 'ready' && !!preview && preview.count > 0;
  }

  /** 삭제 버튼. "전체"면 확인 단계로 넘어가고, 그 밖의 기간은 바로 지운다. */
  async function requestClear() {
    if (!canClear()) return;
    if (range !== 'all') {
      await clearHistory();
      return;
    }
    clearMessage = '';
    clearError = '';
    confirming = true;
    await tick();
    menu?.querySelector('[data-nav="cancel"]')?.focus();
  }

  async function cancelConfirm() {
    confirming = false;
    await tick();
    menu?.querySelector('[data-nav="delete"]')?.focus();
  }

  async function clearHistory() {
    if (!canClear()) return;
    confirming = false;
    busy = true;
    clearMessage = '';
    clearError = '';
    previewSeq++; // 진행 중이던 대상 수 조회가 결과를 덮어쓰지 않게 한다.
    const result = await trailChatStore.clearTrails(historyRangeStart(range, Date.now()));
    busy = false;
    if (result.ok) {
      clearMessage =
        `Trail ${result.deleted}개를 삭제했습니다.` + (result.resetCurrent ? ' 지금 Trail을 비우고 새로 시작했습니다.' : '');
    } else {
      clearError =
        result.reason === 'unavailable' ? '이 환경에서는 기록을 삭제할 수 없습니다.' : '기록을 삭제하지 못했습니다. 다시 시도해 주세요.';
    }
    void refreshPreview();
  }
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
      role={view === 'main' ? 'menu' : 'group'}
      aria-label={view === 'main' ? 'Trail' : '기록 삭제'}
      tabindex="-1"
      onkeydown={onMenuKeydown}
    >
      {#if view === 'main'}
        <div class="scroll">
          <div class="section-label">이전 Trail</div>

          {#if loadState === 'loading'}
            <div class="state-text" role="status">불러오는 중…</div>
          {:else if loadState === 'error'}
            <div class="state-text">이전 Trail 목록을 불러오지 못했습니다.</div>
          {:else if trails.length === 0}
            <div class="state-text">이전 Trail이 없습니다.</div>
          {:else}
            <div class="trail-list">
              {#each trails as t (t.id)}
                <button
                  type="button"
                  class="item"
                  class:disabled={busy}
                  role="menuitem"
                  data-nav="trail"
                  aria-disabled={busy}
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
          <button type="button" class="item row-item" role="menuitem" data-nav="new" onclick={startNew}>
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false">
              <path d="M12 5v14M5 12h14" />
            </svg>
            새로운 트레일 시작하기
          </button>
          <button type="button" class="item row-item" role="menuitem" data-nav="settings" onclick={openSettings}>
            <span class="row-label">설정</span>
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
              <path d="M9 6l6 6-6 6" />
            </svg>
          </button>
        </div>
      {:else}
        <div class="settings-head">
          <button type="button" class="back-btn" data-nav="back" aria-label="뒤로" title="뒤로" onclick={backToMain} use:ripple>
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
              <path d="M15 6l-6 6 6 6" />
            </svg>
          </button>
          <span class="head-sep" aria-hidden="true"></span>
          <span class="settings-title">기록 삭제</span>
        </div>

        <div class="scroll settings-body">
          <div class="section-label" id="clear-range-label">삭제할 기간</div>
          <div class="chips" role="radiogroup" aria-labelledby="clear-range-label">
            {#each HISTORY_RANGES as r (r.id)}
              <button
                type="button"
                class="chip"
                class:selected={range === r.id}
                role="radio"
                data-nav="range"
                aria-checked={range === r.id}
                onclick={() => selectRange(r.id)}
              >
                {r.label}
              </button>
            {/each}
          </div>

          <div class="summary" role="status">
            {#if previewState === 'loading'}
              삭제 대상을 확인하는 중…
            {:else if previewState === 'error' || !preview}
              삭제 대상을 확인하지 못했습니다.
            {:else if preview.count === 0}
              삭제할 Trail이 없습니다.
            {:else}
              Trail {preview.count}개가 삭제됩니다.{preview.includesCurrent ? ' 지금 Trail도 포함되어 대화가 비워지고 새로 시작합니다.' : ''}
            {/if}
          </div>

          {#if confirming && preview}
            <div class="confirm" role="alertdialog" aria-label="전체 기록 삭제 확인" aria-describedby="clear-confirm-text">
              <p id="clear-confirm-text" class="confirm-text">
                Trail {preview.count}개를 모두 삭제합니다.{preview.includesCurrent ? ' 지금 Trail의 대화도 비워집니다.' : ''} 되돌릴 수 없습니다.
              </p>
              <div class="confirm-actions">
                <button type="button" class="cancel-btn" data-nav="cancel" onclick={cancelConfirm}>취소</button>
                <button type="button" class="confirm-btn" data-nav="confirm" onclick={clearHistory}>모두 삭제</button>
              </div>
            </div>
          {:else}
            <button
              type="button"
              class="clear-btn"
              data-nav="delete"
              disabled={!canClear()}
              onclick={requestClear}
            >
              {busy ? '삭제하는 중…' : '삭제'}
            </button>
          {/if}

          {#if clearMessage}
            <div class="done" role="status">{clearMessage}</div>
          {/if}
          {#if clearError}
            <div class="notice" role="alert">{clearError}</div>
          {/if}

          <p class="fineprint">
            이 기기에 저장된 Trail 기록(대화와 Trail의 논문 목록)만 지웁니다. 저장된 논문과 임베딩은 지우지 않고(30일이 지나면 자동 정리),
            이미 서버에 전송된 대화 이력도 지워지지 않습니다. 삭제한 기록은 되돌릴 수 없습니다.
          </p>
        </div>
      {/if}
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
  /* 목록만 스크롤하고 아래 "새로운 트레일 시작하기"·"설정"은 항상 보이게 고정한다. */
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
    cursor: wait;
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
  /* 새 트레일·설정 줄: 색을 넣지 않고 글자색을 목록과 같게 둔다. */
  .row-item {
    flex-direction: row;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    font-weight: 600;
  }
  .row-label {
    flex: 1;
  }

  /* 설정 → 기록 삭제 */
  .settings-head {
    flex: none;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 10px 8px;
    border-bottom: 1px solid #f1f5f9;
  }
  .back-btn {
    position: relative;
    overflow: hidden;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    padding: 0;
    border: none;
    border-radius: 50%;
    background: transparent;
    color: #475569;
    cursor: pointer;
  }
  .back-btn:hover {
    background: rgba(100, 116, 139, 0.14);
  }
  .back-btn:focus-visible {
    outline: 2px solid #3b82f6;
    outline-offset: 1px;
  }
  .head-sep {
    width: 1px;
    height: 16px;
    background: #cbd5e1;
  }
  .settings-title {
    font-size: 13px;
    font-weight: 700;
    color: #1e293b;
  }
  .settings-body {
    padding-top: 10px;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding: 0 14px 4px;
  }
  .chip {
    padding: 5px 11px;
    border: 1px solid #cbd5e1;
    border-radius: 999px;
    background: #ffffff;
    font: inherit;
    font-size: 12px;
    color: #475569;
    cursor: pointer;
  }
  .chip:hover {
    background: #f1f5f9;
  }
  .chip.selected {
    border-color: #1e293b;
    background: #f1f5f9;
    color: #1e293b;
    font-weight: 600;
  }
  .chip:focus-visible {
    outline: 2px solid #3b82f6;
    outline-offset: 1px;
  }
  .summary {
    margin: 8px 14px 8px;
    font-size: 12px;
    line-height: 1.5;
    color: #475569;
  }
  .clear-btn {
    display: block;
    width: calc(100% - 28px);
    margin: 0 14px;
    padding: 7px 0;
    border: none;
    border-radius: 6px;
    background: #1e293b;
    font: inherit;
    font-size: 13px;
    font-weight: 600;
    color: #ffffff;
    cursor: pointer;
  }
  .clear-btn:hover:not(:disabled) {
    background: #0f172a;
  }
  .clear-btn:focus-visible {
    outline: 2px solid #3b82f6;
    outline-offset: 2px;
  }
  .clear-btn:disabled {
    background: #e2e8f0;
    color: #94a3b8;
    cursor: not-allowed;
  }
  .confirm {
    margin: 0 14px;
    padding: 10px 12px;
    border: 1px solid #cbd5e1;
    border-radius: 6px;
    background: #f8fafc;
  }
  .confirm-text {
    margin: 0 0 8px;
    font-size: 12px;
    line-height: 1.5;
    color: #1e293b;
  }
  .confirm-actions {
    display: flex;
    gap: 6px;
  }
  .cancel-btn,
  .confirm-btn {
    flex: 1;
    padding: 6px 0;
    border-radius: 6px;
    font: inherit;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
  }
  .cancel-btn {
    border: 1px solid #cbd5e1;
    background: #ffffff;
    color: #1e293b;
  }
  .cancel-btn:hover {
    background: #f1f5f9;
  }
  .confirm-btn {
    border: none;
    background: #1e293b;
    color: #ffffff;
  }
  .confirm-btn:hover {
    background: #0f172a;
  }
  .cancel-btn:focus-visible,
  .confirm-btn:focus-visible {
    outline: 2px solid #3b82f6;
    outline-offset: 2px;
  }
  .done {
    margin: 8px 14px 0;
    font-size: 12px;
    line-height: 1.5;
    color: #1e293b;
  }
  .fineprint {
    margin: 10px 14px 6px;
    font-size: 11px;
    line-height: 1.5;
    color: #94a3b8;
  }
</style>
