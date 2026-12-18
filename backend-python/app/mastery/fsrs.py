"""M5 Shadow 算法对照实现（Shadow-only）。

镜像 `packages/shared/src/score-center/fsrs-scheduler.ts`（FSRS-4.5, DSR 模型）。
权重为 published fsrs4anki 默认 17 权重（UNTRAINED）；预测值全部是 PROXY（RULE-05）。
开源参考：open-spaced-repetition py-fsrs（官方 Python 实现）——仅借鉴
memory-state 结构与 clamp 收口，公式逐行镜像本仓 TS（含 Math.round 语义镜像）。
"""

from __future__ import annotations

import math

FSRS_DECAY = -0.5
FSRS_FACTOR = 19 / 81
DEFAULT_TARGET_RETENTION = 0.9
MIN_STABILITY = 0.1
MAX_STABILITY = 10000.0
MIN_DIFFICULTY = 1
MAX_DIFFICULTY = 10

DEFAULT_FSRS_WEIGHTS: tuple[float, ...] = (
    0.4872, 1.4003, 3.7145, 13.8206, 5.1618, 1.2298, 0.8975, 0.031, 1.6474,
    0.1367, 1.0461, 2.1072, 0.0793, 0.3246, 1.587, 0.2272, 2.8755,
)


def _clamp(value: float, minimum: float, maximum: float) -> float:
    return min(max(value, minimum), maximum)


def _js_round(value: float) -> int:
    """JS Math.round 语义 = floor(x + 0.5)。"""
    return math.floor(value + 0.5)


def recall_probability(elapsed_days: float, stability: float) -> float:
    safe_stability = max(stability, MIN_STABILITY)
    return _clamp((1 + FSRS_FACTOR * (elapsed_days / safe_stability)) ** FSRS_DECAY, 0.0, 1.0)


def next_interval(stability: float, target_retention: float = DEFAULT_TARGET_RETENTION) -> int:
    safe_stability = max(stability, MIN_STABILITY)
    raw = (safe_stability / FSRS_FACTOR) * (target_retention ** (1 / FSRS_DECAY) - 1)
    return max(1, math.ceil(raw))


def next_difficulty(
    difficulty: float,
    grade: int,
    weights: tuple[float, ...] = DEFAULT_FSRS_WEIGHTS,
) -> float:
    value = difficulty - weights[6] * (grade - 3)
    return float(_clamp(_js_round(value * 1000) / 1000, MIN_DIFFICULTY, MAX_DIFFICULTY))


def initial_stability(
    grade: int,
    weights: tuple[float, ...] = DEFAULT_FSRS_WEIGHTS,
) -> float:
    return _clamp(weights[grade - 1], MIN_STABILITY, MAX_STABILITY)


def initial_difficulty(
    grade: int,
    weights: tuple[float, ...] = DEFAULT_FSRS_WEIGHTS,
) -> float:
    value = _js_round((weights[4] - (grade - 3) * weights[5]) * 1000) / 1000
    return _clamp(value, MIN_DIFFICULTY, MAX_DIFFICULTY)


def next_stability_after_recall(
    state: dict[str, float],
    elapsed_days: float,
    grade: int,
    weights: tuple[float, ...] = DEFAULT_FSRS_WEIGHTS,
) -> float:
    retrievability = recall_probability(elapsed_days, state["stability"])
    hard_penalty = weights[15] if grade == 2 else 1.0
    easy_bonus = weights[16] if grade == 4 else 1.0
    growth = (
        1
        + math.exp(weights[7])
        * (11 - state["difficulty"])
        * state["stability"] ** -weights[8]
        * (math.exp(weights[9] * (1 - retrievability)) - 1)
        * hard_penalty
        * easy_bonus
    )
    return _clamp(state["stability"] * growth, MIN_STABILITY, MAX_STABILITY)


def next_stability_after_lapse(
    state: dict[str, float],
    retrievability: float,
    weights: tuple[float, ...] = DEFAULT_FSRS_WEIGHTS,
) -> float:
    value = (
        weights[11]
        * state["difficulty"] ** -weights[12]
        * ((state["stability"] + 1) ** weights[13] - 1)
        * math.exp(weights[14] * (1 - retrievability))
    )
    return float(_clamp(_js_round(value * 1000) / 1000, MIN_STABILITY, MAX_STABILITY))


def next_stability(
    stability: float,
    difficulty: float,
    elapsed_days: float,
    correct: bool,
    weights: tuple[float, ...] = DEFAULT_FSRS_WEIGHTS,
) -> dict[str, float]:
    retrievability = recall_probability(elapsed_days, stability)
    if correct:
        new_stability = next_stability_after_recall(
            {"stability": stability, "difficulty": difficulty}, elapsed_days, 3, weights
        )
        return {"stability": new_stability, "difficulty": next_difficulty(difficulty, 3, weights)}
    return {
        "stability": next_stability_after_lapse(
            {"stability": stability, "difficulty": difficulty}, retrievability, weights
        ),
        "difficulty": next_difficulty(difficulty, 1, weights),
    }


def review_priority(
    stability: float,
    elapsed_days: float,
    target_retention: float = DEFAULT_TARGET_RETENTION,
) -> dict[str, float | int]:
    retrievability = recall_probability(elapsed_days, stability)
    urgency = _js_round((1 - retrievability) * 100) / 100
    return {
        "retrievability": _js_round(retrievability * 1000) / 1000,
        "urgency": urgency,
        "suggestedIntervalDays": next_interval(stability, target_retention),
    }
