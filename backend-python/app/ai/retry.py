"""模型重试策略：Retry-After 解析、指数退避、总预算约束。"""

from __future__ import annotations

import random
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime

from app.ai.errors import ModelTimeoutError


@dataclass(frozen=True)
class RetryPolicy:
    max_retries: int
    base_backoff_seconds: float = 0.5
    max_backoff_seconds: float = 30.0
    total_deadline_monotonic: float | None = None
    respect_retry_after: bool = True


def parse_retry_after(
    value: str | None,
    *,
    now: datetime | None = None,
) -> float | None:
    if value is None:
        return None
    text = value.strip()
    if not text:
        return None
    if text.isdigit():
        return float(int(text))
    try:
        parsed = parsedate_to_datetime(text)
    except (TypeError, ValueError, OverflowError):
        return None
    if parsed is None:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    current = now or datetime.now(UTC)
    return max(0.0, (parsed - current).total_seconds())


def compute_delay(
    attempt: int,
    retry_after: float | None,
    policy: RetryPolicy,
    *,
    remaining_seconds: float | None,
) -> float:
    if retry_after is not None and policy.respect_retry_after:
        delay = min(max(0.0, retry_after), policy.max_backoff_seconds)
    else:
        cap = min(
            policy.max_backoff_seconds,
            policy.base_backoff_seconds * (2 ** max(0, attempt - 1)),
        )
        delay = random.uniform(0, cap) if cap > 0 else 0.0
    if remaining_seconds is not None and delay >= remaining_seconds:
        raise ModelTimeoutError("retry delay exceeds remaining request budget")
    return delay


def remaining_budget_seconds(policy: RetryPolicy) -> float | None:
    if policy.total_deadline_monotonic is None:
        return None
    return max(0.0, policy.total_deadline_monotonic - time.monotonic())
