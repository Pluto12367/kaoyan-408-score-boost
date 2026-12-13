"""按 requestId 回放 AI 服务 Trace。"""

from __future__ import annotations

import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.core.trace_replay import format_timeline, load_trace  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description="Replay AI service trace by request id")
    parser.add_argument("--request-id", required=True)
    parser.add_argument("--path", default=os.environ.get("TRACE_LOG_PATH"))
    args = parser.parse_args()
    if not args.path:
        parser.error("--path or TRACE_LOG_PATH is required")
    rows = load_trace(args.path, args.request_id)
    if not rows:
        print(f"no trace found for requestId={args.request_id}")
        raise SystemExit(1)
    print(format_timeline(rows))


if __name__ == "__main__":
    main()
