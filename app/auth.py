from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse

import asyncpg
from fastapi import HTTPException, Request, Response, WebSocket, status

from app.config import Settings
from app.security import constant_time_equals, generate_token, hash_token


@dataclass(frozen=True)
class AdminSession:
    token_hash: str
    csrf_token: str
    created_at: datetime
    expires_at: datetime


def get_client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "")
    if forwarded:
        return forwarded.split(",")[0].strip()[:64]
    if request.client and request.client.host:
        return request.client.host[:64]
    return "unknown"


async def is_ip_blocked(pool: asyncpg.Pool, ip: str) -> int:
    """Trả về số giây còn lại bị khoá; 0 nếu không bị khoá."""
    async with pool.acquire() as conn:
        row = await conn.fetchrow(
            "SELECT blocked_until FROM public.login_attempts WHERE ip_address = $1",
            ip,
        )
    if not row or row["blocked_until"] is None:
        return 0
    now = datetime.now(timezone.utc)
    if row["blocked_until"] > now:
        return int((row["blocked_until"] - now).total_seconds()) + 1
    return 0


async def record_login_failure(
    pool: asyncpg.Pool, ip: str, settings: Settings
) -> int:
    """Ghi nhận 1 lần đăng nhập sai. Trả về số giây bị khoá nếu vượt ngưỡng."""
    now = datetime.now(timezone.utc)
    window_start = now - timedelta(seconds=settings.login_window_seconds)
    async with pool.acquire() as conn:
        row = await conn.fetchrow(
            """
            SELECT fail_count, first_fail_at
            FROM public.login_attempts
            WHERE ip_address = $1
            """,
            ip,
        )
        if not row or row["first_fail_at"] < window_start:
            await conn.execute(
                """
                INSERT INTO public.login_attempts (ip_address, fail_count, first_fail_at, blocked_until)
                VALUES ($1, 1, $2, NULL)
                ON CONFLICT (ip_address)
                DO UPDATE SET fail_count = 1, first_fail_at = $2, blocked_until = NULL
                """,
                ip,
                now,
            )
            return 0

        new_count = row["fail_count"] + 1
        blocked_until = None
        if new_count >= settings.login_max_attempts:
            blocked_until = now + timedelta(seconds=settings.login_block_seconds)

        await conn.execute(
            """
            UPDATE public.login_attempts
            SET fail_count = $2, blocked_until = $3
            WHERE ip_address = $1
            """,
            ip,
            new_count,
            blocked_until,
        )
        if blocked_until is not None:
            return settings.login_block_seconds
        return 0


async def clear_login_failures(pool: asyncpg.Pool, ip: str) -> None:
    async with pool.acquire() as conn:
        await conn.execute(
            "DELETE FROM public.login_attempts WHERE ip_address = $1",
            ip,
        )


async def create_session(
    pool: asyncpg.Pool,
    settings: Settings,
    ip: str,
    user_agent: str,
) -> tuple[str, str, datetime]:
    """Tạo phiên mới. Trả về (raw_token, csrf_token, expires_at)."""
    raw_token = generate_token(32)
    csrf_token = generate_token(24)
    token_hash = hash_token(raw_token)
    now = datetime.now(timezone.utc)
    expires_at = now + timedelta(seconds=settings.session_ttl_seconds)

    async with pool.acquire() as conn:
        await conn.execute(
            """
            INSERT INTO public.admin_sessions
                (token_hash, csrf_token, ip_address, user_agent, created_at, last_seen_at, expires_at)
            VALUES ($1, $2, $3, $4, $5, $5, $6)
            """,
            token_hash,
            csrf_token,
            ip,
            user_agent[:256],
            now,
            expires_at,
        )
    return raw_token, csrf_token, expires_at


async def get_session_by_token(
    pool: asyncpg.Pool, raw_token: str | None
) -> AdminSession | None:
    if not raw_token:
        return None
    token_hash = hash_token(raw_token)
    now = datetime.now(timezone.utc)
    async with pool.acquire() as conn:
        row = await conn.fetchrow(
            """
            SELECT token_hash, csrf_token, created_at, expires_at
            FROM public.admin_sessions
            WHERE token_hash = $1 AND expires_at > $2
            """,
            token_hash,
            now,
        )
        if not row:
            return None
        await conn.execute(
            "UPDATE public.admin_sessions SET last_seen_at = $2 WHERE token_hash = $1",
            token_hash,
            now,
        )
    return AdminSession(
        token_hash=row["token_hash"],
        csrf_token=row["csrf_token"],
        created_at=row["created_at"],
        expires_at=row["expires_at"],
    )


async def delete_session_by_token(pool: asyncpg.Pool, raw_token: str | None) -> None:
    if not raw_token:
        return
    token_hash = hash_token(raw_token)
    async with pool.acquire() as conn:
        await conn.execute(
            "DELETE FROM public.admin_sessions WHERE token_hash = $1",
            token_hash,
        )


async def cleanup_expired_sessions(pool: asyncpg.Pool) -> None:
    async with pool.acquire() as conn:
        await conn.execute(
            "DELETE FROM public.admin_sessions WHERE expires_at <= NOW()"
        )


def set_session_cookie(
    response: Response, settings: Settings, raw_token: str
) -> None:
    response.set_cookie(
        key=settings.session_cookie_name,
        value=raw_token,
        max_age=settings.session_ttl_seconds,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
        path="/",
    )


def clear_session_cookie(response: Response, settings: Settings) -> None:
    response.delete_cookie(
        key=settings.session_cookie_name,
        path="/",
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
    )


def set_login_csrf_cookie(response: Response, settings: Settings) -> str:
    csrf_token = generate_token(24)
    response.set_cookie(
        key=settings.csrf_cookie_name,
        value=csrf_token,
        max_age=3600,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
        path="/login",
    )
    return csrf_token


def verify_csrf(session: AdminSession, supplied_token: str | None) -> None:
    if not supplied_token or not constant_time_equals(session.csrf_token, supplied_token):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Mã CSRF không hợp lệ. Vui lòng tải lại trang.",
        )


def is_ws_origin_allowed(websocket: WebSocket, settings: Settings) -> bool:
    origin = websocket.headers.get("origin", "").strip().rstrip("/")
    if not origin:
        return False
    if settings.allowed_origins:
        return origin in settings.allowed_origins
    parsed_origin = urlparse(origin)
    host = websocket.headers.get("host", "").strip().lower()
    if not parsed_origin.netloc or not host:
        return False
    return parsed_origin.netloc.lower() == host
