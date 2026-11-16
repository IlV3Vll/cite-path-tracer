"""대화 이력 저장소 (결정 D-4, D-5, D-14).

저장하는 것은 (사용자, conversationId)별 질문·답변 쌍뿐이다. 근거 chunk와 참고문헌 메타데이터는 저장하지 않는다.
메모리 구현이라 서버를 재시작하면 사라진다. 영속화, 보존 기간, 삭제 정책은 미결정이다.
대화당 저장 턴 수 상한은 메모리 무한 증가를 막는 임시 값이다.
"""
from __future__ import annotations

from dataclasses import dataclass

DEFAULT_MAX_TURNS_STORED = 200


@dataclass(frozen=True)
class Turn:
    question: str
    answer: str


class ConversationStore:
    def __init__(self, max_turns_stored: int = DEFAULT_MAX_TURNS_STORED) -> None:
        self._max = max_turns_stored
        self._turns: dict[tuple[str, str], list[Turn]] = {}

    def history(
        self, user_key: str, conversation_id: str, max_turns: int, max_chars: int | None = None
    ) -> list[Turn]:
        """최근 턴부터 거슬러 올라가며 담는다. 턴 수 상한과 글자 예산(질문+답변 글자 수 합) 중 먼저 걸리는 쪽에서 멈춘다.

        턴을 중간에서 자르지 않고 통째로 버린다. 가장 최근 턴 하나가 예산보다 길면 이력은 비어 있게 된다.
        """
        if max_turns <= 0:
            return []
        recent = self._turns.get((user_key, conversation_id), [])[-max_turns:]
        if max_chars is None:
            return list(recent)
        kept: list[Turn] = []
        used = 0
        for turn in reversed(recent):
            size = len(turn.question) + len(turn.answer)
            if used + size > max_chars:
                break
            kept.append(turn)
            used += size
        kept.reverse()
        return kept

    def append(self, user_key: str, conversation_id: str, turn: Turn) -> None:
        turns = self._turns.setdefault((user_key, conversation_id), [])
        turns.append(turn)
        if len(turns) > self._max:
            del turns[: len(turns) - self._max]
