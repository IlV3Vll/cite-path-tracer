/*
 * 기록 삭제의 기간 선택(Trail 메뉴 → 설정 → 기록 삭제). 순수 모듈이라 Node 테스트가 그대로 불러온다.
 * 기준은 Trail의 마지막 갱신 시각(`updatedAt`)이다: "지난 1시간"은 최근 1시간 안에 갱신된 Trail을 뜻한다.
 */

export type HistoryRangeId = 'all' | 'hour' | 'day' | 'week';

export interface HistoryRange {
  id: HistoryRangeId;
  label: string;
  /** 지금부터 거슬러 올라가는 길이(ms). 전체는 null. */
  ms: number | null;
}

const HOUR = 60 * 60 * 1000;

/** 화면에 보이는 순서. */
export const HISTORY_RANGES: readonly HistoryRange[] = [
  { id: 'all', label: '전체', ms: null },
  { id: 'hour', label: '지난 1시간', ms: HOUR },
  { id: 'day', label: '지난 24시간', ms: 24 * HOUR },
  { id: 'week', label: '지난 7일', ms: 7 * 24 * HOUR },
];

/** 처음 선택돼 있는 기간. 가장 좁은 기간이라 실수로 많이 지우지 않는다. */
export const DEFAULT_HISTORY_RANGE: HistoryRangeId = 'hour';

/** 이 시각 이후(포함)에 갱신된 Trail이 삭제 대상이다. 전체는 0이다. */
export function historyRangeStart(id: HistoryRangeId, now: number): number {
  const range = HISTORY_RANGES.find((r) => r.id === id);
  if (!range || range.ms === null) return 0;
  return Math.max(0, now - range.ms);
}
