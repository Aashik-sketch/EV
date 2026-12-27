"""Pydantic schemas for everything EV exports for training. Validation happens before any model sees the data."""
from __future__ import annotations

import re
from typing import List, Literal, Optional

from pydantic import BaseModel, Field, field_validator

# Patterns removed before training: keys, passwords, OTPs, emails, phone numbers, card and ID numbers.
SENSITIVE = [
    (re.compile(r"\b(?:gsk_|sk-or-|sk-ant-|csk-|AIza|ghp_|xox[bp]-)[A-Za-z0-9_\-]{12,}"), "[KEY]"),
    (re.compile(r"(?i)\b(?:password|passcode|pwd|otp|pin)\b\s*(?:is|:|=)?\s*\S+"), "[SECRET]"),
    (re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+"), "[EMAIL]"),
    (re.compile(r"(?<!\d)(?:\+?91[\s-]?)?[6-9]\d{9}(?!\d)"), "[PHONE]"),
    (re.compile(r"(?<!\d)\d{4}[\s-]?\d{4}[\s-]?\d{4}(?:[\s-]?\d{4})?(?!\d)"), "[NUMBER]"),
]


def scrub(text: str) -> str:
    for pattern, repl in SENSITIVE:
        text = pattern.sub(repl, text)
    return text


class Message(BaseModel):
    role: Literal["system", "user", "assistant"]
    content: str = Field(min_length=1, max_length=20000)

    @field_validator("content")
    @classmethod
    def clean(cls, v: str) -> str:
        return scrub(v.strip())


class Conversation(BaseModel):
    messages: List[Message] = Field(min_length=2)

    @field_validator("messages")
    @classmethod
    def must_alternate(cls, v: List[Message]) -> List[Message]:
        turns = [m for m in v if m.role != "system"]
        if not turns or turns[0].role != "user" or turns[-1].role != "assistant":
            raise ValueError("a training example must start with user and end with assistant")
        return v


class Evidence(BaseModel):
    """One learning event from EV's Cognitive Flight Recorder (no raw chat text)."""
    id: str
    course: str
    concept: str
    kind: Literal["recall", "explain", "procedure", "transfer", "mutation", "viva"]
    correct: float = Field(ge=0, le=1)
    confidence: Optional[float] = Field(default=None, ge=0, le=1)
    hints: int = Field(ge=0, le=10)
    secs: float = Field(ge=0, le=36000)
    error: Optional[str] = None
    at: int = Field(gt=1_500_000_000_000)


class EvidenceExport(BaseModel):
    format: Literal["ev-evidence/1"]
    evidence: List[Evidence]
