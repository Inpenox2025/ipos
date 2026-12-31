const API_BASE = "/api";

const LOGIN_SQLI_PATTERNS = [
  /\bUNION\s+(?:ALL\s+)?(?:\/\*[\s\S]*?\*\/\s*)?SELECT\b/i,
  /;\s*(?:SELECT|INSERT|UPDATE|DELETE|DROP|TRUNCATE|ALTER|CREATE|GRANT|REVOKE|EXEC(?:UTE)?)\b/i,
  /(?:['"`]|\))\s*(?:OR|AND)\s+(?:['"`]?[A-Za-z0-9_]+['"`]?\s*(?:=|!=|<>|LIKE|ILIKE)\s*['"`]?[A-Za-z0-9_]+|TRUE\b|FALSE\b)/i
];

function hasSqlInjectionInput(val) {
  if (typeof val !== "string" || val.length < 3) return false;
  return LOGIN_SQLI_PATTERNS.some((re) => re.test(val));
}

document.addEventListener("input", (e) => {
  const el = e.target;
  if (!el || (el.tagName !== "INPUT" && el.tagName !== "TEXTAREA")) return;
  if (el.type === "password") return;
  el.setCustomValidity(hasSqlInjectionInput(el.value) ? "Unsafe SQL syntax blocked." : "");
}, true);

async function checkAuthAndRedirect() {
  const token = localStorage.getItem("ipos_token");
  if (!token) return;
  try {
    const user = JSON.parse(localStorage.getItem("ipos_user") || "null");
    if (user && user.role !== "superadmin") {
      const exp = parseInt(localStorage.getItem("ipos_session_expires_at") || "0", 10);
      if (exp && Date.now() >= exp) {
        localStorage.removeItem("ipos_token");
        localStorage.removeItem("ipos_user");
        localStorage.removeItem("ipos_session_expires_at");
        sessionStorage.setItem("ipos_session_expired", "Session expired due to 10 minutes of inactivity. Please sign in again.");
        return;
      }
    }
    const headers = {};
    if (token !== "__httponly__" && token !== "__cookie__") {
      headers.Authorization = `Bearer ${token}`;
    }
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const tId = ctrl ? setTimeout(() => ctrl.abort(), 5000) : null;
    const res = await fetch(`${API_BASE}/auth/me?menus_only=1`, {
      credentials: "same-origin",
      headers,
      ...(ctrl ? { signal: ctrl.signal } : {})
    });
    if (tId) clearTimeout(tId);
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      if (data && data.success) {
        window.location.replace("/admin/dashboard");
        return;
      }
    }
    if (res.status === 401 || res.status === 403) {
      localStorage.removeItem("ipos_token");
      localStorage.removeItem("ipos_user");
      localStorage.removeItem("ipos_session_expires_at");
    }
  } catch (_) {}
}
checkAuthAndRedirect();

(function showExpiryMsg() {
  const msg = sessionStorage.getItem("ipos_session_expired");
  if (msg) {
    sessionStorage.removeItem("ipos_session_expired");
    window.addEventListener("DOMContentLoaded", () => {
      const err = document.getElementById("errorMessage");
      if (err) {
        err.textContent = msg;
        err.style.color = "#f59e0b";
      }
    });
  }
})();

(function initTheme() {
  const btn = document.getElementById("themeToggleBtn");
  const saved = localStorage.getItem("ipos_theme") || "dark";
  function apply(t) {
    document.documentElement.setAttribute("data-theme", t);
    localStorage.setItem("ipos_theme", t);
    if (btn) btn.textContent = t === "dark" ? "☀️" : "🌙";
  }
  apply(saved);
  btn?.addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme") || "dark";
    apply(cur === "dark" ? "light" : "dark");
  });
})();

document.getElementById("togglePassword")?.addEventListener("click", function () {
  const inp = document.getElementById("password");
  const isPw = inp.type === "password";
  inp.type = isPw ? "text" : "password";
  this.textContent = isPw ? "🙈" : "👁️";
});

document.getElementById("loginForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const errEl = document.getElementById("errorMessage");
  const btn = document.getElementById("loginBtn");
  const username = document.getElementById("username").value.trim();
  const password = document.getElementById("password").value;

  errEl.textContent = "";
  errEl.style.color = "";
  btn.disabled = true;
  btn.textContent = "⏳ Signing in...";

  try {
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timeoutId = ctrl ? setTimeout(() => ctrl.abort(), 20000) : null;
    let res;
    try {
      res = await fetch(`${API_BASE}/auth/login`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-Erp-Session-Mode": "httponly"
        },
        body: JSON.stringify({ username, password }),
        ...(ctrl ? { signal: ctrl.signal } : {})
      });
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
    const rawText = await res.text();
    let data = {};
    try {
      data = rawText ? JSON.parse(rawText) : {};
    } catch (_) {
      data = { error: res.ok ? "Unexpected response from server." : `Server error (${res.status}). Please retry.` };
    }
    if (!res.ok || !data.success) throw new Error(data.error || `Login failed (HTTP ${res.status})`);

    localStorage.setItem("ipos_token", data.cookie_auth ? "__httponly__" : data.token || "__httponly__");
    localStorage.setItem("ipos_user", JSON.stringify(data.user));
    if (Array.isArray(data.restaurants)) {
      localStorage.setItem("ipos_restaurants", JSON.stringify(data.restaurants));
    }
    if (data.user && data.user.role !== "superadmin") {
      const sec = data.session_timeout_seconds || 600;
      localStorage.setItem("ipos_session_expires_at", String(Date.now() + sec * 1000));
    } else {
      localStorage.removeItem("ipos_session_expires_at");
    }
    window.location.replace("/admin/dashboard");
  } catch (err) {
    if (err && err.name === "AbortError") {
      errEl.textContent = "Login request timed out. Please check your connection and try again.";
    } else {
      errEl.textContent = err.message || "Login failed";
    }
  } finally {
    btn.disabled = false;
    btn.textContent = "Sign In to POS";
  }
});

// Forgot password flow
const loginForm = document.getElementById("loginForm");
const fpPanel = document.getElementById("forgotPasswordPanel");
document.getElementById("forgotPasswordLink")?.addEventListener("click", () => {
  loginForm.style.display = "none";
  fpPanel.style.display = "block";
});
document.getElementById("backToLoginLink")?.addEventListener("click", () => {
  fpPanel.style.display = "none";
  loginForm.style.display = "block";
});

document.getElementById("fpIdentifyForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const msgBox = document.getElementById("fpMessageBox");
  msgBox.textContent = "";
  const identifier = document.getElementById("fpIdentifier").value.trim();
  const email = document.getElementById("fpEmail").value.trim();
  try {
    const res = await fetch(`${API_BASE}/auth?action=forgot-password-init`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ identifier, email })
    });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error || "Failed");
    if (data.needs_email) {
      document.getElementById("fpEmailGroup").style.display = "block";
      return;
    }
    document.getElementById("fpIdentifyForm").style.display = "none";
    document.getElementById("fpResetForm").style.display = "block";
    document.getElementById("fpSentBanner").textContent = data.message;
  } catch (err) {
    msgBox.textContent = err.message;
  }
});

document.getElementById("fpResetForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const msgBox = document.getElementById("fpMessageBox");
  msgBox.textContent = "";
  try {
    const res = await fetch(`${API_BASE}/auth?action=forgot-password-reset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: document.getElementById("fpIdentifier").value.trim(),
        otp_code: document.getElementById("fpOtpCode").value.trim(),
        new_password: document.getElementById("fpNewPassword").value
      })
    });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error || "Reset failed");
    msgBox.style.color = "#10b981";
    msgBox.textContent = "✅ " + data.message;
  } catch (err) {
    msgBox.textContent = err.message;
  }
});

// First-time DB initialization
document.getElementById("initDbBtn")?.addEventListener("click", async () => {
  const box = document.getElementById("setupStatus");
  const btn = document.getElementById("initDbBtn");
  btn.disabled = true;
  box.style.display = "block";
  box.textContent = "⏳ Initializing PostgreSQL tables, Sree Akshaya Inn menu & tables...";
  try {
    const res = await fetch(`${API_BASE}/setup`, { method: "POST" });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error || "Setup failed");
    box.innerHTML = `✅ <strong>${data.message}</strong><br>
      Seeded <strong>${data.dishes_seeded}</strong> dishes, <strong>${data.tables_seeded}</strong> tables.<br>
      ${data.users_seeded ? `Default logins: <code>superadmin / Admin@123</code>, <code>akshaya_admin / Store@123</code>, <code>cashier1 / Cashier@123</code>, <code>waiter1 / Waiter@123</code>, <code>kitchen1 / Kitchen@123</code>` : ""}`;
  } catch (err) {
    box.textContent = "❌ " + err.message;
  } finally {
    btn.disabled = false;
  }
});
