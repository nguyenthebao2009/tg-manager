from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

_FERNET_HKDF_INFO = b"tg-manager-fernet-session-key-v1"
_FERNET_HKDF_SALT = b"tg-manager-hkdf-salt-v1"


def derive_fernet(secret_key: str) -> Fernet:
    """Suy ra khoá Fernet 32-byte từ SECRET_KEY bằng HKDF-SHA256."""
    hkdf = HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=_FERNET_HKDF_SALT,
        info=_FERNET_HKDF_INFO,
    )
    key = base64.urlsafe_b64encode(hkdf.derive(secret_key.encode("utf-8")))
    return Fernet(key)


def encrypt_session(fernet: Fernet, raw_session: str) -> str:
    """Mã hoá Telethon StringSession trước khi lưu vào Supabase."""
    return fernet.encrypt(raw_session.encode("utf-8")).decode("ascii")


def decrypt_session(fernet: Fernet, encrypted_session: str) -> str:
    """Giải mã Telethon StringSession. Ném ValueError nếu dữ liệu không hợp lệ."""
    try:
        return fernet.decrypt(encrypted_session.encode("ascii")).decode("utf-8")
    except InvalidToken as exc:
        raise ValueError("Không thể giải mã session (sai SECRET_KEY hoặc dữ liệu lỗi).") from exc


def hash_password(password: str, n: int = 16384, r: int = 8, p: int = 1) -> str:
    """Băm mật khẩu bằng scrypt (thư viện chuẩn Python, chống brute-force)."""
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=n,
        r=r,
        p=p,
        dklen=32,
    )
    salt_b64 = base64.urlsafe_b64encode(salt).decode("ascii")
    dk_b64 = base64.urlsafe_b64encode(dk).decode("ascii")
    return f"scrypt${n}${r}${p}${salt_b64}${dk_b64}"


def verify_password(password: str, stored_hash: str) -> bool:
    """Kiểm tra mật khẩu so với chuỗi scrypt$n$r$p$salt$hash bằng so sánh hằng thời gian."""
    try:
        parts = stored_hash.split("$")
        if len(parts) != 6 or parts[0] != "scrypt":
            return False
        n = int(parts[1])
        r = int(parts[2])
        p = int(parts[3])
        salt = base64.urlsafe_b64decode(parts[4].encode("ascii"))
        expected = base64.urlsafe_b64decode(parts[5].encode("ascii"))
    except Exception:
        return False

    dk = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=n,
        r=r,
        p=p,
        dklen=len(expected),
    )
    return hmac.compare_digest(dk, expected)


def hash_token(token: str) -> str:
    """Băm SHA-256 cho session token trước khi lưu vào DB."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def generate_token(num_bytes: int = 32) -> str:
    return secrets.token_urlsafe(num_bytes)


def constant_time_equals(a: str, b: str) -> bool:
    return hmac.compare_digest(a.encode("utf-8"), b.encode("utf-8"))


def verify_plain_password(supplied: str, expected: str) -> bool:
    """So sánh mật khẩu từ biến môi trường ADMIN_PASSWORD theo hằng thời gian (qua SHA-256)."""
    if not supplied or not expected:
        return False
    supplied_digest = hashlib.sha256(supplied.encode("utf-8")).digest()
    expected_digest = hashlib.sha256(expected.encode("utf-8")).digest()
    return hmac.compare_digest(supplied_digest, expected_digest)
