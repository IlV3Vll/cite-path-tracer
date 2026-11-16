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

    def history(self, user_key: str, conversation_id: str, max_turns: int) -> list[Turn]:
        if max_turns <= 0:
            return []
        return list(self._turns.get((user_key, conversation_id), [])[-max_turns:])

    def append(self, user_key: str, conversation_id: str, turn: Turn) -> None:
        turns = self._turns.setdefault((user_key, conversation_id), [])
        turns.append(turn)
        if len(turns) > self._max:
            del turns[: len(turns) - self._max]
