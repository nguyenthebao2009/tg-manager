from __future__ import annotations

import asyncio
import logging
import ssl
from urllib.parse import parse_qs, urlencode, urlparse, urlunparse

import asyncpg

logger = logging.getLogger(__name__)


def _normalize_dsn_and_ssl(database_url: str) -> tuple[str, ssl.SSLContext]:
    """Chuẩn hoá DSN cho asyncpg + ép SSL cho Supabase session pooler (cổng 5432)."""
    parsed = urlparse(database_url)
    query = parse_qs(parsed.query)
    # asyncpg không cần sslmode trong query khi truyền tham số ssl trực tiếp
    query.pop("sslmode", None)
    new_query = urlencode(query, doseq=True)
    clean_dsn = urlunparse(parsed._replace(query=new_query))

    # Supabase pooler dùng CA riêng (chuỗi tự ký) nên Python mặc định báo
    # CERTIFICATE_VERIFY_FAILED. Tắt verify CA tương đương sslmode=require
    # (vẫn mã hoá TLS toàn bộ kết nối).
    ssl_ctx = ssl.create_default_context()
    ssl_ctx.check_hostname = False
    ssl_ctx.verify_mode = ssl.CERT_NONE
    return clean_dsn, ssl_ctx


class Database:
    def __init__(self, database_url: str, keepalive_seconds: int = 240) -> None:
        self._dsn, self._ssl = _normalize_dsn_and_ssl(database_url)
        self._keepalive_seconds = keepalive_seconds
        self.pool: asyncpg.Pool | None = None
        self._keepalive_task: asyncio.Task[None] | None = None

    async def connect(self) -> None:
        if self.pool is not None:
            return
        self.pool = await asyncpg.create_pool(
            dsn=self._dsn,
            ssl=self._ssl,
            min_size=1,
            max_size=5,
            command_timeout=15,
            statement_cache_size=0,  # an toàn khi đi qua pooler
        )
        # Kiểm tra kết nối ngay khi khởi động
        async with self.pool.acquire() as conn:
            await conn.execute("SELECT 1")
        logger.info("Đã kết nối Supabase PostgreSQL thành công.")
        self._keepalive_task = asyncio.create_task(self._keepalive_loop())

    async def close(self) -> None:
        if self._keepalive_task is not None:
            self._keepalive_task.cancel()
            try:
                await self._keepalive_task
            except asyncio.CancelledError:
                pass
            self._keepalive_task = None

        if self.pool is not None:
            await self.pool.close()
            self.pool = None
            logger.info("Đã đóng pool kết nối database.")

    async def _keepalive_loop(self) -> None:
        while True:
            await asyncio.sleep(self._keepalive_seconds)
            try:
                await self.ping()
            except Exception as exc:
                logger.warning("Keepalive SELECT 1 thất bại: %s", exc.__class__.__name__)

    async def ping(self) -> bool:
        if self.pool is None:
            return False
        async with self.pool.acquire() as conn:
            row = await conn.fetchval("SELECT 1")
            return row == 1

    async def init_schema(self, sql_path: str) -> None:
        """Tự tạo bảng và bật RLS nếu chưa tồn tại khi ứng dụng khởi động."""
        from pathlib import Path

        schema_sql = Path(sql_path).read_text(encoding="utf-8")
        async with self.require_pool().acquire() as conn:
            await conn.execute(schema_sql)
        logger.info("Đã kiểm tra / khởi tạo schema database.")

    def require_pool(self) -> asyncpg.Pool:
        if self.pool is None:
            raise RuntimeError("Database pool chưa sẵn sàng.")
        return self.pool
