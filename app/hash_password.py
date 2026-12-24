"""Công cụ tạo ADMIN_PASSWORD_HASH bằng scrypt.

Cách dùng:
    python -m app.hash_password
"""
from __future__ import annotations

import getpass
import sys

from app.security import hash_password


def main() -> int:
    password = getpass.getpass("Nhập mật khẩu admin mới: ")
    if len(password) < 8:
        print("Mật khẩu phải dài tối thiểu 8 ký tự.", file=sys.stderr)
        return 1
    confirm = getpass.getpass("Nhập lại mật khẩu: ")
    if password != confirm:
        print("Hai lần nhập không khớp.", file=sys.stderr)
        return 1
    print("\nADMIN_PASSWORD_HASH=")
    print(hash_password(password))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
