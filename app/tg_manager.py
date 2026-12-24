from __future__ import annotations

import asyncio
import logging
import re
import time
from dataclasses import dataclass
from typing import Any

import asyncpg
from cryptography.fernet import Fernet
from telethon import TelegramClient
from telethon.errors import (
    FloodWaitError,
    PasswordHashInvalidError,
    PhoneCodeExpiredError,
    PhoneCodeInvalidError,
    PhoneNumberInvalidError,
    SessionPasswordNeededError,
)
from telethon.sessions import StringSession

from app.security import decrypt_session, encrypt_session, generate_token

logger = logging.getLogger(__name__)


def mask_phone(phone: str) -> str:
    """Che bớt số điện thoại khi lưu/hiển thị (không lưu số đầy đủ dạng rõ)."""
    digits = re.sub(r"\D", "", phone)
    if len(digits) <= 4:
        return "***"
    return f"+{digits[:2]}***{digits[-3:]}"


def normalize_phone(phone: str) -> str:
    cleaned = re.sub(r"[^\d+]", "", phone.strip())
    if not cleaned:
        raise ValueError("Số điện thoại không được để trống.")
    if not cleaned.startswith("+"):
        cleaned = "+" + cleaned
    if len(re.sub(r"\D", "", cleaned)) < 7:
        raise ValueError("Số điện thoại không hợp lệ.")
    return cleaned


@dataclass
class PendingLogin:
    login_id: str
    client: TelegramClient
    phone: str
    phone_code_hash: str
    created_at: float
    needs_2fa: bool = False


class TelegramManager:
    """Quản lý các phiên Telethon StringSession mã hoá Fernet trong Supabase."""

    def __init__(self, api_id: int, api_hash: str, fernet: Fernet) -> None:
        self._api_id = api_id
        self._api_hash = api_hash
        self._fernet = fernet
        self._clients: dict[int, TelegramClient] = {}
        self._pending: dict[str, PendingLogin] = {}
        self._lock = asyncio.Lock()
        self._pending_ttl = 600  # 10 phút

    def _new_client(self, session_str: str = "") -> TelegramClient:
        return TelegramClient(
            StringSession(session_str),
            self._api_id,
            self._api_hash,
            device_model="TG Manager Web",
            system_version="Linux",
            app_version="1.0",
        )

    async def _cleanup_stale_pending(self) -> None:
        now = time.monotonic()
        stale_ids = [
            lid for lid, item in self._pending.items()
            if now - item.created_at > self._pending_ttl
        ]
        for lid in stale_ids:
            item = self._pending.pop(lid, None)
            if item is not None:
                try:
                    await item.client.disconnect()
                except Exception:
                    pass

    async def connect_all_saved(self, pool: asyncpg.Pool) -> None:
        """Tự kết nối lại các tài khoản Telegram đã lưu khi ứng dụng khởi động."""
        async with pool.acquire() as conn:
            rows = await conn.fetch(
                """
                SELECT id, session_encrypted
                FROM public.telegram_accounts
                WHERE is_active = TRUE
                ORDER BY id ASC
                """
            )
        for row in rows:
            account_id = int(row["id"])
            try:
                raw_session = decrypt_session(self._fernet, row["session_encrypted"])
                client = self._new_client(raw_session)
                await client.connect()
                if await client.is_user_authorized():
                    self._clients[account_id] = client
                    logger.info("Đã kết nối lại tài khoản Telegram #%s.", account_id)
                else:
                    await client.disconnect()
                    async with pool.acquire() as conn:
                        await conn.execute(
                            "UPDATE public.telegram_accounts SET is_active = FALSE, updated_at = NOW() WHERE id = $1",
                            account_id,
                        )
                    logger.warning("Phiên Telegram #%s đã hết hiệu lực.", account_id)
            except Exception as exc:
                logger.warning(
                    "Không thể kết nối lại tài khoản #%s: %s",
                    account_id,
                    exc.__class__.__name__,
                )

    async def disconnect_all(self) -> None:
        async with self._lock:
            for item in self._pending.values():
                try:
                    await item.client.disconnect()
                except Exception:
                    pass
            self._pending.clear()

            for client in self._clients.values():
                try:
                    await client.disconnect()
                except Exception:
                    pass
            self._clients.clear()

    def get_client(self, account_id: int) -> TelegramClient | None:
        return self._clients.get(account_id)

    def is_connected(self, account_id: int) -> bool:
        client = self._clients.get(account_id)
        return client is not None and client.is_connected()

    async def list_accounts(self, pool: asyncpg.Pool) -> list[dict[str, Any]]:
        async with pool.acquire() as conn:
            rows = await conn.fetch(
                """
                SELECT id, tg_user_id, phone_masked, display_name, username, is_active, created_at, updated_at
                FROM public.telegram_accounts
                ORDER BY id ASC
                """
            )
        result: list[dict[str, Any]] = []
        for row in rows:
            aid = int(row["id"])
            result.append(
                {
                    "id": aid,
                    "tg_user_id": row["tg_user_id"],
                    "phone_masked": row["phone_masked"],
                    "display_name": row["display_name"] or row["phone_masked"],
                    "username": row["username"] or "",
                    "is_active": bool(row["is_active"]),
                    "connected": self.is_connected(aid),
                    "created_at": row["created_at"].isoformat(),
                }
            )
        return result

    async def start_login(self, phone: str) -> dict[str, Any]:
        """Bước 1: Gửi mã OTP tới số điện thoại."""
        normalized = normalize_phone(phone)
        async with self._lock:
            await self._cleanup_stale_pending()
            client = self._new_client("")
            await client.connect()
            try:
                sent = await client.send_code_request(normalized)
            except FloodWaitError as exc:
                await client.disconnect()
                raise RuntimeError(
                    f"Telegram yêu cầu chờ {exc.seconds} giây trước khi gửi lại mã."
                ) from exc
            except PhoneNumberInvalidError as exc:
                await client.disconnect()
                raise ValueError("Số điện thoại không hợp lệ trên Telegram.") from exc
            except Exception as exc:
                await client.disconnect()
                logger.warning("Lỗi gửi mã OTP: %s", exc.__class__.__name__)
                raise RuntimeError("Không thể gửi mã OTP. Vui lòng thử lại.") from exc

            login_id = generate_token(16)
            self._pending[login_id] = PendingLogin(
                login_id=login_id,
                client=client,
                phone=normalized,
                phone_code_hash=sent.phone_code_hash,
                created_at=time.monotonic(),
                needs_2fa=False,
            )
            return {"status": "code_sent", "login_id": login_id, "phone_masked": mask_phone(normalized)}

    async def verify_code(
        self, pool: asyncpg.Pool, login_id: str, code: str
    ) -> dict[str, Any]:
        """Bước 2: Xác minh mã OTP. Nếu bật 2FA thì trả status=needs_2fa."""
        clean_code = re.sub(r"\s+", "", code.strip())
        if not clean_code:
            raise ValueError("Vui lòng nhập mã OTP.")

        async with self._lock:
            await self._cleanup_stale_pending()
            pending = self._pending.get(login_id)
            if pending is None:
                raise ValueError("Phiên đăng nhập OTP đã hết hạn. Vui lòng gửi lại mã.")
            try:
                await pending.client.sign_in(
                    phone=pending.phone,
                    code=clean_code,
                    phone_code_hash=pending.phone_code_hash,
                )
            except SessionPasswordNeededError:
                pending.needs_2fa = True
                return {"status": "needs_2fa", "login_id": login_id}
            except FloodWaitError as exc:
                raise RuntimeError(
                    f"Telegram yêu cầu chờ {exc.seconds} giây."
                ) from exc
            except PhoneCodeInvalidError as exc:
                raise ValueError("Mã OTP không đúng.") from exc
            except PhoneCodeExpiredError as exc:
                self._pending.pop(login_id, None)
                await pending.client.disconnect()
                raise ValueError("Mã OTP đã hết hạn. Vui lòng gửi lại mã.") from exc
            except Exception as exc:
                logger.warning("Lỗi xác minh OTP: %s", exc.__class__.__name__)
                raise RuntimeError("Không thể xác minh OTP.") from exc

            self._pending.pop(login_id, None)
            return await self._finalize_login(pool, pending.client, pending.phone)

    async def verify_2fa(
        self, pool: asyncpg.Pool, login_id: str, password: str
    ) -> dict[str, Any]:
        """Bước 3 (tuỳ chọn): Xác minh mật khẩu 2FA."""
        if not password:
            raise ValueError("Vui lòng nhập mật khẩu 2FA.")

        async with self._lock:
            await self._cleanup_stale_pending()
            pending = self._pending.get(login_id)
            if pending is None or not pending.needs_2fa:
                raise ValueError("Phiên 2FA không tồn tại hoặc đã hết hạn.")
            try:
                await pending.client.sign_in(password=password)
            except FloodWaitError as exc:
                raise RuntimeError(
                    f"Telegram yêu cầu chờ {exc.seconds} giây."
                ) from exc
            except PasswordHashInvalidError as exc:
                raise ValueError("Mật khẩu 2FA không đúng.") from exc
            except Exception as exc:
                logger.warning("Lỗi xác minh 2FA: %s", exc.__class__.__name__)
                raise RuntimeError("Không thể xác minh mật khẩu 2FA.") from exc

            self._pending.pop(login_id, None)
            return await self._finalize_login(pool, pending.client, pending.phone)

    async def _finalize_login(
        self, pool: asyncpg.Pool, client: TelegramClient, phone: str
    ) -> dict[str, Any]:
        me = await client.get_me()
        tg_user_id = int(me.id)
        display_name = " ".join(
            part for part in [me.first_name or "", me.last_name or ""] if part
        ).strip()
        username = me.username or ""
        phone_masked = mask_phone(phone)

        raw_session = client.session.save()
        encrypted = encrypt_session(self._fernet, raw_session)

        async with pool.acquire() as conn:
            row = await conn.fetchrow(
                """
                INSERT INTO public.telegram_accounts
                    (tg_user_id, phone_masked, display_name, username, session_encrypted, is_active, updated_at)
                VALUES ($1, $2, $3, $4, $5, TRUE, NOW())
                ON CONFLICT (tg_user_id) DO UPDATE SET
                    phone_masked = EXCLUDED.phone_masked,
                    display_name = EXCLUDED.display_name,
                    username = EXCLUDED.username,
                    session_encrypted = EXCLUDED.session_encrypted,
                    is_active = TRUE,
                    updated_at = NOW()
                RETURNING id
                """,
                tg_user_id,
                phone_masked,
                display_name,
                username,
                encrypted,
            )
        account_id = int(row["id"])
        old_client = self._clients.get(account_id)
        if old_client is not None and old_client is not client:
            try:
                await old_client.disconnect()
            except Exception:
                pass
        self._clients[account_id] = client
        logger.info("Đã đăng nhập và lưu tài khoản Telegram #%s.", account_id)
        return {
            "status": "authenticated",
            "account": {
                "id": account_id,
                "tg_user_id": tg_user_id,
                "phone_masked": phone_masked,
                "display_name": display_name or phone_masked,
                "username": username,
                "is_active": True,
                "connected": True,
            },
        }

    async def logout_account(self, pool: asyncpg.Pool, account_id: int) -> None:
        """Đăng xuất khỏi Telegram và đánh dấu không hoạt động trong DB."""
        async with self._lock:
            client = self._clients.pop(account_id, None)
            if client is not None:
                try:
                    await client.log_out()
                except Exception:
                    try:
                        await client.disconnect()
                    except Exception:
                        pass
            else:
                async with pool.acquire() as conn:
                    row = await conn.fetchrow(
                        "SELECT session_encrypted FROM public.telegram_accounts WHERE id = $1",
                        account_id,
                    )
                if row:
                    try:
                        raw_session = decrypt_session(self._fernet, row["session_encrypted"])
                        temp_client = self._new_client(raw_session)
                        await temp_client.connect()
                        await temp_client.log_out()
                    except Exception:
                        pass

            async with pool.acquire() as conn:
                await conn.execute(
                    """
                    UPDATE public.telegram_accounts
                    SET is_active = FALSE, updated_at = NOW()
                    WHERE id = $1
                    """,
                    account_id,
                )

    async def delete_account(self, pool: asyncpg.Pool, account_id: int) -> None:
        """Ngắt kết nối và xoá hẳn bản ghi tài khoản khỏi Supabase."""
        async with self._lock:
            client = self._clients.pop(account_id, None)
            if client is not None:
                try:
                    await client.disconnect()
                except Exception:
                    pass
            async with pool.acquire() as conn:
                await conn.execute(
                    "DELETE FROM public.telegram_accounts WHERE id = $1",
                    account_id,
                )
