from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from telethon import TelegramClient, functions, types


def _status_rank_and_text(status: Any) -> tuple[int, str, str | None]:
    """Trả về (rank sắp xếp, nhãn hiển thị, ISO datetime nếu có).

    rank thấp hơn = hoạt động gần đây hơn (để sort giống Telegram:
    "Xếp theo trạng thái hoạt động").
    """
    if isinstance(status, types.UserStatusOnline):
        return 0, "đang hoạt động", None
    if isinstance(status, types.UserStatusRecently):
        return 1, "hoạt động gần đây", None
    if isinstance(status, types.UserStatusLastWeek):
        return 2, "hoạt động trong tuần", None
    if isinstance(status, types.UserStatusLastMonth):
        return 3, "hoạt động trong tháng", None
    if isinstance(status, types.UserStatusOffline) and getattr(status, "was_online", None):
        dt: datetime = status.was_online
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        label = f"hoạt động {dt.strftime('%d/%m lúc %H:%M')}"
        return 4, label, dt.isoformat()
    return 5, "không rõ", None


async def list_contacts(client: TelegramClient) -> list[dict[str, Any]]:
    """Lấy danh bạ Telegram (contacts.GetContacts), sắp theo trạng thái hoạt động."""
    res = await client(functions.contacts.GetContactsRequest(hash=0))
    users = getattr(res, "users", [])
    items: list[dict[str, Any]] = []
    for u in users:
        if getattr(u, "deleted", False) or getattr(u, "bot", False):
            continue
        first = u.first_name or ""
        last = u.last_name or ""
        name = f"{first} {last}".strip() or (u.username or "") or "Không tên"
        rank, label, iso = _status_rank_and_text(getattr(u, "status", None))
        items.append(
            {
                "id": int(u.id),
                "name": name,
                "username": u.username or "",
                "phone": u.phone or "",
                "status_rank": rank,
                "status_label": label,
                "status_iso": iso,
                "is_online": rank == 0,
            }
        )
    items.sort(key=lambda it: (it["status_rank"], it["name"].lower()))
    return items


async def import_contact(
    client: TelegramClient, phone: str, first_name: str, last_name: str = ""
) -> dict[str, Any]:
    """Thêm liên hệ mới bằng số điện thoại (Mời bạn bè / thêm danh bạ)."""
    clean_phone = phone.strip()
    if not clean_phone:
        raise ValueError("Số điện thoại không được để trống.")
    contact = types.InputPhoneContact(
        client_id=0,
        phone=clean_phone,
        first_name=first_name.strip() or clean_phone,
        last_name=last_name.strip(),
    )
    res = await client(functions.contacts.ImportContactsRequest(contacts=[contact]))
    imported = getattr(res, "imported", [])
    if not imported:
        raise ValueError("Không tìm thấy người dùng Telegram với số điện thoại này.")
    return {"status": "imported", "user_id": int(imported[0].user_id)}
