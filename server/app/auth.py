"""익명 Bearer 토큰 (결정 D-5). 계정 로그인은 없다.

토큰은 서버가 발급하는 불투명 문자열이고, 서버에는 해시만 저장한다.
메모리 저장소이므로 서버를 재시작하면 모든 토큰이 무효가 된다(클라이언트는 새로 발급받는다).
발급 수 상한과 FIFO 제거는 임시 안전장치이며 남용 방지 정책은 미결정이다.
"""
from __future__ import annotations

import hashlib
import secrets
from collections import OrderedDict

DEFAULT_MAX_SESSIONS = 10_000


def _digest(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


class TokenStore:
    def __init__(self, max_sessions: int = DEFAULT_MAX_SESSIONS) -> None:
        self._max = max_sessions
        self._users: OrderedDict[str, None] = OrderedDict()

    def issue(self) -> str:
        token = secrets.token_urlsafe(32)
        self._users[_digest(token)] = None
        while len(self._users) > self._max:
            self._users.popitem(last=False)
        return token

    def verify(self, token: str) -> str | None:
        """유효하면 사용자 키(토큰 해시)를 돌려준다. 해시 전체는 로그에 남기지 않는다."""
        key = _digest(token)
        return key if key in self._users else None
