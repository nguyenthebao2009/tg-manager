from __future__ import annotations

import io
from typing import Any

from telethon import TelegramClient, functions, types


async def list_managed_chats(client: TelegramClient, limit: int = 40) -> list[dict[str, Any]]:
    """Lấy danh sách nhóm/kênh mà tài khoản có quyền quản trị hoặc sở hữu."""
    items: list[dict[str, Any]] = []
    async for d in client.iter_dialogs(limit=limit):
        if not (d.is_group or d.is_channel):
            continue
        ent = d.entity
        is_creator = bool(getattr(ent, "creator", False))
        admin_rights = getattr(ent, "admin_rights", None)
        if not (is_creator or admin_rights):
            continue
        items.append(
            {
                "id": int(d.id),
                "title": d.name or "Không tên",
                "type": "channel" if d.is_channel and not getattr(ent, "megagroup", False) else "group",
                "username": getattr(ent, "username", "") or "",
                "is_creator": is_creator,
            }
        )
    return items


async def create_group_or_channel(
    client: TelegramClient,
    title: str,
    about: str = "",
    is_channel: bool = False,
) -> dict[str, Any]:
    clean_title = title.strip()
    if not clean_title:
        raise ValueError("Tên nhóm/kênh không được để trống.")
    res = await client(
        functions.channels.CreateChannelRequest(
            title=clean_title,
            about=about.strip(),
            broadcast=is_channel,
            megagroup=not is_channel,
        )
    )
    chat = res.chats[0]
    return {"id": int(chat.id), "title": chat.title, "type": "channel" if is_channel else "group"}


async def update_chat_info(
    client: TelegramClient,
    chat_id: int,
    title: str | None = None,
    about: str | None = None,
) -> dict[str, Any]:
    entity = await client.get_input_entity(chat_id)
    if title is not None and title.strip():
        await client(functions.channels.EditTitleRequest(channel=entity, title=title.strip()))
    if about is not None:
        await client(functions.messages.EditChatAboutRequest(peer=entity, about=about.strip()))
    return {"status": "updated", "chat_id": chat_id}


async def export_invite_link(client: TelegramClient, chat_id: int) -> dict[str, Any]:
    entity = await client.get_input_entity(chat_id)
    res = await client(functions.messages.ExportChatInviteRequest(peer=entity))
    return {"link": getattr(res, "link", "")}


async def ban_user(
    client: TelegramClient, chat_id: int, user_id: int, unban: bool = False
) -> dict[str, Any]:
    entity = await client.get_input_entity(chat_id)
    user = await client.get_input_entity(user_id)
    rights = types.ChatBannedRights(until_date=None, view_messages=not unban)
    await client(
        functions.channels.EditBannedRequest(
            channel=entity,
            participant=user,
            banned_rights=rights,
        )
    )
    return {"status": "unbanned" if unban else "banned", "user_id": user_id}


async def approve_join_request(
    client: TelegramClient, chat_id: int, user_id: int, approve: bool = True
) -> dict[str, Any]:
    entity = await client.get_input_entity(chat_id)
    user = await client.get_input_entity(user_id)
    await client(
        functions.messages.HideChatJoinRequestRequest(
            peer=entity,
            user_id=user,
            approved=approve,
        )
    )
    return {"status": "approved" if approve else "declined", "user_id": user_id}


async def get_profile(client: TelegramClient) -> dict[str, Any]:
    me = await client.get_me()
    full = await client(functions.users.GetFullUserRequest(id=me))
    about = getattr(getattr(full, "full_user", None), "about", "") or ""
    return {
        "id": int(me.id),
        "first_name": me.first_name or "",
        "last_name": me.last_name or "",
        "username": me.username or "",
        "about": about,
    }


async def update_profile(
    client: TelegramClient,
    first_name: str,
    last_name: str = "",
    about: str = "",
) -> dict[str, Any]:
    await client(
        functions.account.UpdateProfileRequest(
            first_name=first_name.strip(),
            last_name=last_name.strip(),
            about=about.strip(),
        )
    )
    return {"status": "updated"}


async def update_username(client: TelegramClient, username: str) -> dict[str, Any]:
    clean = username.strip().lstrip("@")
    await client(functions.account.UpdateUsernameRequest(username=clean))
    return {"status": "updated", "username": clean}


async def update_profile_photo(
    client: TelegramClient, data: bytes, filename: str = "avatar.jpg"
) -> dict[str, Any]:
    if not data:
        raise ValueError("Ảnh đại diện đang trống.")
    if len(data) > 5 * 1024 * 1024:
        raise ValueError("Ảnh đại diện tối đa 5 MB.")
    buf = io.BytesIO(data)
    buf.name = filename
    uploaded = await client.upload_file(buf)
    await client(functions.photos.UploadProfilePhotoRequest(file=uploaded))
    return {"status": "updated"}


async def list_authorizations(client: TelegramClient) -> list[dict[str, Any]]:
    res = await client(functions.account.GetAuthorizationsRequest())
    out: list[dict[str, Any]] = []
    for auth in getattr(res, "authorizations", []):
        out.append(
            {
                "hash": str(auth.hash),
                "device_model": auth.device_model or "",
                "platform": auth.platform or "",
                "app_name": auth.app_name or "",
                "country": auth.country or "",
                "current": bool(getattr(auth, "current", False)),
                "date_active": auth.date_active.isoformat() if auth.date_active else None,
            }
        )
    return out


async def reset_authorization(client: TelegramClient, auth_hash: int) -> dict[str, Any]:
    await client(functions.account.ResetAuthorizationRequest(hash=auth_hash))
    return {"status": "terminated", "hash": str(auth_hash)}
