"""M5 Shadow：FSRS-4.5 全套函数对照（默认 17 权重 + clamp 边界）。"""

from __future__ import annotations

import pytest

from app.mastery import fsrs
from tests.m5_shadow_utils import assert_case, load_fixture

CASES = [c for c in load_fixture()["cases"]["fsrs"] if c["call"] != "meta"]


@pytest.mark.parametrize("case", CASES, ids=[c["id"] for c in CASES])
def test_fsrs_golden(case: dict) -> None:
    inp, expected, call = case["input"], case["expected"], case["call"]
    if call == "meta":
        assert_case(
            {
                "weights": list(fsrs.DEFAULT_FSRS_WEIGHTS),
                "decay": fsrs.FSRS_DECAY,
                "factor": fsrs.FSRS_FACTOR,
            },
            expected,
        )
        return
    if call == "recallProbability":
        actual = fsrs.recall_probability(inp["elapsedDays"], inp["stability"])
    elif call == "nextInterval":
        actual = fsrs.next_interval(inp["stability"], inp["targetRetention"])
    elif call == "nextDifficulty":
        actual = fsrs.next_difficulty(inp["difficulty"], inp["grade"])
    elif call == "initialStability":
        actual = fsrs.initial_stability(inp["grade"])
    elif call == "initialDifficulty":
        actual = fsrs.initial_difficulty(inp["grade"])
    elif call == "nextStabilityAfterRecall":
        actual = fsrs.next_stability_after_recall(inp["state"], inp["elapsedDays"], inp["grade"])
    elif call == "nextStabilityAfterLapse":
        actual = fsrs.next_stability_after_lapse(inp["state"], inp["retrievability"])
    elif call == "nextStability":
        actual = fsrs.next_stability(
            inp["stability"], inp["difficulty"], inp["elapsedDays"], inp["correct"]
        )
    elif call == "reviewPriority":
        actual = fsrs.review_priority(inp["stability"], inp["elapsedDays"])
    else:
        raise AssertionError(f"unhandled fixture call: {call}")
    assert_case(actual, expected)


def test_fsrs_hard_question_scenario() -> None:
    """在途测试 test/fsrs-hard-question-interval.test.js 的场景语义（只读引用其输入）：

    D=8 难题 S=2 在到期复习（elapsed=1）答对后，next interval 必须落在 [3,5] 天。
    """
    after = fsrs.next_stability(stability=2, difficulty=8, elapsed_days=1, correct=True)
    assert after["stability"] > 2
    assert 1 <= after["difficulty"] <= 10
    interval = fsrs.next_interval(after["stability"])
    assert 3 <= interval <= 5
    # 难度阻尼：D=8 增长必须小于 D=1
    easy = fsrs.next_stability(stability=2, difficulty=1, elapsed_days=1, correct=True)
    assert after["stability"] < easy["stability"]
    # 首次答对（grade 3 → w2=3.7145）interval 同样落在 [3,5]
    assert 3 <= fsrs.next_interval(fsrs.initial_stability(3)) <= 5
