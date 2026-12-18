"""应用异常体系。

约定：
- ApiError(message, status_code, code, details)：业务可预期错误。
- code 语义：HTTP 层错误 = HTTP 状态码（如 404/500）；业务错误后续按
  docs/migration/06_API_CONTRACTS.md 扩展，不与 HTTP 码混用。
"""

from __future__ import annotations

from typing import Any


class ApiError(Exception):
    def __init__(
        self,
        message: str,
        *,
        status_code: int = 500,
        code: int | str = "internal_error",
        details: Any = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code
        self.code = code
        self.details = details


class NotConfiguredError(ApiError):
    """依赖未配置（显式失败，绝不静默降级为演示数据 —— AGENTS §4）。"""

    def __init__(self, dependency: str) -> None:
        super().__init__(
            f"dependency not configured: {dependency}",
            status_code=503,
            code="not_configured",
            details={"dependency": dependency},
        )
