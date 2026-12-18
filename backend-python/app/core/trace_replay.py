"""Trace 回放：按 requestId 读取 JSONL 并格式化 span 树。"""

from __future__ import annotations

import json
from pathlib import Path


def load_trace(path: str, request_id: str) -> list[dict]:
    rows: list[dict] = []
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        row = json.loads(line)
        if row.get("requestId") == request_id:
            rows.append(row)
    return sorted(rows, key=lambda row: (row.get("startedAt", 0), row.get("spanId", "")))


def format_timeline(rows: list[dict]) -> str:
    by_id = {row["spanId"]: row for row in rows}
    children: dict[str | None, list[dict]] = {}
    for row in rows:
        parent = row.get("parentSpanId")
        if parent not in by_id:
            parent = None
        children.setdefault(parent, []).append(row)

    lines: list[str] = []

    def walk(row: dict, depth: int) -> None:
        indent = "  " * depth
        status = row.get("status", "ok")
        error = f" error={row.get('errorKind')}" if row.get("errorKind") else ""
        lines.append(
            f"{indent}{row.get('name')} {row.get('durationMs', 0)}ms "
            f"[{status}]{error}"
        )
        for child in children.get(row["spanId"], []):
            walk(child, depth + 1)

    for root in children.get(None, []):
        walk(root, 0)
    return "\n".join(lines)
