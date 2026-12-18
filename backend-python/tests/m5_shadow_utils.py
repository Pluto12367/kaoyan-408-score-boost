"""M5 Shadow 对照测试：Python 影子实现 vs TS 金标准 fixture（deepEqual）。

fixture 由 `backend-python/scripts/extract_m5_golden.mjs` 从 packages/shared/dist
的真实输出生成（127 案例）。期望值一经冻结即视为契约：失败时修实现或归因，
禁止回改期望值凑绿（RULE-02）。
"""

from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path

FIXTURE_PATH = Path(__file__).parent / "fixtures" / "m5_golden.json"

# 浮点平台差异（V8 libm vs CPython libm）允许的相对容差；仅用于原始浮点字段，
# 整数 / 显式舍入字段必须精确相等。见 docs/migration/09 §1.4。
FLOAT_REL_TOL = 1e-12


def load_fixture() -> dict:
    with open(FIXTURE_PATH, encoding="utf-8") as f:
        return json.load(f)


def iso_to_ms(value: str | None) -> int | None:
    if value is None:
        return None
    return int(datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp() * 1000)


def deep_equal(actual, expected, path: str = "$") -> list[str]:
    """递归 deepEqual。浮点先用位级精确，失败再按 rel tol 判定并记录 ULP 路径。"""
    diffs: list[str] = []
    if isinstance(expected, dict) and isinstance(actual, dict):
        for key in sorted(set(expected) | set(actual)):
            if key not in expected:
                diffs.append(f"{path}.{key}: unexpected key (actual={actual[key]!r})")
            elif key not in actual:
                diffs.append(f"{path}.{key}: missing key (expected={expected[key]!r})")
            else:
                diffs.extend(deep_equal(actual[key], expected[key], f"{path}.{key}"))
        return diffs
    if isinstance(expected, list) and isinstance(actual, list):
        if len(actual) != len(expected):
            diffs.append(f"{path}: length {len(actual)} != {len(expected)}")
            return diffs
        for i, (a, e) in enumerate(zip(actual, expected, strict=True)):
            diffs.extend(deep_equal(a, e, f"{path}[{i}]"))
        return diffs
    if isinstance(expected, bool) or isinstance(actual, bool):
        if actual != expected:
            diffs.append(f"{path}: {actual!r} != {expected!r}")
        return diffs
    if isinstance(expected, (int, float)) and isinstance(actual, (int, float)):
        if float(actual) == float(expected):
            return diffs
        # 位级不一致 → 平台 ULP 判定（记录，不静默）
        denom = max(abs(float(expected)), 1e-300)
        if abs(float(actual) - float(expected)) / denom <= FLOAT_REL_TOL:
            diffs.append(
                f"{path}: ULP-TOLERATED actual={actual!r} expected={expected!r}"
            )
        else:
            diffs.append(f"{path}: {actual!r} != {expected!r}")
        return diffs
    if actual != expected:
        diffs.append(f"{path}: {actual!r} != {expected!r}")
    return diffs


def assert_case(actual, expected) -> None:
    diffs = deep_equal(actual, expected)
    hard = [d for d in diffs if "ULP-TOLERATED" not in d]
    if hard:
        raise AssertionError("deepEqual FAILED:\n  " + "\n  ".join(diffs))
    if diffs:  # 全部为 ULP 容忍项 → 仍要在输出里可见，不得静默
        print("ULP-TOLERATED diffs (rel tol 1e-12):")
        for d in diffs:
            print(f"  {d}")
