/*
 * "방금", "5분 전", "3시간 전", "어제"처럼 짧은 한국어 상대 시간. Trail 메뉴의 이력 목록에 쓴다. 순수 함수.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * `then`이 `now`보다 얼마나 전인지. 미래이거나 1분 안이면 "방금", 7일이 넘으면 날짜("11월 3일", 해가 다르면 "2025년 11월 3일").
 * 날짜 표기는 실행 환경의 시간대를 쓴다.
 */
export function formatRelativeTime(then: number, now: number): string {
  if (!Number.isFinite(then) || !Number.isFinite(now)) return "";
  const diff = now - then;
  if (diff < MINUTE) return "방금";
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)}분 전`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)}시간 전`;
  if (diff < 2 * DAY) return "어제";
  if (diff < 7 * DAY) return `${Math.floor(diff / DAY)}일 전`;
  const d = new Date(then);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return `${sameYear ? "" : `${d.getFullYear()}년 `}${d.getMonth() + 1}월 ${d.getDate()}일`;
}
