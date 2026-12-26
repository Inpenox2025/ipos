// ═══════════════════════════════════════════════════
// SETTINGS & PROFILE MODULE — admin/modules/settings.js
// ═══════════════════════════════════════════════════

window.renderSettingsModule = async function (tabKey, container) {
  const tabs = [
    { key: "gen_settings", label: "My Profile", icon: "👤" },
    { key: "gen_security", label: "Security & Email OTP Reset", icon: "🔑" }
  ];
  const bar = window.renderModuleSubTabsBar(tabs, tabKey);
  if (!bar.activeKey) { container.innerHTML = bar.html; return; }

  container.innerHTML = `<div class="card" style="padding:0;overflow:hidden;">${bar.html}<div class="sub-content-area" id="setSubContent"></div></div>`;
  container.querySelectorAll(".sub-tab").forEach((b) => b.addEventListener("click", () => window.switchTab(b.dataset.tabkey)));

  const res = await fetch(`${API_BASE}/auth?action=get-profile`, { headers: authHeaders() });
  const data = await res.json();
  const u = data.user || window.currentUser || {};
  const sub = document.getElementById("setSubContent");

  if (bar.activeKey === "gen_security") {
    sub.innerHTML = `
      <h3 style="margin-bottom:12px;">🔑 Change Password</h3>
      <form id="chgPwForm" style="max-width:440px;">
        <div class="form-group"><label class="form-label">Current Password</label><input type="password" id="cpCur" class="form-input" required></div>
        <div class="form-group"><label class="form-label">New Password (min 6 chars)</label><input type="password" id="cpNew" class="form-input" required minlength="6"></div>
        <button type="submit" class="btn btn-primary">Update Password</button>
      </form>
      <hr style="border-color:var(--border);margin:20px 0;">
      <h4 style="margin-bottom:8px;">Or Reset via Email OTP</h4>
      <button type="button" class="btn btn-secondary" id="sendSelfOtpBtn">✉️ Send 6-Digit OTP to ${esc(u.email || "Profile Email")}</button>
    `;
    document.getElementById("chgPwForm").onsubmit = async (e) => {
      e.preventDefault();
      const r = await fetch(`${API_BASE}/auth/change-password`, {
        method: "POST", headers: authHeaders(),
        body: JSON.stringify({ current_password: document.getElementById("cpCur").value, new_password: document.getElementById("cpNew").value })
      });
      const d = await r.json();
      showToast(d.message || d.error, d.success ? "success" : "error");
    };
    document.getElementById("sendSelfOtpBtn").onclick = async () => {
      const r = await fetch(`${API_BASE}/auth?action=send-otp`, { method: "POST", headers: authHeaders() });
      const d = await r.json();
      showToast(d.message || d.error, d.success ? "success" : "error");
    };
    return;
  }

  sub.innerHTML = `
    <h3 style="margin-bottom:14px;">👤 Profile Information</h3>
    <form id="profForm" style="max-width:520px;">
      <div class="form-grid">
        <div class="form-group"><label class="form-label">Full Name *</label><input id="pfName" class="form-input" required value="${esc(u.full_name || "")}"></div>
        <div class="form-group"><label class="form-label">Username</label><input class="form-input" value="${esc(u.username || "")}" readonly></div>
        <div class="form-group"><label class="form-label">Email</label><input type="email" id="pfEmail" class="form-input" value="${esc(u.email || "")}"></div>
        <div class="form-group"><label class="form-label">Phone</label><input id="pfPhone" class="form-input" value="${esc(u.phone || "")}"></div>
        <div class="form-group"><label class="form-label">Role</label><input class="form-input" value="${esc(u.role || "")}" readonly></div>
        <div class="form-group"><label class="form-label">Restaurant</label><input class="form-input" value="${esc(u.restaurant_name || "All Restaurants")}" readonly></div>
      </div>
      <button type="submit" class="btn btn-primary" style="margin-top:8px;">💾 Save Profile</button>
    </form>
  `;
  document.getElementById("profForm").onsubmit = async (e) => {
    e.preventDefault();
    const r = await fetch(`${API_BASE}/auth?action=update-profile`, {
      method: "POST", headers: authHeaders(),
      body: JSON.stringify({ full_name: document.getElementById("pfName").value.trim(), email: document.getElementById("pfEmail").value.trim(), phone: document.getElementById("pfPhone").value.trim() })
    });
    const d = await r.json();
    showToast(d.message || d.error, d.success ? "success" : "error");
  };
};

window.registerModuleRoute(["gen_settings", "gen_security"], window.renderSettingsModule);
