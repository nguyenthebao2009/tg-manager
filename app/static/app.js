(function () {
  "use strict";

  const expiryEl = document.getElementById("session-expiry");
  if (expiryEl && expiryEl.dataset.iso) {
    const dt = new Date(expiryEl.dataset.iso);
    if (!Number.isNaN(dt.getTime())) {
      expiryEl.textContent = dt.toLocaleString("vi-VN");
    }
  }

  const wsStatusEl = document.getElementById("ws-status");
  if (!wsStatusEl) return;

  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const wsUrl = `${proto}//${window.location.host}/api/ws/status`;

  let socket = null;
  let retryDelay = 2000;

  function setStatus(text, className) {
    wsStatusEl.textContent = text;
    wsStatusEl.className = `stat-value ${className}`;
  }

  function connect() {
    setStatus("Đang kết nối...", "text-warning");
    socket = new WebSocket(wsUrl);

    socket.onopen = function () {
      retryDelay = 2000;
      setStatus("Đã kết nối", "text-success");
    };

    socket.onclose = function (event) {
      if (event.code === 1008) {
        setStatus("Bị từ chối", "text-error");
        return;
      }
      setStatus("Mất kết nối, thử lại...", "text-warning");
      setTimeout(connect, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 30000);
    };

    socket.onerror = function () {
      setStatus("Lỗi kết nối", "text-error");
    };
  }

  connect();
})();
