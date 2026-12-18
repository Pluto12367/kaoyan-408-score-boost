"""M5 Shadow：mastery EMA 对照（fixture 案例逐一 deepEqual）。"""

from __future__ import annotations

import pytest

from app.mastery import mastery_ema
from tests.m5_shadow_utils import assert_case, iso_to_ms, load_fixture

CASES = [c for c in load_fixture()["cases"]["mastery"] if c["call"] != "meta"]


@pytest.mark.parametrize("case", CASES, ids=[c["id"] for c in CASES])
def test_mastery_golden(case: dict) -> None:
    inp, expected, call = case["input"], case["expected"], case["call"]
    if call == "updateMasteryAfterAttempt":
        actual = mastery_ema.update_mastery_after_attempt(inp["state"], inp["signal"])
    elif call == "updateMasteryChain":
        # 链式案例由 test_mastery_chain 按顺序重放，fixture 期望值仅作核对锚点
        pytest.skip("chain step verified in test_mastery_chain")
    elif call == "estimateRetention":
        actual = mastery_ema.estimate_retention(
            iso_to_ms(inp["lastReviewedAt"]), inp["stabilityDays"], iso_to_ms(inp["now"])
        )
    elif call == "updateStabilityAfterReview":
        actual = mastery_ema.update_stability_after_review(
            inp["previousStabilityDays"], inp["quality"]
        )
    elif call == "deriveNodeMasteryStatus":
        actual = mastery_ema.derive_node_mastery_status(inp["mastery"], inp["attempts"])
    else:
        raise AssertionError(f"unhandled fixture call: {call}")
    assert_case(actual, expected)


def test_mastery_chain() -> None:
    """重放链式序列：每步的 Python 状态必须与 fixture 冻结的逐步期望一致。"""
    fixture = load_fixture()
    chain_steps = [c for c in fixture["cases"]["mastery"] if c["call"] == "updateMasteryChain"]
    signals = [
        {"isCorrect": True, "difficulty": 2, "role": "PRIMARY"},
        {"isCorrect": True, "difficulty": 4, "role": "PRIMARY"},
        {"isCorrect": False, "difficulty": 5, "role": "PRIMARY"},
        {"isCorrect": True, "difficulty": 3, "role": "SECONDARY"},
        {"isCorrect": False, "difficulty": 1, "role": "PRIMARY"},
    ]
    state = {
        "mastery": 0, "accuracy": 0, "recentAccuracy": 0,
        "attempts": 0, "correctCount": 0, "wrongCount": 0, "confidence": 0,
    }
    for signal, step in zip(signals, chain_steps, strict=True):
        state = mastery_ema.update_mastery_after_attempt(state, signal)
        assert_case(state, step["expected"])
