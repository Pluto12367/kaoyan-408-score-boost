"""M5 Shadow 算法对照实现（Shadow-only）。

镜像 `packages/shared/src/score-center/mastery.ts` 的纯函数语义。
边界（07 文档铁律）：内存纯函数、零 I/O、零 DB 写路径；仅用于与 TS 金标准比对，
不接管任何写方（RULE-09）。所有输出为 PROXY 量级（RULE-05）。
"""

from __future__ import annotations

import math
from typing import Any

PRIMARY_ALPHA = 0.18
SECONDARY_ALPHA = 0.07
RECENT_ACCURACY_ALPHA = 0.2
STABILITY_MULTIPLIERS: dict[int, float] = {
    0: 0.6,
    1: 0.8,
    2: 1.0,
    3: 1.35,
    4: 1.7,
    5: 2.1,
}


def _clamp01(value: float) -> float:
    return min(1.0, max(0.0, value))


def _target_for_attempt(is_correct: bool, difficulty: int) -> float:
    if is_correct:
        return min(1.0, 0.72 + difficulty * 0.055)
    return max(0.0, 0.38 - (difficulty - 1) * 0.045)


def update_mastery_after_attempt(state: dict[str, Any], signal: dict[str, Any]) -> dict[str, Any]:
    """镜像 mastery.ts:24-46。state/signal 为 JSON 原生 dict（camelCase 键）。"""
    attempts = state["attempts"] + 1
    correct_count = state["correctCount"] + (1 if signal["isCorrect"] else 0)
    wrong_count = state["wrongCount"] + (0 if signal["isCorrect"] else 1)
    accuracy = correct_count / attempts if attempts > 0 else 0
    alpha = PRIMARY_ALPHA if signal["role"] == "PRIMARY" else SECONDARY_ALPHA
    target = _target_for_attempt(signal["isCorrect"], signal["difficulty"])

    return {
        "mastery": _clamp01(state["mastery"] + alpha * (target - state["mastery"])),
        "accuracy": accuracy,
        "recentAccuracy": _clamp01(
            state["recentAccuracy"]
            + RECENT_ACCURACY_ALPHA * ((1 if signal["isCorrect"] else 0) - state["recentAccuracy"])
        ),
        "attempts": attempts,
        "correctCount": correct_count,
        "wrongCount": wrong_count,
        "confidence": min(1.0, 1.0 - math.exp(-(attempts + 1) / 12)),
    }


def estimate_retention(
    last_reviewed_at_ms: int | None,
    stability_days: float | None,
    now_ms: int,
) -> float:
    """镜像 mastery.ts:48-56。时间以 epoch 毫秒传入（Date.getTime 等价）。"""
    if not last_reviewed_at_ms or stability_days is None:
        return 0.5
    elapsed_days = max(0.0, (now_ms - last_reviewed_at_ms) / 86_400_000)
    return _clamp01(math.exp(-elapsed_days / max(1.0, stability_days)))


def update_stability_after_review(
    previous_stability_days: float | None,
    quality: int,
) -> float:
    """镜像 mastery.ts:58-64。"""
    base = 1.0 if previous_stability_days is None else previous_stability_days
    return max(0.5, base * STABILITY_MULTIPLIERS[quality])


def derive_node_mastery_status(mastery: float, attempts: int) -> str:
    """镜像 mastery.ts:68-73。返回 untouched|weak|review|mastered。"""
    if attempts <= 0:
        return "untouched"
    if mastery >= 0.7:
        return "mastered"
    if mastery >= 0.45:
        return "review"
    return "weak"
