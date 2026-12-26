// ═══════════════════════════════════════════════════
// NOTIFICATIONS CENTER — admin/modules/notifications.js
// ═══════════════════════════════════════════════════

window.renderNotificationsModule = async function (_tabKey, container) {
  container.innerHTML = `
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
        <h3>🔔 Alerts &amp; Live Order Notifications</h3>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-secondary btn-sm" id="ncMarkAllBtn">✓ Mark All Read</button>
          <button class="btn btn-outline btn-sm" id="ncClearReadBtn">🗑️ Clear Read</button>
        </div>
      </div>
      <div id="ncList">Loading notifications...</div>
    </div>
  `;

  async function load() {
    const res = await fetch(`${API_BASE}/notifications?action=poll&limit=50`, { headers: authHeaders() });
    const data = await res.json();
    const list = data.notifications || [];
    document.getElementById("ncList").innerHTML = list.map((n) => `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding:12px;border-bottom:1px solid var(--border);opacity:${n.is_read ? 0.65 : 1};">
        <div style="cursor:pointer;" class="ncOpen" data-route="${esc(n.target_route || "gen_notifications")}" data-id="${n.id}">
          <div style="font-weight:700;font-size:14px;">${esc(n.icon || "🔔")} ${esc(n.title)} <span class="badge badge-${n.priority === "critical" ? "danger" : n.priority === "high" ? "warning" : "info"}">${esc(n.priority)}</span></div>
          <div style="font-size:12.5px;color:var(--text3);margin-top:3px;">${esc(n.message)} • ${formatDateTime(n.created_at)}</div>
        </div>
        <button class="btn btn-xs btn-outline ncDismiss" data-id="${n.id}">Dismiss</button>
      </div>
    `).join("") || `<div style="padding:30px;text-align:center;color:var(--text3);">No notifications.</div>`;

    container.querySelectorAll(".ncOpen").forEach((el) => el.onclick = async () => {
      await fetch(`${API_BASE}/notifications?action=mark-read`, { method: "POST", headers: authHeaders(), body: JSON.stringify({ ids: [el.dataset.id] }) });
      if (el.dataset.route && el.dataset.route !== "gen_notifications") window.switchTab(el.dataset.route);
      else load();
    });
    container.querySelectorAll(".ncDismiss").forEach((b) => b.onclick = async () => {
      await fetch(`${API_BASE}/notifications?action=dismiss`, { method: "POST", headers: authHeaders(), body: JSON.stringify({ ids: [b.dataset.id] }) });
      load();
    });
  }

  document.getElementById("ncMarkAllBtn").onclick = async () => {
    await fetch(`${API_BASE}/notifications?action=mark-all-read`, { method: "POST", headers: authHeaders() });
    load();
  };
  document.getElementById("ncClearReadBtn").onclick = async () => {
    await fetch(`${API_BASE}/notifications?action=clear-read`, { method: "POST", headers: authHeaders() });
    load();
  };
  load();
};

window.registerModuleRoute(["gen_notifications"], window.renderNotificationsModule);
