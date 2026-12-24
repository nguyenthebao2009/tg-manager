(function () {
  "use strict";

  const csrfMeta = document.querySelector('meta[name="csrf-token"]');
  const csrfToken = csrfMeta ? csrfMeta.content : "";
  const ACTIVE_KEY = "tgm_active_account_id";

  const expiryEl = document.getElementById("session-expiry");
  if (expiryEl && expiryEl.dataset.iso) {
    const dt = new Date(expiryEl.dataset.iso);
    if (!Number.isNaN(dt.getTime())) {
      expiryEl.textContent = dt.toLocaleString("vi-VN");
    }
  }

  // Tabs
  const tabBtns = document.querySelectorAll(".tab-btn");
  const tabAccounts = document.getElementById("tab-accounts");
  const tabChats = document.getElementById("tab-chats");

  function switchTab(name) {
    tabBtns.forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.tab === name);
    });
    if (tabAccounts) tabAccounts.hidden = name !== "accounts";
    if (tabChats) tabChats.hidden = name !== "chats";
    if (name === "chats") {
      loadDialogs();
      loadFolders();
    }
  }

  tabBtns.forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  // WebSocket status
  const wsStatusEl = document.getElementById("ws-status");
  if (wsStatusEl) {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${proto}//${window.location.host}/api/ws/status`;
    let retryDelay = 2000;

    function setWsStatus(text, className) {
      wsStatusEl.textContent = text;
      wsStatusEl.className = `stat-value ${className}`;
    }

    function connectWs() {
      setWsStatus("Đang kết nối...", "text-warning");
      const socket = new WebSocket(wsUrl);
      socket.onopen = function () {
        retryDelay = 2000;
        setWsStatus("Đã kết nối", "text-success");
      };
      socket.onclose = function (event) {
        if (event.code === 1008) {
          setWsStatus("Bị từ chối", "text-error");
          return;
        }
        setWsStatus("Mất kết nối...", "text-warning");
        setTimeout(connectWs, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 30000);
      };
      socket.onerror = function () {
        setWsStatus("Lỗi kết nối", "text-error");
      };
    }
    connectWs();
  }

  // Helper API
  async function apiRequest(url, options) {
    const opts = Object.assign({ method: "GET", headers: {} }, options);
    opts.headers["X-CSRF-Token"] = csrfToken;
    if (opts.body && typeof opts.body === "object") {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(opts.body);
    }
    const resp = await fetch(url, opts);
    let data = {};
    try {
      data = await resp.json();
    } catch (_) {}
    if (!resp.ok) {
      throw new Error(data.detail || "Có lỗi xảy ra. Vui lòng thử lại.");
    }
    return data;
  }

  function showAlert(el, message, isError) {
    if (!el) return;
    el.textContent = message;
    el.className = `alert ${isError ? "alert-error" : "alert-success"}`;
    el.hidden = false;
  }

  function hideAlert(el) {
    if (el) el.hidden = true;
  }

  // Accounts list & active account
  const listEl = document.getElementById("accounts-list");
  const accountsAlert = document.getElementById("accounts-alert");
  const activeLabel = document.getElementById("active-account-label");

  function getActiveId() {
    const val = localStorage.getItem(ACTIVE_KEY);
    return val ? parseInt(val, 10) : null;
  }

  function setActiveId(id) {
    if (id == null) {
      localStorage.removeItem(ACTIVE_KEY);
    } else {
      localStorage.setItem(ACTIVE_KEY, String(id));
    }
  }

  function renderAccounts(accounts) {
    if (!listEl) return;
    listEl.innerHTML = "";

    if (!accounts.length) {
      setActiveId(null);
      if (activeLabel) activeLabel.textContent = "Chưa có";
      const p = document.createElement("p");
      p.className = "muted";
      p.style.margin = "0";
      p.textContent = "Chưa có tài khoản Telegram nào. Hãy thêm ở biểu mẫu bên dưới.";
      listEl.appendChild(p);
      return;
    }

    let activeId = getActiveId();
    if (!accounts.some((a) => a.id === activeId)) {
      activeId = accounts[0].id;
      setActiveId(activeId);
    }

    const activeAcc = accounts.find((a) => a.id === activeId);
    if (activeLabel && activeAcc) {
      activeLabel.textContent = activeAcc.display_name;
    }

    accounts.forEach((acc) => {
      const card = document.createElement("div");
      card.className = `account-item${acc.id === activeId ? " is-selected" : ""}`;

      const top = document.createElement("div");
      top.className = "account-top";

      const info = document.createElement("div");
      const name = document.createElement("div");
      name.className = "account-name";
      name.textContent = acc.display_name;
      const meta = document.createElement("div");
      meta.className = "muted";
      meta.textContent = `${acc.phone_masked}${acc.username ? " · @" + acc.username : ""}`;
      info.appendChild(name);
      info.appendChild(meta);

      const badge = document.createElement("span");
      badge.className = `badge ${acc.connected ? "badge-ok" : "badge-off"}`;
      badge.textContent = acc.connected ? "Đang kết nối" : "Đã ngắt";

      top.appendChild(info);
      top.appendChild(badge);
      card.appendChild(top);

      const row = document.createElement("div");
      row.className = "btn-row";

      const btnSelect = document.createElement("button");
      btnSelect.type = "button";
      btnSelect.className = `btn btn-sm ${acc.id === activeId ? "btn-primary" : "btn-secondary"}`;
      btnSelect.textContent = acc.id === activeId ? "Đang chọn" : "Chuyển dùng";
      btnSelect.disabled = acc.id === activeId;
      btnSelect.onclick = function () {
        setActiveId(acc.id);
        renderAccounts(accounts);
      };

      const btnLogout = document.createElement("button");
      btnLogout.type = "button";
      btnLogout.className = "btn btn-sm btn-secondary";
      btnLogout.textContent = "Đăng xuất TG";
      btnLogout.disabled = !acc.is_active;
      btnLogout.onclick = async function () {
        if (!confirm(`Đăng xuất Telegram của "${acc.display_name}"?`)) return;
        hideAlert(accountsAlert);
        try {
          await apiRequest(`/api/accounts/${acc.id}/logout`, { method: "POST" });
          showAlert(accountsAlert, "Đã đăng xuất tài khoản khỏi Telegram.", false);
          await loadAccounts();
        } catch (err) {
          showAlert(accountsAlert, err.message, true);
        }
      };

      const btnDelete = document.createElement("button");
      btnDelete.type = "button";
      btnDelete.className = "btn btn-sm btn-danger";
      btnDelete.textContent = "Xoá";
      btnDelete.onclick = async function () {
        if (!confirm(`Xoá hẳn "${acc.display_name}" khỏi danh sách?`)) return;
        hideAlert(accountsAlert);
        try {
          await apiRequest(`/api/accounts/${acc.id}`, { method: "DELETE" });
          showAlert(accountsAlert, "Đã xoá tài khoản khỏi cơ sở dữ liệu.", false);
          await loadAccounts();
        } catch (err) {
          showAlert(accountsAlert, err.message, true);
        }
      };

      row.appendChild(btnSelect);
      row.appendChild(btnLogout);
      row.appendChild(btnDelete);
      card.appendChild(row);
      listEl.appendChild(card);
    });
  }

  async function loadAccounts() {
    if (!listEl) return;
    try {
      const data = await apiRequest("/api/accounts");
      renderAccounts(data.accounts || []);
    } catch (err) {
      showAlert(accountsAlert, err.message, true);
    }
  }

  // Phone -> OTP -> 2FA flow
  const phoneForm = document.getElementById("step-phone-form");
  const codeForm = document.getElementById("step-code-form");
  const twoFaForm = document.getElementById("step-2fa-form");
  const flowAlert = document.getElementById("login-flow-alert");
  const codeNote = document.getElementById("code-sent-note");
  let currentLoginId = "";

  function resetFlow() {
    currentLoginId = "";
    phoneForm.hidden = false;
    codeForm.hidden = true;
    twoFaForm.hidden = true;
    phoneForm.reset();
    codeForm.reset();
    twoFaForm.reset();
  }

  document.getElementById("btn-reset-flow")?.addEventListener("click", () => {
    hideAlert(flowAlert);
    resetFlow();
  });
  document.getElementById("btn-reset-2fa")?.addEventListener("click", () => {
    hideAlert(flowAlert);
    resetFlow();
  });

  phoneForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    hideAlert(flowAlert);
    const phone = document.getElementById("tg-phone").value.trim();
    const btn = document.getElementById("btn-send-code");
    btn.disabled = true;
    btn.textContent = "Đang gửi...";
    try {
      const data = await apiRequest("/api/accounts/send-code", {
        method: "POST",
        body: { phone },
      });
      currentLoginId = data.login_id;
      if (codeNote) {
        codeNote.textContent = `Đã gửi mã OTP tới ${data.phone_masked}. Kiểm tra ứng dụng Telegram.`;
      }
      phoneForm.hidden = true;
      codeForm.hidden = false;
      document.getElementById("tg-code").focus();
    } catch (err) {
      showAlert(flowAlert, err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = "Gửi mã OTP";
    }
  });

  codeForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    hideAlert(flowAlert);
    const code = document.getElementById("tg-code").value.trim();
    const btn = document.getElementById("btn-verify-code");
    btn.disabled = true;
    btn.textContent = "Đang kiểm tra...";
    try {
      const data = await apiRequest("/api/accounts/verify-code", {
        method: "POST",
        body: { login_id: currentLoginId, code },
      });
      if (data.status === "needs_2fa") {
        codeForm.hidden = true;
        twoFaForm.hidden = false;
        document.getElementById("tg-2fa").focus();
        return;
      }
      setActiveId(data.account.id);
      resetFlow();
      showAlert(flowAlert, `Đã thêm tài khoản ${data.account.display_name}!`, false);
      await loadAccounts();
    } catch (err) {
      showAlert(flowAlert, err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = "Xác nhận OTP";
    }
  });

  twoFaForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    hideAlert(flowAlert);
    const password = document.getElementById("tg-2fa").value;
    const btn = document.getElementById("btn-verify-2fa");
    btn.disabled = true;
    btn.textContent = "Đang xác minh...";
    try {
      const data = await apiRequest("/api/accounts/verify-2fa", {
        method: "POST",
        body: { login_id: currentLoginId, password },
      });
      setActiveId(data.account.id);
      resetFlow();
      showAlert(flowAlert, `Đã thêm tài khoản ${data.account.display_name}!`, false);
      await loadAccounts();
    } catch (err) {
      showAlert(flowAlert, err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = "Xác nhận 2FA";
    }
  });

  // Phase 3: Chat & Messaging
  const chatAlert = document.getElementById("chat-alert");
  const dialogsListEl = document.getElementById("dialogs-list");
  const foldersBarEl = document.getElementById("folders-bar");
  const dialogSearchEl = document.getElementById("dialog-search");
  const btnToggleArchived = document.getElementById("btn-toggle-archived");
  const chatRoomCard = document.getElementById("chat-room-card");
  const activeChatTitle = document.getElementById("active-chat-title");
  const activeChatMeta = document.getElementById("active-chat-meta");
  const messagesListEl = document.getElementById("messages-list");
  const replyBanner = document.getElementById("reply-banner");
  const replyBannerText = document.getElementById("reply-banner-text");
  const msgInput = document.getElementById("msg-input");

  let showArchived = false;
  let currentDialog = null;
  let replyToMsgId = null;

  async function loadFolders() {
    const aid = getActiveId();
    if (!aid || !foldersBarEl) return;
    foldersBarEl.innerHTML = "";
    try {
      const data = await apiRequest(`/api/accounts/${aid}/folders`);
      (data.folders || []).forEach((f) => {
        const chip = document.createElement("span");
        chip.className = "badge badge-off";
        chip.textContent = f.title;
        foldersBarEl.appendChild(chip);
      });
    } catch (_) {}
  }

  async function loadDialogs() {
    const aid = getActiveId();
    if (!dialogsListEl) return;
    hideAlert(chatAlert);
    if (!aid) {
      dialogsListEl.innerHTML = '<p class="muted" style="margin:0;">Hãy chọn hoặc thêm tài khoản Telegram trước.</p>';
      return;
    }
    const q = encodeURIComponent(dialogSearchEl?.value.trim() || "");
    try {
      const data = await apiRequest(
        `/api/accounts/${aid}/dialogs?archived=${showArchived}&search=${q}&limit=40`
      );
      dialogsListEl.innerHTML = "";
      const dialogs = data.dialogs || [];
      if (!dialogs.length) {
        dialogsListEl.innerHTML = '<p class="muted" style="margin:0;">Không tìm thấy hội thoại nào.</p>';
        return;
      }
      dialogs.forEach((d) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `dialog-item${currentDialog && currentDialog.id === d.id ? " is-selected" : ""}`;
        btn.onclick = () => openDialog(d);

        const top = document.createElement("div");
        top.className = "account-top";
        const title = document.createElement("div");
        title.className = "account-name";
        title.textContent = d.title + (d.muted ? " (tắt TB)" : "");
        top.appendChild(title);
        if (d.unread_count > 0) {
          const badge = document.createElement("span");
          badge.className = "badge badge-ok";
          badge.textContent = String(d.unread_count);
          top.appendChild(badge);
        }
        const preview = document.createElement("div");
        preview.className = "muted";
        preview.textContent = d.last_message || "(trống)";
        btn.appendChild(top);
        btn.appendChild(preview);
        dialogsListEl.appendChild(btn);
      });
    } catch (err) {
      showAlert(chatAlert, err.message, true);
    }
  }

  async function openDialog(dialog) {
    currentDialog = dialog;
    replyToMsgId = null;
    if (replyBanner) replyBanner.hidden = true;
    if (chatRoomCard) chatRoomCard.hidden = false;
    if (activeChatTitle) activeChatTitle.textContent = dialog.title;
    if (activeChatMeta) {
      activeChatMeta.textContent = `ID: ${dialog.id} · ${dialog.archived ? "Đang lưu trữ" : "Hộp thư chính"}`;
    }
    await loadMessages();
  }

  async function loadMessages() {
    const aid = getActiveId();
    if (!aid || !currentDialog || !messagesListEl) return;
    hideAlert(chatAlert);
    try {
      const data = await apiRequest(
        `/api/accounts/${aid}/dialogs/${currentDialog.id}/messages?limit=35`
      );
      messagesListEl.innerHTML = "";
      (data.messages || []).forEach((m) => {
        const bubble = document.createElement("div");
        bubble.className = `msg-bubble${m.out ? " is-out" : ""}`;

        const body = document.createElement("div");
        const prefix = m.pinned ? "[Ghim] " : "";
        const media = m.media_label ? `${m.media_label} ` : "";
        body.textContent = `${prefix}${media}${m.text || ""}`.trim() || "(tin nhắn trống)";
        bubble.appendChild(body);

        if (m.reactions && m.reactions.length) {
          const rx = document.createElement("div");
          rx.className = "muted";
          rx.textContent = m.reactions.map((r) => `${r.emoji} ${r.count}`).join("  ");
          bubble.appendChild(rx);
        }

        const actions = document.createElement("div");
        actions.className = "msg-actions";

        const addAct = (label, fn) => {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "msg-action-btn";
          b.textContent = label;
          b.onclick = fn;
          actions.appendChild(b);
        };

        addAct("Trả lời", () => {
          replyToMsgId = m.id;
          if (replyBannerText) replyBannerText.textContent = `Đang trả lời #${m.id}`;
          if (replyBanner) replyBanner.hidden = false;
          msgInput?.focus();
        });
        addAct("👍", async () => {
          await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/messages/${m.id}/reaction`, {
            method: "POST",
            body: { emoji: "👍" },
          });
          await loadMessages();
        });
        addAct(m.pinned ? "Bỏ ghim" : "Ghim", async () => {
          await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/messages/${m.id}/pin`, {
            method: "POST",
            body: { unpin: !!m.pinned },
          });
          await loadMessages();
        });
        if (m.out) {
          addAct("Sửa", async () => {
            const newText = prompt("Nhập nội dung mới:", m.text || "");
            if (!newText) return;
            await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/messages/${m.id}`, {
              method: "PATCH",
              body: { text: newText },
            });
            await loadMessages();
          });
        }
        addAct("Chuyển tiếp", async () => {
          const toId = prompt("Nhập ID hội thoại đích (hoặc 'me' chưa hỗ trợ, dùng số ID):");
          if (!toId) return;
          await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/messages/${m.id}/forward`, {
            method: "POST",
            body: { to_chat_id: parseInt(toId, 10) },
          });
          showAlert(chatAlert, "Đã chuyển tiếp tin nhắn.", false);
        });
        addAct("Xoá", async () => {
          if (!confirm("Xoá tin nhắn này?")) return;
          await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/messages/${m.id}`, {
            method: "DELETE",
          });
          await loadMessages();
        });

        bubble.appendChild(actions);
        messagesListEl.appendChild(bubble);
      });
      messagesListEl.scrollTop = messagesListEl.scrollHeight;
    } catch (err) {
      showAlert(chatAlert, err.message, true);
    }
  }

  document.getElementById("btn-refresh-dialogs")?.addEventListener("click", loadDialogs);
  dialogSearchEl?.addEventListener("input", () => {
    clearTimeout(window._dlgSearchTimer);
    window._dlgSearchTimer = setTimeout(loadDialogs, 350);
  });
  btnToggleArchived?.addEventListener("click", () => {
    showArchived = !showArchived;
    btnToggleArchived.textContent = showArchived ? "Hộp thư" : "Lưu trữ";
    loadDialogs();
  });
  document.getElementById("btn-cancel-reply")?.addEventListener("click", () => {
    replyToMsgId = null;
    if (replyBanner) replyBanner.hidden = true;
  });

  document.getElementById("btn-mark-read")?.addEventListener("click", async () => {
    const aid = getActiveId();
    if (!aid || !currentDialog) return;
    await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/read`, { method: "POST", body: {} });
    showAlert(chatAlert, "Đã đánh dấu đã đọc.", false);
  });

  document.getElementById("btn-mute-chat")?.addEventListener("click", async () => {
    const aid = getActiveId();
    if (!aid || !currentDialog) return;
    const nextMuted = !currentDialog.muted;
    await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/mute`, {
      method: "POST",
      body: { muted: nextMuted },
    });
    currentDialog.muted = nextMuted;
    showAlert(chatAlert, nextMuted ? "Đã tắt thông báo." : "Đã bật thông báo.", false);
  });

  document.getElementById("btn-archive-chat")?.addEventListener("click", async () => {
    const aid = getActiveId();
    if (!aid || !currentDialog) return;
    const nextArch = !currentDialog.archived;
    await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/archive`, {
      method: "POST",
      body: { archived: nextArch },
    });
    currentDialog.archived = nextArch;
    showAlert(chatAlert, nextArch ? "Đã lưu trữ hội thoại." : "Đã bỏ lưu trữ.", false);
    await loadDialogs();
  });

  document.getElementById("send-message-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const aid = getActiveId();
    if (!aid || !currentDialog) return;
    const text = msgInput.value.trim();
    if (!text) return;
    try {
      await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/messages`, {
        method: "POST",
        body: { text, reply_to: replyToMsgId },
      });
      msgInput.value = "";
      replyToMsgId = null;
      if (replyBanner) replyBanner.hidden = true;
      await loadMessages();
    } catch (err) {
      showAlert(chatAlert, err.message, true);
    }
  });

  document.getElementById("btn-save-draft")?.addEventListener("click", async () => {
    const aid = getActiveId();
    if (!aid || !currentDialog) return;
    await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/draft`, {
      method: "POST",
      body: { text: msgInput.value },
    });
    showAlert(chatAlert, "Đã lưu nháp lên Telegram.", false);
  });

  document.getElementById("btn-schedule-msg")?.addEventListener("click", async () => {
    const aid = getActiveId();
    if (!aid || !currentDialog) return;
    const text = msgInput.value.trim();
    if (!text) return showAlert(chatAlert, "Hãy nhập nội dung trước khi lên lịch.", true);
    const iso = prompt("Nhập thời gian ISO (UTC), ví dụ: 2026-12-25T10:00:00Z");
    if (!iso) return;
    try {
      await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/messages`, {
        method: "POST",
        body: { text, reply_to: replyToMsgId, schedule_iso: iso },
      });
      msgInput.value = "";
      showAlert(chatAlert, "Đã lên lịch gửi tin nhắn.", false);
    } catch (err) {
      showAlert(chatAlert, err.message, true);
    }
  });

  // Phase 4: Media, Poll, Location (no contacts)
  document.getElementById("btn-send-media")?.addEventListener("click", async () => {
    const aid = getActiveId();
    if (!aid || !currentDialog) return;
    const fileInput = document.getElementById("media-file");
    const kind = document.getElementById("media-kind")?.value || "file";
    const file = fileInput?.files?.[0];
    if (!file) return showAlert(chatAlert, "Hãy chọn tệp trước khi gửi.", true);
    const form = new FormData();
    form.append("file", file);
    form.append("kind", kind);
    form.append("caption", msgInput.value.trim());
    if (replyToMsgId) form.append("reply_to", String(replyToMsgId));
    try {
      const resp = await fetch(`/api/accounts/${aid}/dialogs/${currentDialog.id}/media`, {
        method: "POST",
        headers: { "X-CSRF-Token": csrfToken },
        body: form,
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.detail || "Gửi tệp thất bại.");
      fileInput.value = "";
      msgInput.value = "";
      showAlert(chatAlert, "Đã gửi tệp thành công.", false);
      await loadMessages();
    } catch (err) {
      showAlert(chatAlert, err.message, true);
    }
  });

  document.getElementById("btn-send-poll")?.addEventListener("click", async () => {
    const aid = getActiveId();
    if (!aid || !currentDialog) return;
    const question = prompt("Câu hỏi bình chọn:");
    if (!question) return;
    const optsRaw = prompt("Các lựa chọn (cách nhau bằng dấu phẩy):");
    if (!optsRaw) return;
    const options = optsRaw.split(",").map((s) => s.trim()).filter(Boolean);
    try {
      await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/poll`, {
        method: "POST",
        body: { question, options, multiple_choice: false },
      });
      showAlert(chatAlert, "Đã gửi bình chọn.", false);
      await loadMessages();
    } catch (err) {
      showAlert(chatAlert, err.message, true);
    }
  });

  document.getElementById("btn-send-location")?.addEventListener("click", async () => {
    const aid = getActiveId();
    if (!aid || !currentDialog) return;
    const latRaw = prompt("Nhập vĩ độ (latitude), ví dụ: 21.0285");
    if (!latRaw) return;
    const lngRaw = prompt("Nhập kinh độ (longitude), ví dụ: 105.8542");
    if (!lngRaw) return;
    try {
      await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/location`, {
        method: "POST",
        body: { latitude: parseFloat(latRaw), longitude: parseFloat(lngRaw) },
      });
      showAlert(chatAlert, "Đã gửi vị trí.", false);
      await loadMessages();
    } catch (err) {
      showAlert(chatAlert, err.message, true);
    }
  });

  loadAccounts();
})();
