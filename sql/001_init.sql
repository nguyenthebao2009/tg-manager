-- Khởi tạo schema cho Telegram Account Manager (Giai đoạn 1)
-- Chạy trong Supabase SQL Editor.
-- Tất cả bảng đều bật RLS và KHÔNG tạo policy cho anon/authenticated
-- để chặn mọi truy cập từ API công khai của Supabase.
-- Backend Python kết nối qua DATABASE_URL (role postgres) để thao tác.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Bảng phiên đăng nhập admin (chỉ lưu SHA-256 hash của session token)
CREATE TABLE IF NOT EXISTS public.admin_sessions (
    token_hash      TEXT PRIMARY KEY,
    csrf_token      TEXT NOT NULL,
    ip_address      TEXT,
    user_agent      TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at      TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires_at
    ON public.admin_sessions (expires_at);

-- Bảng giới hạn đăng nhập sai theo IP
CREATE TABLE IF NOT EXISTS public.login_attempts (
    ip_address      TEXT PRIMARY KEY,
    fail_count      INTEGER NOT NULL DEFAULT 0,
    first_fail_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    blocked_until   TIMESTAMPTZ
);

-- Bảng lưu tài khoản Telegram (chuẩn bị sẵn cho Giai đoạn 2)
-- session_encrypted lưu StringSession của Telethon đã mã hoá Fernet
CREATE TABLE IF NOT EXISTS public.telegram_accounts (
    id                  BIGSERIAL PRIMARY KEY,
    tg_user_id          BIGINT UNIQUE,
    phone_masked        TEXT NOT NULL,
    display_name        TEXT NOT NULL DEFAULT '',
    username            TEXT,
    session_encrypted   TEXT NOT NULL,
    is_active           BOOLEAN NOT NULL DEFAULT TRUE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Bật Row Level Security (RLS) trên tất cả bảng
ALTER TABLE public.admin_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.login_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.telegram_accounts ENABLE ROW LEVEL SECURITY;

-- Không cho phép role anon/authenticated truy cập trực tiếp
REVOKE ALL ON public.admin_sessions FROM anon, authenticated;
REVOKE ALL ON public.login_attempts FROM anon, authenticated;
REVOKE ALL ON public.telegram_accounts FROM anon, authenticated;
