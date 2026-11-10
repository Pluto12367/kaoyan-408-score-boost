"""M5 Shadow 算法对照实现（Shadow-only）。

镜像 `packages/shared/src/score-center/plan.ts` 的纯函数语义
（classifyAction / estimateMinutes / cooldownScore / composeDailyPlan）。
边界同 mastery 模块：内存纯函数、零 I/O、不接管写方（RULE-09）。
"""

from __future__ import annotations

import math
from typing import Any

FOUNDATION_LEARN_RATIO = 0.4
COOLDOWN_SCORE_FACTOR = 0.55
COOLDOWN_HOURS = 36.0
PREREQUISITE_GAP_THRESHOLD = 0.45
MOCK_MASTERY_THRESHOLD = 0.75
MOCK_DAYS_TO_EXAM = 45


def js_round(value: float) -> int:
    """JS Math.round 语义 = floor(x + 0.5)（非 Python 银行家舍入）。"""
    return math.floor(value + 0.5)


def classify_action(candidate: dict[str, Any], days_to_exam: int) -> str:
    """镜像 plan.ts:36-43 六分支。"""
    if candidate["recentWrongCount"] >= 2:
        return "WRONG_QUESTION"
    if candidate["forgetting"] >= 0.55:
        return "REVIEW"
    if candidate["mastery"] < 0.45:
        return "LEARN"
    if candidate["recentAccuracy"] < 0.7:
        return "PRACTICE"
    if days_to_exam <= MOCK_DAYS_TO_EXAM and candidate["mastery"] >= MOCK_MASTERY_THRESHOLD:
        return "MOCK"
    return "PRACTICE"


def estimate_minutes(action: str, difficulty: int) -> int:
    """镜像 plan.ts:45-51。"""
    if action == "REVIEW":
        return 20 if difficulty >= 4 else 15
    if action == "WRONG_QUESTION":
        return 30 if difficulty >= 4 else 20
    if action == "LEARN":
        return 35 if difficulty >= 4 else 20
    if action == "MOCK":
        return 30
    return 30 if difficulty >= 4 else 20


def cooldown_score(candidate: dict[str, Any], now_ms: int) -> float:
    """镜像 plan.ts:53-66。candidate.lastReviewedAt 为 epoch 毫秒或 None。"""
    last_ms = candidate.get("lastReviewedAt")
    if (
        candidate["recentWrongCount"] == 0
        and candidate.get("retention") is not None
        and candidate["retention"] >= 0.85
        and last_ms
    ):
        hours_since_review = (now_ms - last_ms) / 3_600_000
        if 0 <= hours_since_review <= COOLDOWN_HOURS:
            return candidate["score"] * COOLDOWN_SCORE_FACTOR
    return candidate["score"]


def _to_draft(
    candidate: dict[str, Any],
    days_to_exam: int,
    now_ms: int,
    replaced_by_prerequisite_of: str | None = None,
) -> dict[str, Any]:
    action = classify_action(candidate, days_to_exam)
    reason_codes = list(candidate["reasonCodes"])
    if replaced_by_prerequisite_of and "PREREQUISITE_GAP" not in reason_codes:
        reason_codes.append("PREREQUISITE_GAP")
    draft: dict[str, Any] = {
        "knowledgePointId": candidate["knowledgePointId"],
        "score": js_round(cooldown_score(candidate, now_ms)),
        "action": action,
        "estimatedMinutes": estimate_minutes(action, candidate["difficulty"]),
        "reasonCodes": reason_codes,
    }
    if replaced_by_prerequisite_of:
        draft["replacedByPrerequisiteOf"] = replaced_by_prerequisite_of
    return draft


def compose_daily_plan(
    candidates: list[dict[str, Any]],
    available_minutes: int,
    days_to_exam: int,
    prerequisite_mastery: dict[str, float] | None = None,
    now_ms: int | None = None,
) -> list[dict[str, Any]]:
    """镜像 plan.ts:89-143（含 applySubjectQuota / applyFoundationLearnCap）。

    候选集元素为 JSON 原生 dict（camelCase）；lastReviewedAt 为 epoch 毫秒或 None。
    排序依赖稳定排序（V8 sort 与 Python sorted 均稳定）。
    """
    if now_ms is None:
        raise ValueError("now_ms is required (deterministic injection, mirrors input.now)")
    prereq_mastery = prerequisite_mastery if prerequisite_mastery is not None else {}
    candidate_by_id = {c["knowledgePointId"]: c for c in candidates}

    def resolve(candidate: dict[str, Any]) -> dict[str, Any]:
        unmet: tuple[str, float] | None = None
        for prerequisite_id in candidate["prerequisites"]:
            mastery = prereq_mastery.get(prerequisite_id)
            if mastery is not None and mastery < PREREQUISITE_GAP_THRESHOLD and (
                unmet is None or mastery < unmet[1]
            ):
                unmet = (prerequisite_id, mastery)
        if unmet is not None and unmet[0] in candidate_by_id:
            return _to_draft(
                candidate_by_id[unmet[0]], days_to_exam, now_ms, candidate["knowledgePointId"]
            )
        return _to_draft(candidate, days_to_exam, now_ms)

    used: set[str] = set()
    raw_drafts: list[dict[str, Any]] = []
    ordered_candidates = sorted(candidates, key=lambda c: -c["score"])
    for candidate in ordered_candidates:
        draft = resolve(candidate)
        if draft["knowledgePointId"] in used:
            continue
        used.add(draft["knowledgePointId"])
        raw_drafts.append(draft)

    sorted_drafts = sorted(raw_drafts, key=lambda d: -d["score"])
    selected: list[dict[str, Any]] = []
    total_minutes = 0
    for draft in sorted_drafts:
        if total_minutes + draft["estimatedMinutes"] > available_minutes:
            continue
        selected.append(draft)
        total_minutes += draft["estimatedMinutes"]

    _apply_subject_quota(selected, sorted_drafts, candidate_by_id, available_minutes)
    _apply_foundation_learn_cap(selected, sorted_drafts, available_minutes, days_to_exam)

    return sorted(selected, key=lambda d: -d["score"])


def _subject_of(candidate_by_id: dict[str, dict[str, Any]], draft_id: str) -> str | None:
    candidate = candidate_by_id.get(draft_id)
    return candidate["subject"] if candidate else None


def _apply_subject_quota(
    selected: list[dict[str, Any]],
    sorted_drafts: list[dict[str, Any]],
    candidate_by_id: dict[str, dict[str, Any]],
    available_minutes: int,
) -> None:
    """镜像 plan.ts:145-186。selected 为就地修改（JS splice 语义）。"""
    if available_minutes < 60:
        return
    selected_subjects: list[str] = []
    for draft in selected:
        subject = _subject_of(candidate_by_id, draft["knowledgePointId"])
        if subject is not None and subject not in selected_subjects:
            selected_subjects.append(subject)
    if len(selected_subjects) >= 2:
        return

    current_minutes = sum(d["estimatedMinutes"] for d in selected)
    majority_subject = selected_subjects[0] if selected_subjects else None
    other_subject = next(
        (
            draft
            for draft in sorted_drafts
            if not any(draft is d for d in selected)
            and _subject_of(candidate_by_id, draft["knowledgePointId"]) != majority_subject
            and current_minutes + draft["estimatedMinutes"] <= available_minutes
        ),
        None,
    )
    if other_subject is not None:
        selected.append(other_subject)
        return

    # Budget is full: swap the lowest-score selected item for the best second-subject item.
    lowest_selected = next(
        iter(
            sorted(
                (
                    d
                    for d in selected
                    if _subject_of(candidate_by_id, d["knowledgePointId"]) == majority_subject
                ),
                key=lambda d: d["score"],
            )
        ),
        None,
    )
    if lowest_selected is None:
        return
    replacement = next(
        (
            draft
            for draft in sorted_drafts
            if not any(draft is d for d in selected)
            and _subject_of(candidate_by_id, draft["knowledgePointId"]) != majority_subject
            and current_minutes - lowest_selected["estimatedMinutes"] + draft["estimatedMinutes"]
            <= available_minutes
        ),
        None,
    )
    if replacement is not None:
        index = next(i for i, d in enumerate(selected) if d is lowest_selected)
        selected[index] = replacement


def _apply_foundation_learn_cap(
    selected: list[dict[str, Any]],
    sorted_drafts: list[dict[str, Any]],
    available_minutes: int,
    days_to_exam: int,
) -> None:
    """镜像 plan.ts:188-219。selected 为就地修改（JS splice 语义）。"""
    if days_to_exam <= 150:
        return
    cap = math.ceil(len(selected) * FOUNDATION_LEARN_RATIO)
    learn_items = [d for d in selected if d["action"] == "LEARN"]
    if len(learn_items) <= cap:
        return

    excess = sorted(learn_items, key=lambda d: d["score"])[: len(learn_items) - cap]
    replacement_pool = [
        d
        for d in sorted_drafts
        if not any(d is s for s in selected) and d["action"] in ("REVIEW", "PRACTICE")
    ]

    for remove in excess:
        current_minutes = sum(d["estimatedMinutes"] for d in selected)
        replacement = next(
            (
                draft
                for draft in replacement_pool
                if (
                    current_minutes - remove["estimatedMinutes"] + draft["estimatedMinutes"]
                    <= available_minutes
                )
            ),
            None,
        )
        if replacement is None:
            break
        index = next(i for i, d in enumerate(selected) if d is remove)
        selected[index] = replacement
        replacement_pool.remove(replacement)
