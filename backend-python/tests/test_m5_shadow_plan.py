"""M5 Shadow：plan（classifyAction / estimateMinutes / cooldownScore / composeDailyPlan）对照。"""

from __future__ import annotations

import pytest

from app.mastery import plan as plan_mod
from tests.m5_shadow_utils import assert_case, iso_to_ms, load_fixture

CASES = [c for c in load_fixture()["cases"]["plan"] if c["call"] != "meta"]


def _candidate_ms(candidate: dict) -> dict:
    return {**candidate, "lastReviewedAt": iso_to_ms(candidate.get("lastReviewedAt"))}


@pytest.mark.parametrize("case", CASES, ids=[c["id"] for c in CASES])
def test_plan_golden(case: dict) -> None:
    inp, expected, call = case["input"], case["expected"], case["call"]
    if call == "classifyAction":
        actual = plan_mod.classify_action(_candidate_ms(inp["candidate"]), inp["daysToExam"])
    elif call == "estimateMinutes":
        actual = plan_mod.estimate_minutes(inp["action"], inp["difficulty"])
    elif call == "cooldownScore":
        actual = plan_mod.cooldown_score(_candidate_ms(inp["candidate"]), iso_to_ms(inp["now"]))
    elif call == "composeDailyPlan":
        actual = plan_mod.compose_daily_plan(
            [_candidate_ms(c) for c in inp["candidates"]],
            inp["availableMinutes"],
            inp["daysToExam"],
            inp.get("prerequisiteMastery"),
            iso_to_ms(inp["now"]),
        )
    else:
        raise AssertionError(f"unhandled fixture call: {call}")
    assert_case(actual, expected)
