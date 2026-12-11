/* 通用工具、HTTP 请求封装与 Tornado WebSocket 重连管理 */
(function (global) {
  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmtTime(ts) {
    if (!ts) return "-";
    const d = new Date(Number(ts) * 1000);
    if (Number.isNaN(d.getTime())) return "-";
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function showToast(message, type = "info") {
    let holder = document.getElementById("globalToastBox");
    if (!holder) {
      holder = document.createElement("div");
      holder.id = "globalToastBox";
      holder.className = "toast-box";
      document.body.appendChild(holder);
    }
    const cls = type === "danger" ? "alert-danger" : type === "success" ? "alert-success" : type === "warning" ? "alert-warning" : "alert-primary";
    const el = document.createElement("div");
    el.className = `alert ${cls} shadow-sm py-2 px-3 mb-2`;
    el.textContent = message;
    holder.appendChild(el);
    setTimeout(() => el.remove(), 4200);
  }

  async function apiFetch(url, options = {}) {
    const resp = await fetch(url, {
      credentials: "same-origin",
      ...options,
    });
    if (resp.status === 401) {
      showToast("会话已失效或账号已禁用，请重新登录", "warning");
      setTimeout(() => { window.location.href = "/login"; }, 600);
      throw new Error("未登录或会话已失效");
    }
    const contentType = resp.headers.get("content-type") || "";
    if (!resp.ok) {
      let detail = `请求失败 (${resp.status})`;
      if (contentType.includes("application/json")) {
        try {
          const data = await resp.json();
          detail = data.detail || detail;
        } catch (_) {}
      }
      throw new Error(detail);
    }
    if (contentType.includes("application/json")) {
      return await resp.json();
    }
    return resp;
  }

  function buildWsUrl(path, token) {
    const cfg = global.APP_CONFIG || {};
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const host = window.location.hostname || "127.0.0.1";
    const wsPort = cfg.wsPort || 8001;
    const qs = token ? `?token=${encodeURIComponent(token)}` : "";
    return `${proto}//${host}:${wsPort}${path}${qs}`;
  }

  function connectChannelWS(path, token, handlers = {}) {
    let ws = null;
    let closedByUser = false;
    let retryTimer = null;

    function open() {
      if (closedByUser) return;
      const url = buildWsUrl(path, token);
      try {
        ws = new WebSocket(url);
      } catch (err) {
        if (handlers.onStatus) handlers.onStatus("disconnected");
        scheduleRetry();
        return;
      }
      ws.onopen = () => {
        if (handlers.onStatus) handlers.onStatus("connected");
        if (handlers.onOpen) handlers.onOpen(ws);
      };
      ws.onmessage = (ev) => {
        let msg = null;
        try { msg = JSON.parse(ev.data); } catch (_) { return; }
        if (msg.type === "force_logout") {
          closedByUser = true;
          showToast(msg.reason || "账号已被禁用，会话已结束", "danger");
          setTimeout(() => { window.location.href = "/login"; }, 800);
          return;
        }
        if (handlers.onMessage) handlers.onMessage(msg);
      };
      ws.onclose = (ev) => {
        if (handlers.onStatus) handlers.onStatus("disconnected");
        if (ev.code === 4001 || ev.code === 4003) {
          closedByUser = true;
          showToast("会话已失效或账号已禁用，请重新登录", "danger");
          setTimeout(() => { window.location.href = "/login"; }, 800);
          return;
        }
        if (!closedByUser) scheduleRetry();
      };
      ws.onerror = () => {
        if (handlers.onStatus) handlers.onStatus("disconnected");
      };
    }

    function scheduleRetry() {
      if (retryTimer || closedByUser) return;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        open();
      }, 3000);
    }

    open();
    return {
      send(obj) {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(obj));
          return true;
        }
        return false;
      },
      close() {
        closedByUser = true;
        if (retryTimer) clearTimeout(retryTimer);
        if (ws) {
          try { ws.close(); } catch (_) {}
        }
      },
    };
  }

  async function doLogout() {
    try {
      await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" });
    } catch (_) {}
    window.location.href = "/login";
  }

  global.AppUtils = {
    escapeHtml,
    fmtTime,
    showToast,
    apiFetch,
    buildWsUrl,
    connectChannelWS,
    doLogout,
  };
})(window);
