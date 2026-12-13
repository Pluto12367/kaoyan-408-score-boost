"""模型上游错误分类（错误消息绝不携带 api_key）。"""

from __future__ import annotations


class ModelError(Exception):
    kind = "model_error"
    retryable = False


class ModelTimeoutError(ModelError):
    kind = "timeout"
    retryable = True


class ModelNetworkError(ModelError):
    kind = "network"
    retryable = True


class ModelRateLimitError(ModelError):
    kind = "rate_limited"
    retryable = True

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.retry_after_seconds: float | None = None


class ModelHTTPError(ModelError):
    kind = "http"

    def __init__(self, status_code: int, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.retryable = status_code >= 500
        self.retry_after_seconds: float | None = None


class ModelAuthError(ModelError):
    """401/403（含余额耗尽类）：重试无意义。"""

    kind = "auth"


class ModelInvalidResponseError(ModelError):
    kind = "invalid_response"


class ModelQuotaExhaustedError(ModelError):
    kind = "quota_exhausted"
    retryable = False
