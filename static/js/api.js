/* Shared API client + UI helpers for SeatSync. */
(function () {
  "use strict";

  const toastRoot = document.getElementById("toast-root");

  const TOAST_STYLES = {
    success: {
      wrap: "border-emerald-200 bg-emerald-50 text-emerald-800",
      icon: '<svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2.2"><path d="m5 13 4 4L19 7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    },
    error: {
      wrap: "border-rose-200 bg-rose-50 text-rose-800",
      icon: '<svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="9"/><path d="M12 8v5m0 3v.5" stroke-linecap="round"/></svg>',
    },
    warning: {
      wrap: "border-amber-200 bg-amber-50 text-amber-800",
      icon: '<svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 4 3.5 19h17L12 4Z" stroke-linejoin="round"/><path d="M12 9v4m0 3v.5" stroke-linecap="round"/></svg>',
    },
    info: {
      wrap: "border-black/10 bg-white text-ink/80",
      icon: '<svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8v.5" stroke-linecap="round"/></svg>',
    },
  };

  function toast(message, type = "info", duration = 4200) {
    if (!toastRoot) return;
    const style = TOAST_STYLES[type] || TOAST_STYLES.info;
    const node = document.createElement("div");
    node.className =
      "toast-in pointer-events-auto flex w-full max-w-md items-start gap-2.5 rounded-xl border px-4 py-3 text-[13px] shadow-lift " +
      style.wrap;
    node.setAttribute("role", type === "error" ? "alert" : "status");
    node.innerHTML =
      '<span class="mt-[1px] flex-none">' + style.icon + "</span>" +
      '<span class="min-w-0 flex-1 leading-snug" data-message></span>' +
      '<button type="button" class="ml-1 flex-none rounded-md p-0.5 opacity-50 transition hover:opacity-100" aria-label="Dismiss">' +
      '<svg viewBox="0 0 24 24" class="h-3.5 w-3.5" fill="none" stroke="currentColor" stroke-width="2"><path d="m6 6 12 12M18 6 6 18" stroke-linecap="round"/></svg>' +
      "</button>";
    node.querySelector("[data-message]").textContent = message;
    toastRoot.appendChild(node);

    let removed = false;
    const remove = () => {
      if (removed) return;
      removed = true;
      node.style.transition = "opacity 180ms ease, transform 180ms ease";
      node.style.opacity = "0";
      node.style.transform = "translateY(6px)";
      setTimeout(() => node.remove(), 200);
    };
    node.querySelector("button").addEventListener("click", remove);
    setTimeout(remove, duration);
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, (char) => {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char];
    });
  }

  const moneyFormatter = new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });

  function money(value) {
    return moneyFormatter.format(Number(value) || 0);
  }

  function parseLocalDate(value) {
    if (!value) return null;
    const date = new Date(String(value).replace(" ", "T"));
    return Number.isNaN(date.getTime()) ? null : date;
  }

  function parseDbTimestamp(value) {
    if (!value) return null;
    const raw = String(value);
    const date = raw.includes("T")
      ? new Date(raw)
      : new Date(raw.replace(" ", "T") + "Z");
    return Number.isNaN(date.getTime()) ? null : date;
  }

  function fmtEventDate(value) {
    const date = parseLocalDate(value);
    if (!date) return value || "—";
    const day = date.toLocaleDateString("en-IN", {
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric",
    });
    const time = date.toLocaleTimeString("en-IN", {
      hour: "numeric",
      minute: "2-digit",
    });
    return day + " · " + time;
  }

  function fmtTimestamp(value) {
    const date = parseDbTimestamp(value);
    if (!date) return value || "—";
    return date.toLocaleString("en-IN", {
      day: "numeric",
      month: "short",
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit",
    });
  }

  function initials(name) {
    const parts = String(name || "").trim().split(/\s+/).slice(0, 2);
    return parts.map((part) => part.charAt(0)).join("").toUpperCase() || "?";
  }

  async function request(path, options) {
    const opts = options || {};
    const fetchOptions = {
      method: opts.method || "GET",
      headers: { Accept: "application/json" },
      credentials: "same-origin",
    };
    if (opts.body !== undefined) {
      fetchOptions.headers["Content-Type"] = "application/json";
      fetchOptions.body = JSON.stringify(opts.body);
    }

    let response;
    try {
      response = await fetch(path, fetchOptions);
    } catch (error) {
      throw new Error("Cannot reach the server — is Flask running?");
    }

    const text = await response.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch (error) {
        data = null;
      }
    }

    if (!response.ok) {
      if (
        response.status === 401 &&
        !path.startsWith("/api/login") &&
        !path.startsWith("/api/register")
      ) {
        const next = encodeURIComponent(window.location.pathname + window.location.search);
        window.location.href = "/login?next=" + next;
        throw new Error("Your session expired. Redirecting to sign in…");
      }
      throw new Error(
        (data && (data.error || data.message)) || "Request failed (" + response.status + ")"
      );
    }

    return data || {};
  }

  const API = {
    get: (path) => request(path),
    post: (path, body) => request(path, { method: "POST", body }),
    put: (path, body) => request(path, { method: "PUT", body }),
    del: (path) => request(path, { method: "DELETE" }),
    request,
  };

  function confirmDialog(options) {
    const settings = Object.assign(
      {
        title: "Are you sure?",
        message: "",
        confirmText: "Confirm",
        cancelText: "Cancel",
        danger: false,
      },
      options || {}
    );

    return new Promise((resolve) => {
      const overlay = document.createElement("div");
      overlay.className =
        "fixed inset-0 z-[95] flex items-center justify-center bg-ink/45 p-4 backdrop-blur-sm";
      overlay.innerHTML =
        '<div role="dialog" aria-modal="true" aria-labelledby="confirmDialogTitle" ' +
        'class="toast-in w-full max-w-sm rounded-2xl border border-black/10 bg-white p-5 shadow-lift">' +
        '<h2 id="confirmDialogTitle" class="font-display text-lg font-semibold tracking-tight"></h2>' +
        '<p class="mt-1.5 text-[13px] leading-relaxed text-ink/55" data-message></p>' +
        '<div class="mt-5 flex justify-end gap-2">' +
        '<button type="button" class="btn-secondary btn-sm" data-cancel></button>' +
        '<button type="button" class="btn-sm ' +
        (settings.danger ? "btn-danger" : "btn-primary") +
        '" data-confirm></button>' +
        "</div></div>";
      overlay.querySelector("#confirmDialogTitle").textContent = settings.title;
      overlay.querySelector("[data-message]").textContent = settings.message;
      overlay.querySelector("[data-cancel]").textContent = settings.cancelText;
      overlay.querySelector("[data-confirm]").textContent = settings.confirmText;

      const close = (result) => {
        document.removeEventListener("keydown", onKey);
        overlay.remove();
        resolve(result);
      };
      const onKey = (event) => {
        if (event.key === "Escape") close(false);
      };

      overlay.querySelector("[data-cancel]").addEventListener("click", () => close(false));
      overlay.querySelector("[data-confirm]").addEventListener("click", () => close(true));
      overlay.addEventListener("click", (event) => {
        if (event.target === overlay) close(false);
      });
      document.addEventListener("keydown", onKey);
      document.body.appendChild(overlay);
      overlay.querySelector("[data-confirm]").focus();
    });
  }

  function debounce(fn, delay) {
    let timer = null;
    return function debounced() {
      const args = arguments;
      clearTimeout(timer);
      timer = setTimeout(() => fn.apply(this, args), delay);
    };
  }

  function setButtonLoading(button, loading, label) {
    if (!button) return;
    if (loading) {
      if (!button.dataset.originalHtml) button.dataset.originalHtml = button.innerHTML;
      button.disabled = true;
      button.innerHTML =
        '<svg viewBox="0 0 24 24" class="spin h-4 w-4" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12a9 9 0 1 1-6.2-8.56" stroke-linecap="round"/></svg>' +
        "<span>" + escapeHtml(label || "Working…") + "</span>";
    } else if (button.dataset.originalHtml) {
      button.innerHTML = button.dataset.originalHtml;
      delete button.dataset.originalHtml;
      button.disabled = false;
    }
  }

  function flashButton(button) {
    if (!button) return;
    const icon = button.querySelector("svg");
    if (icon) {
      icon.classList.add("spin");
      setTimeout(() => icon.classList.remove("spin"), 650);
    }
  }

  // ---- global navigation behaviours -------------------------------------

  const mobileMenu = document.getElementById("mobileMenu");
  const mobileMenuBtn = document.getElementById("mobileMenuBtn");
  if (mobileMenu && mobileMenuBtn) {
    mobileMenuBtn.addEventListener("click", () => {
      const open = mobileMenu.classList.toggle("hidden") === false;
      mobileMenuBtn.setAttribute("aria-expanded", String(open));
    });
  }

  document.querySelectorAll(".js-logout").forEach((button) => {
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await API.post("/api/logout", {});
      } catch (error) {
        /* The session may already be gone — continue to login anyway. */
      }
      window.location.href = "/login";
    });
  });

  window.UI = {
    toast,
    escapeHtml,
    money,
    fmtEventDate,
    fmtTimestamp,
    parseLocalDate,
    parseDbTimestamp,
    initials,
    confirm: confirmDialog,
    debounce,
    setButtonLoading,
    flashButton,
  };
  window.API = API;
})();
