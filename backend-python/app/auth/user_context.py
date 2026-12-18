"""终端用户上下文：校验 NestJS 签发的短期用户断言。"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import time
from dataclasses import dataclass

from fastapi import Request

from app.core.errors import ApiError
from app.core.request_context import current_request_id


@dataclass(frozen=True)
class UserContext:
    user_id: str
    request_id: str
    exp: int


def _b64url_decode(value: str) -> bytes:
    padding = "=" * (-len(value) % 4)
    return base64.urlsafe_b64decode(value + padding)


def _invalid(message: str, code: str = "invalid_user_context") -> ApiError:
    return ApiError(message, status_code=401, code=code)


def verify_user_assertion(
    assertion: str | None,
    *,
    service_token: str,
    expected_request_id: str,
    now: int | None = None,
) -> UserContext:
    if not assertion:
        raise _invalid("X-User-Assertion is required")
    parts = assertion.split(".")
    if len(parts) != 2 or not parts[0] or not parts[1]:
        raise _invalid("X-User-Assertion is malformed")
    payload_raw = parts[0].encode("ascii")
    expected = hmac.new(service_token.encode("utf-8"), payload_raw, hashlib.sha256).digest()
    try:
        received = _b64url_decode(parts[1])
    except (ValueError, UnicodeError) as exc:
        raise _invalid("X-User-Assertion is malformed") from exc
    if not secrets.compare_digest(expected, received):
        raise _invalid("X-User-Assertion signature is invalid")
    try:
        payload = json.loads(_b64url_decode(parts[0]))
    except (ValueError, UnicodeError, json.JSONDecodeError) as exc:
        raise _invalid("X-User-Assertion payload is invalid") from exc
    if not isinstance(payload, dict):
        raise _invalid("X-User-Assertion payload is invalid")
    user_id = payload.get("sub")
    request_id = payload.get("requestId")
    exp = payload.get("exp")
    if not isinstance(user_id, str) or not user_id.strip():
        raise _invalid("X-User-Assertion subject is invalid")
    if request_id != expected_request_id:
        raise _invalid("X-User-Assertion requestId mismatch", "request_id_mismatch")
    if not isinstance(exp, int):
        raise _invalid("X-User-Assertion expiry is invalid")
    if exp <= (now if now is not None else int(time.time())):
        raise _invalid("X-User-Assertion has expired", "expired_user_context")
    return UserContext(user_id=user_id, request_id=request_id, exp=exp)


async def require_user_context(request: Request) -> UserContext:
    settings = request.app.state.settings
    if not settings.service_token:
        raise ApiError(
            "dependency not configured: SERVICE_TOKEN",
            status_code=503,
            code="not_configured",
        )
    return verify_user_assertion(
        request.headers.get("x-user-assertion"),
        service_token=settings.service_token,
        expected_request_id=current_request_id(),
    )
