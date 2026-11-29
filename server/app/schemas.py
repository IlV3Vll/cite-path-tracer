"""생성 API 요청 스키마 (docs/02 §2.9 API 계약 v1, 결정 D-13).

`extra="forbid"`로 승인되지 않은 필드(rawText, URL, DOI, 점수, 임베딩 등)가 오면 거절한다.
클라이언트 실수로 전송 범위가 넓어지는 것을 서버에서도 막기 위해서다.
한도 값은 튜닝한 값이 아니라 임시 상한이다.
"""
from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

MAX_EVIDENCE = 10
MAX_EVIDENCE_TEXT = 8000
MAX_QUESTION = 2000
MAX_REFERENCES = 100
MAX_REFERENCE_IDS = 100
MAX_AUTHORS = 50


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Evidence(_Strict):
    evidenceId: str = Field(min_length=1, max_length=64)
    paperId: str = Field(min_length=1, max_length=128)
    chunkId: str = Field(min_length=1, max_length=128)
    sectionHeading: str | None = Field(default=None, max_length=300)
    text: str = Field(min_length=1, max_length=MAX_EVIDENCE_TEXT)
    referenceIds: list[str] = Field(default_factory=list, max_length=MAX_REFERENCE_IDS)

    @field_validator("text")
    @classmethod
    def _text_not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("근거 본문이 비어 있다")
        return value


class Reference(_Strict):
    paperId: str = Field(min_length=1, max_length=128)
    refKey: str = Field(min_length=1, max_length=128)
    label: str | None = Field(default=None, max_length=64)
    title: str | None = Field(default=None, max_length=500)
    authors: list[str] = Field(default_factory=list, max_length=MAX_AUTHORS)
    year: str | None = Field(default=None, max_length=16)


class ChatRequest(_Strict):
    conversationId: str = Field(min_length=8, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    question: str = Field(min_length=1, max_length=MAX_QUESTION)
    evidence: list[Evidence] = Field(min_length=1, max_length=MAX_EVIDENCE)
    references: list[Reference] = Field(default_factory=list, max_length=MAX_REFERENCES)

    @field_validator("question")
    @classmethod
    def _question_not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("질문이 비어 있다")
        return value

    @model_validator(mode="after")
    def _check_consistency(self) -> "ChatRequest":
        ids = [e.evidenceId for e in self.evidence]
        if len(set(ids)) != len(ids):
            raise ValueError("evidenceId가 중복된다")
        # references는 evidence가 실제로 인용한 항목만 허용한다(전체 참고문헌 목록 전송 금지).
        cited = {(e.paperId, key) for e in self.evidence for key in e.referenceIds}
        seen: set[tuple[str, str]] = set()
        for ref in self.references:
            pair = (ref.paperId, ref.refKey)
            if pair not in cited:
                raise ValueError("근거가 인용하지 않은 참고문헌이 포함되어 있다")
            if pair in seen:
                raise ValueError("참고문헌이 중복된다")
            seen.add(pair)
        return self


class PlanRequest(_Strict):
    """`POST /v1/plan` 요청. 질문과 conversationId만 보낸다(근거·참고문헌·논문 메타데이터는 보내지 않는다)."""

    conversationId: str = Field(min_length=8, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    question: str = Field(min_length=1, max_length=MAX_QUESTION)

    @field_validator("question")
    @classmethod
    def _question_not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("질문이 비어 있다")
        return value
