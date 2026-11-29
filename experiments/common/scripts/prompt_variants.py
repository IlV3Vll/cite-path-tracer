"""KI-35(논문 구분) 측정용 프롬프트 변형. **측정 전용이며 제품 프롬프트(server/app/prompt.py)는 바꾸지 않는다.**

- `p0`: 제품 프롬프트 그대로(기준선).
- `v1`: 프롬프트만 바꾼다(API 계약·전송 필드 불변). 근거를 논문 ID별로 묶어 보여 주고 규칙 6을 구체화한다.
  변경은 두 가지뿐이고 나머지 규칙 1~5·7·8과 근거 블록 한 건의 본문 형식은 p0와 같다.
    1. 근거 블록을 논문 ID별로 묶는다(논문 첫 등장 순서, 논문 안에서는 원래 순서). 묶음 머리말 `## 논문 {id} (근거 …)`만 추가.
    2. 규칙 6: 사실·수치·결과를 말할 때 논문 ID를 함께 적고, 한 문장에서 다른 논문 내용을 합치지 않고,
       인용한 쪽과 인용된 쪽을 구분하고, 질문의 "이 논문"·논문 이름이 어느 ID인지 근거만으로 알 수 없으면 추측하지 않는다.
  현재 논문 표시(V2)와 논문 제목 전송(V3)은 전송 범위·API 계약 변경이라 이 변형에 넣지 않았다(사용자 결정: V1까지).

문구는 개별 문항의 내용을 보지 않고 일반 원칙으로 썼다. 다만 작성자(Claude)는 오귀속 유형 세 가지(현재 논문으로 잘못 서술, 두 논문의 값을 서로 바꿈,
방해 논문 문장을 다른 논문의 것으로 서술)를 알고 있었고, 평가 문항이 개발에 쓴 문항과 같은 48문항이므로 결과는 방향 확인용이다.
"""
from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path
from typing import Callable

HERE = Path(__file__).resolve().parent.parent  # 실험 폴더(scripts/의 상위). 데이터는 data/, 로컬 작업은 .work/
sys.path.insert(0, str(HERE.parents[1] / "server"))

from app.prompt import SYSTEM_PROMPT as P0_SYSTEM  # noqa: E402
from app.prompt import GenerationInput, _reference_lines, build_generation_input as build_p0  # noqa: E402
from app.schemas import ChatRequest  # noqa: E402
from app.store import Turn  # noqa: E402

_P0_RULE6 = "6. 서로 다른 논문의 주장을 섞지 않는다."
_V1_RULE6 = (
    "6. [근거]는 논문 ID별로 묶여 있다. 사실, 수치, 결과를 말할 때는 그것이 나온 논문 ID를 함께 적고, 한 문장 안에서 서로 다른 논문의 내용을 합치지 않는다. "
    "한 논문의 근거가 다른 논문을 인용한 문장이면 \"논문 A가 논문 B를 인용해 말한 내용\"과 \"논문 B 자체의 내용\"을 구분한다. "
    "논문 ID는 식별자일 뿐이다. 질문의 \"이 논문\"이나 논문 이름이 어느 논문 ID에 해당하는지 근거만으로 알 수 없으면 추측하지 말고 알 수 없다고 밝힌다."
)
assert P0_SYSTEM.count(_P0_RULE6) == 1, "server/app/prompt.py의 규칙 6 문구가 바뀌었다. V1 변형을 다시 확인한다"
V1_SYSTEM = P0_SYSTEM.replace(_P0_RULE6, _V1_RULE6)


def _block(e, request: ChatRequest) -> str:
    """근거 한 건의 본문. server/app/prompt.py `format_evidence`의 블록과 같은 형식이다(테스트가 포함 관계를 확인한다)."""
    head = f"[근거 {e.evidenceId}] 논문 {e.paperId} · chunk {e.chunkId}"
    if e.sectionHeading:
        head += f" · 섹션 {e.sectionHeading}"
    parts = [head]
    refs = _reference_lines(e, request.references)
    if refs:
        parts.append("이 chunk가 인용한 문헌(서지정보):")
        parts.extend(refs)
    parts.append("본문:")
    parts.append(e.text)
    return "\n".join(parts)


def format_evidence_v1(request: ChatRequest) -> str:
    order: list[str] = []
    by_paper: dict[str, list] = {}
    for e in request.evidence:
        if e.paperId not in by_paper:
            order.append(e.paperId)
            by_paper[e.paperId] = []
        by_paper[e.paperId].append(e)
    groups = []
    for paper in order:
        ids = ", ".join(e.evidenceId for e in by_paper[paper])
        groups.append(f"## 논문 {paper} (근거 {ids})\n\n" + "\n\n".join(_block(e, request) for e in by_paper[paper]))
    return "\n\n".join(groups)


def build_v1(request: ChatRequest, history: list[Turn]) -> GenerationInput:
    messages: list[dict[str, str]] = [{"role": "system", "content": V1_SYSTEM}]
    for turn in history:
        messages.append({"role": "user", "content": turn.question})
        messages.append({"role": "assistant", "content": turn.answer})
    messages.append({"role": "user", "content": f"[근거]\n{format_evidence_v1(request)}\n\n[질문]\n{request.question}"})
    return GenerationInput(messages=messages, evidence_ids=[e.evidenceId for e in request.evidence])


VARIANTS: dict[str, Callable[[ChatRequest, list[Turn]], GenerationInput]] = {"p0": build_p0, "v1": build_v1}

_CANNED = {
    "conversationId": "canned-0001",
    "question": "질문 예시",
    "evidence": [
        {"evidenceId": "T1E1", "paperId": "0000.00001", "chunkId": "S1_p0", "text": "본문 예시 하나", "referenceIds": []},
        {"evidenceId": "T1E2", "paperId": "0000.00002", "chunkId": "S2_p1", "sectionHeading": "섹션", "text": "본문 예시 둘", "referenceIds": []},
        {"evidenceId": "T1E3", "paperId": "0000.00001", "chunkId": "S3_p0", "text": "본문 예시 셋", "referenceIds": []},
    ],
    "references": [],
}


def prompt_sha(variant: str) -> str:
    """변형이 만드는 메시지 전체(시스템 프롬프트 + 근거 형식)의 해시. 고정한 예시 요청으로 계산한다."""
    messages = VARIANTS[variant](ChatRequest.model_validate(_CANNED), []).messages
    return hashlib.sha256(json.dumps(messages, ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()[:12]
