// ═══════════════════════════════════════════════════
// SUPERADMIN MODULE — Executive Analytics, Multi-Restaurant CRUD,
// Role & User Menu Matrix, Users, Thermal Settings, Security & Audit
// ═══════════════════════════════════════════════════

window.renderSuperPanelModule = async function (tabKey, container) {
  if (tabKey === "sa_dashboard") return renderSuperDashboard(container);
  if (tabKey === "sa_login_logs") return renderSecurityLogsUI(container);
  if (tabKey === "sa_server_monitor") return renderServerMonitorUI(container);
  if (tabKey === "sa_audit_logs") return renderAuditLogsUI(container);

  const tabs = [
    { key: "sa_restaurants", label: "Manage Restaurants", icon: "🏪" },
    { key: "sa_menu_mapping", label: "Staff Access & Permissions", icon: "🔐" },
    { key: "sa_users", label: "Team Logins & Users", icon: "👤" },
    { key: "sa_controls", label: "Printer & Bill Settings", icon: "⚙️" }
  ];
  const bar = window.renderModuleSubTabsBar(tabs, tabKey);
  if (!bar.activeKey) { container.innerHTML = bar.html; return; }

  container.innerHTML = `<div class="card" style="padding:0;overflow:hidden;">${bar.html}<div class="sub-content-area" id="saSubContent"></div></div>`;
  container.querySelectorAll(".sub-tab").forEach((b) => b.addEventListener("click", () => window.switchTab(b.dataset.tabkey)));

  const sub = document.getElementById("saSubContent");
  if (bar.activeKey === "sa_menu_mapping") return renderMenuMappingUI(sub);
  if (bar.activeKey === "sa_users") return renderUsersUI(sub);
  if (bar.activeKey === "sa_controls") return renderSystemControlsUI(sub);
  return renderRestaurantsUI(sub);
};

window.registerModuleRoute(
  ["sa_dashboard", "sa_restaurants", "sa_menu_mapping", "sa_users", "sa_controls", "sa_login_logs", "sa_server_monitor", "sa_audit_logs"],
  window.renderSuperPanelModule
);

// 1. SUPERADMIN EXECUTIVE DASHBOARD
async function renderSuperDashboard(container) {
  const restId = window.getEffectiveRestaurantId();
  const firstDay = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, "0")}-01`;
  const endDay = today();

  container.innerHTML = `
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-bottom:16px;">
        <div>
          <h2 style="font-size:18px;font-weight:700;">📈 All Branches Overview</h2>
          <p style="font-size:12.5px;color:var(--text3);">Revenue, table occupancy, customer phone orders &amp; profit across all branches</p>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <input type="date" id="saStart" class="form-input" style="width:auto;" value="${firstDay}">
          <span>to</span>
          <input type="date" id="saEnd" class="form-input" style="width:auto;" value="${endDay}">
          <button class="btn btn-primary btn-sm" id="saApplyBtn">Apply</button>
          <button class="btn btn-secondary btn-xs" id="saTodayBtn">Today</button>
          <button class="btn btn-secondary btn-xs" id="saAllBtn">All Time</button>
        </div>
      </div>

      <div class="stats-grid" id="saStatsGrid">Loading...</div>

      <div class="erp-charts-grid">
        <div class="erp-chart-card">
          <div class="erp-chart-header">
            <div><div class="erp-chart-title">📊 Revenue vs Expenses Trend</div><div class="erp-chart-sub">Daily / Monthly performance</div></div>
            <div class="erp-chart-tabs">
              <button class="erp-chart-tab active" data-tm="bar">Bars</button>
              <button class="erp-chart-tab" data-tm="line">Line</button>
            </div>
          </div>
          <div id="saTrendChart"></div>
        </div>
        <div class="erp-chart-card">
          <div class="erp-chart-header">
            <div><div class="erp-chart-title">💳 Payment Modes Mix</div><div class="erp-chart-sub">Cash, UPI, Card &amp; Split</div></div>
          </div>
          <div id="saPayMixChart"></div>
        </div>
      </div>

      <h3 style="font-size:15px;font-weight:700;margin-bottom:10px;">🏪 Restaurant-wise Performance Breakdown</h3>
      <div class="table-container">
        <table class="data-table">
          <thead><tr><th>Restaurant</th><th>City</th><th>Revenue</th><th>Bills</th><th>Expenses</th><th>Tables Occupied</th><th>Net Contribution</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody id="saRestBreakdownBody"></tbody>
        </table>
      </div>
    </div>
  `;

  let chartMode = "bar";
  let lastData = null;

  function drawCharts() {
    if (!lastData || !window.ErpCharts) return;
    window.ErpCharts.renderCashflowTrendChart(document.getElementById("saTrendChart"), lastData.chart_series || [], { mode: chartMode });
    const palette = { cash: "#10b981", upi: "#6366f1", card: "#f59e0b", split: "#ec4899" };
    const segs = (lastData.payment_mix || []).map((p) => ({
      label: String(p.mode || "cash").toUpperCase(),
      value: Number(p.total || 0),
      color: palette[p.mode] || "#06b6d4"
    }));
    window.ErpCharts.renderMixDonutChart(document.getElementById("saPayMixChart"), segs, {
      centerLabel: "Revenue",
      centerValue: window.ErpCharts.formatCompactINR(lastData.stats?.total_revenue || 0)
    });
  }

  async function load() {
    const sDate = document.getElementById("saStart").value;
    const eDate = document.getElementById("saEnd").value;
    const res = await fetch(`${API_BASE}/super?action=dashboard-stats&restaurant_id=${restId}&start_date=${sDate}&end_date=${eDate}`, { headers: authHeaders() });
    const data = await res.json();
    if (!data.success) return showToast(data.error || "Failed", "error");
    lastData = data;
    const s = data.stats || {};
    document.getElementById("saStatsGrid").innerHTML = `
      <div class="stat-card"><div class="stat-icon">💰</div><div><div class="stat-value">${formatCurrency(s.total_revenue)}</div><div class="stat-label">Total Revenue (${s.total_bills} bills)</div></div></div>
      <div class="stat-card"><div class="stat-icon">🏪</div><div><div class="stat-value">${s.active_restaurants} / ${s.total_restaurants}</div><div class="stat-label">Active Restaurants</div></div></div>
      <div class="stat-card"><div class="stat-icon">🪑</div><div><div class="stat-value">${s.occupied_tables} / ${s.total_tables}</div><div class="stat-label">Tables Occupied Now</div></div></div>
      <div class="stat-card"><div class="stat-icon">📲</div><div><div class="stat-value">${s.qr_orders} (${s.pending_qr_reviews} pending)</div><div class="stat-label">QR Table Orders</div></div></div>
      <div class="stat-card"><div class="stat-icon">🧾</div><div><div class="stat-value">${formatCurrency(s.avg_ticket)}</div><div class="stat-label">Average Bill Value</div></div></div>
      <div class="stat-card"><div class="stat-icon">💸</div><div><div class="stat-value">${formatCurrency(s.total_expenses)}</div><div class="stat-label">Expenses</div></div></div>
      <div class="stat-card"><div class="stat-icon">📈</div><div><div class="stat-value" style="color:${s.net_profit >= 0 ? "var(--success)" : "var(--danger)"};">${formatCurrency(s.net_profit)}</div><div class="stat-label">Net Profit</div></div></div>
    `;
    drawCharts();
    const tb = document.getElementById("saRestBreakdownBody");
    tb.innerHTML = (data.restaurant_breakdown || []).map((r) => {
      const net = Number(r.revenue || 0) - Number(r.expenses || 0);
      return `
        <tr>
          <td><strong>${esc(r.name)}</strong></td>
          <td>${esc(r.city || "—")}</td>
          <td style="color:var(--success);font-weight:700;">${formatCurrency(r.revenue)}</td>
          <td>${r.bill_count}</td>
          <td style="color:var(--danger);">${formatCurrency(r.expenses)}</td>
          <td>${r.occupied_tables} / ${r.total_tables}</td>
          <td style="font-weight:700;color:${net >= 0 ? "var(--success)" : "var(--danger)"};">${formatCurrency(net)}</td>
          <td><span class="badge ${r.is_active ? "badge-success" : "badge-danger"}">${r.is_active ? "Active" : "Paused"}</span></td>
          <td><button type="button" class="btn btn-xs btn-secondary goEditRestBtn">✏️ Manage</button></td>
        </tr>
      `;
    }).join("") || `<tr><td colspan="9" style="text-align:center;">No restaurants yet.</td></tr>`;
    tb.querySelectorAll(".goEditRestBtn").forEach((b) => b.onclick = () => window.switchTab("sa_restaurants"));
  }

  container.querySelectorAll("[data-tm]").forEach((b) => b.addEventListener("click", () => {
    chartMode = b.dataset.tm;
    container.querySelectorAll("[data-tm]").forEach((x) => x.classList.toggle("active", x === b));
    drawCharts();
  }));
  on("saApplyBtn", "click", load);
  on("saTodayBtn", "click", () => { document.getElementById("saStart").value = today(); document.getElementById("saEnd").value = today(); load(); });
  on("saAllBtn", "click", () => { document.getElementById("saStart").value = "1970-01-01"; document.getElementById("saEnd").value = "2099-12-31"; load(); });
  load();
}

// 2. RESTAURANTS CRUD
async function renderRestaurantsUI(sub) {
  sub.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;flex-wrap:wrap;gap:10px;">
      <div>
        <h3 style="font-size:16px;font-weight:700;">🏪 Manage All Restaurants &amp; Branches</h3>
        <p style="font-size:12.5px;color:var(--text3);">Each restaurant has independent floors, menu showcase, QR tables &amp; role menu controls.</p>
      </div>
      <button class="btn btn-primary" id="addRestBtn">+ Add Restaurant</button>
    </div>
    <div class="table-container">
      <table class="data-table">
        <thead><tr><th>ID</th><th>Restaurant</th><th>City</th><th>Phone</th><th>UPI ID</th><th>KOT Width</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody id="restTableBody"></tbody>
      </table>
    </div>
    <div class="pagination-bar"><div id="restInfo"></div><div class="pagination-buttons" id="restPagination"></div></div>
  `;

  let listCache = [];
  const pager = window.createServerPagedTable({
    pageSize: 10,
    tbody: "restTableBody",
    paginationContainer: "restPagination",
    infoContainer: "restInfo",
    fetchPage: async (page, limit, signal) => {
      const r = await fetch(`${API_BASE}/super?action=restaurants-list&page=${page}&limit=${limit}`, { headers: authHeaders(), signal });
      const d = await r.json();
      return { items: d.restaurants || [], total: d.pagination?.total ?? (d.restaurants || []).length };
    },
    renderRow: (r) => `
      <tr>
        <td>#${r.id}</td>
        <td>
          <strong>${esc(r.name)}</strong>
          <div style="font-size:11px;color:var(--text3);">Showcase: <code>/?r=${esc(r.slug)}</code></div>
        </td>
        <td>${esc(r.city || "—")}</td>
        <td>${esc(r.phone || "—")}</td>
        <td><code>${esc(r.upi_id || "—")}</code></td>
        <td><span class="badge badge-info">${esc(r.kot_printer_width || "80mm")}</span></td>
        <td><span class="badge ${r.is_active ? "badge-success" : "badge-danger"}">${r.is_active ? "Active" : "Inactive"}</span></td>
        <td>
          <button class="btn btn-xs btn-secondary editRestBtn" data-id="${r.id}">✏️ Edit</button>
          <button class="btn btn-xs btn-outline toggleRestBtn" data-id="${r.id}" data-act="${!r.is_active}">${r.is_active ? "Pause" : "Activate"}</button>
        </td>
      </tr>
    `,
    onRender: (items) => {
      listCache = items;
      sub.querySelectorAll(".editRestBtn").forEach((b) => b.addEventListener("click", () => openRestModal(listCache.find((x) => x.id == b.dataset.id))));
      sub.querySelectorAll(".toggleRestBtn").forEach((b) => b.addEventListener("click", async () => {
        await fetch(`${API_BASE}/super?action=restaurant-toggle-active`, {
          method: "POST", headers: authHeaders(), body: JSON.stringify({ id: b.dataset.id, is_active: b.dataset.act === "true" })
        });
        pager.reload();
      }));
    }
  });

  function openRestModal(r = null) {
    const ov = document.createElement("div");
    ov.className = "modal-overlay";
    let compressedLogo = undefined;
    ov.innerHTML = `
      <div class="modal-box" style="max-width:640px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
          <h3>${r ? `✏️ Edit ${esc(r.name)}` : "🏪 Create New Restaurant"}</h3>
          <button type="button" class="btn btn-xs btn-outline closeM">&times;</button>
        </div>
        <form id="restForm">
          <div class="form-grid">
            <div class="form-group"><label class="form-label">Restaurant Name *</label><input id="rfName" class="form-input" required value="${esc(r?.name || "")}"></div>
            <div class="form-group"><label class="form-label">URL Slug</label><input id="rfSlug" class="form-input" value="${esc(r?.slug || "")}" placeholder="auto-from-name"></div>
            <div class="form-group"><label class="form-label">Phone</label><input id="rfPhone" class="form-input" value="${esc(r?.phone || "")}"></div>
            <div class="form-group"><label class="form-label">City</label><input id="rfCity" class="form-input" value="${esc(r?.city || "")}"></div>
            <div class="form-group"><label class="form-label">GSTIN</label><input id="rfGstin" class="form-input" value="${esc(r?.gstin || "")}"></div>
            <div class="form-group"><label class="form-label">UPI ID (for Bill QR)</label><input id="rfUpi" class="form-input" value="${esc(r?.upi_id || "")}" placeholder="restaurant@upi"></div>
            <div class="form-group"><label class="form-label">Default GST %</label><input type="number" step="0.5" id="rfGst" class="form-input" value="${r?.gst_rate_default ?? 5}"></div>
            <div class="form-group"><label class="form-label">KOT Thermal Paper</label>
              <select id="rfKotW" class="form-select"><option value="80mm" ${r?.kot_printer_width !== "58mm" ? "selected" : ""}>80mm Thermal</option><option value="58mm" ${r?.kot_printer_width === "58mm" ? "selected" : ""}>58mm Thermal</option></select>
            </div>
          </div>
          <div class="form-group"><label class="form-label">Address</label><input id="rfAddr" class="form-input" value="${esc(r?.address || "")}"></div>
          <div class="form-group"><label class="form-label">Tagline / Prep SLA Note</label><input id="rfTag" class="form-input" value="${esc(r?.tagline || "Every Order Takes 15mins")}"></div>
          <div class="form-group"><label class="form-label">Restaurant Logo (Lossless-compressed in DB)</label>
            <input type="file" id="rfLogoFile" accept="image/*" class="form-input">
            <div id="rfLogoStat" style="font-size:11.5px;color:var(--success);margin-top:4px;"></div>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-secondary closeM">Cancel</button>
            <button type="submit" class="btn btn-primary">💾 Save Restaurant</button>
          </div>
        </form>
      </div>
    `;
    document.body.appendChild(ov);
    ov.querySelectorAll(".closeM").forEach((x) => x.addEventListener("click", () => ov.remove()));
    ov.querySelector("#rfLogoFile").addEventListener("change", async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      const comp = await window.compressImageForDb(f, { maxDim: 512, quality: 0.9 });
      compressedLogo = comp.dataUrl;
      ov.querySelector("#rfLogoStat").textContent = `Compressed ${(comp.originalBytes / 1024).toFixed(1)}KB → ${(comp.bytes / 1024).toFixed(1)}KB (${comp.savedPct}% saved)`;
    });
    ov.querySelector("#restForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const payload = {
        id: r?.id,
        name: ov.querySelector("#rfName").value.trim(),
        slug: ov.querySelector("#rfSlug").value.trim(),
        phone: ov.querySelector("#rfPhone").value.trim(),
        city: ov.querySelector("#rfCity").value.trim(),
        gstin: ov.querySelector("#rfGstin").value.trim(),
        upi_id: ov.querySelector("#rfUpi").value.trim(),
        gst_rate_default: ov.querySelector("#rfGst").value,
        kot_printer_width: ov.querySelector("#rfKotW").value,
        address: ov.querySelector("#rfAddr").value.trim(),
        tagline: ov.querySelector("#rfTag").value.trim(),
        ...(compressedLogo !== undefined ? { logo_data: compressedLogo } : {})
      };
      const act = r ? `restaurant-update&id=${r.id}` : "restaurant-create";
      const res = await fetch(`${API_BASE}/super?action=${act}`, { method: "POST", headers: authHeaders(), body: JSON.stringify(payload) });
      const data = await res.json();
      if (data.success) {
        showToast(data.message, "success");
        ov.remove();
        pager.reload();
      } else showToast(data.error || "Failed", "error");
    });
  }

  on("addRestBtn", "click", () => openRestModal(null));
  pager.reload(1);
}

// 3. ROLES & MENU PERMISSIONS MATRIX (SUPERADMIN CONTROLLED)
async function renderMenuMappingUI(sub) {
  sub.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-bottom:14px;">
      <div>
        <h3 style="font-size:16px;font-weight:700;">🔐 Role &amp; Individual User Menu Control</h3>
        <p style="font-size:12.5px;color:var(--text3);">Control exact sidebar menus visible to Store Admin, Cashier, Waiter, Kitchen, Inventory &amp; Accountant.</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
        <select id="mxScope" class="form-select" style="width:auto;">
          <option value="role">Role Defaults</option>
          <option value="user">Specific User Override</option>
        </select>
        <select id="mxRest" class="form-select" style="width:auto;"></select>
        <select id="mxRole" class="form-select" style="width:auto;">
          <option value="storeadmin">Store Admin</option>
          <option value="cashier">Cashier</option>
          <option value="waiter">Waiter</option>
          <option value="kitchen">Kitchen / Chef</option>
          <option value="inventory">Inventory Manager</option>
          <option value="accountant">Accountant</option>
        </select>
        <select id="mxUser" class="form-select" style="width:auto;display:none;"></select>
        <button class="btn btn-primary" id="mxSaveBtn">💾 Save Permissions</button>
        <button class="btn btn-outline" id="mxResetBtn" style="display:none;">🔄 Reset User Override</button>
      </div>
    </div>
    <div id="mxGrid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,260px),1fr));gap:14px;">Loading...</div>
  `;

  const restSel = document.getElementById("mxRest");
  const scopeSel = document.getElementById("mxScope");
  const roleSel = document.getElementById("mxRole");
  const userSel = document.getElementById("mxUser");
  const resetBtn = document.getElementById("mxResetBtn");

  const rListRes = await fetch(`${API_BASE}/super?action=restaurants-list`, { headers: authHeaders() });
  const rListData = await rListRes.json();
  const rests = rListData.restaurants || window.currentRestaurants || [];
  restSel.innerHTML = rests.map((r) => `<option value="${r.id}">${esc(r.name)}</option>`).join("");

  async function loadUsersForRest() {
    const res = await fetch(`${API_BASE}/super?action=users-list&restaurant_id=${restSel.value}`, { headers: authHeaders() });
    const d = await res.json();
    const list = (d.users || []).filter((u) => u.role !== "superadmin");
    userSel.innerHTML = list.map((u) => `<option value="${u.id}">${esc(u.username)} (${esc(u.role)})</option>`).join("") || `<option value="">No staff users</option>`;
  }

  async function loadMatrix() {
    const isUser = scopeSel.value === "user";
    roleSel.style.display = isUser ? "none" : "inline-block";
    userSel.style.display = isUser ? "inline-block" : "none";

    const [catRes, mapRes] = await Promise.all([
      fetch(`${API_BASE}/super?action=menu-categories-list`, { headers: authHeaders() }),
      isUser && userSel.value
        ? fetch(`${API_BASE}/super?action=get-user-menu-mapping&user_id=${userSel.value}`, { headers: authHeaders() })
        : fetch(`${API_BASE}/super?action=get-role-menu-mapping&restaurant_id=${restSel.value}&role_name=${roleSel.value}`, { headers: authHeaders() })
    ]);
    const catData = await catRes.json();
    const mapData = await mapRes.json();
    const activeSet = new Set(mapData.mapped_keys || []);
    resetBtn.style.display = isUser && mapData.is_custom ? "inline-flex" : "none";

    document.getElementById("mxGrid").innerHTML = (catData.categories || []).map((c) => `
      <div class="role-matrix-card">
        <div class="role-matrix-header">
          <strong>${esc(c.icon || "")} ${esc(c.category_label)}</strong>
          <label style="font-size:11.5px;cursor:pointer;"><input type="checkbox" class="mxCatChk" ${c.menus.every((m) => activeSet.has(m.menu_key)) ? "checked" : ""}> All</label>
        </div>
        ${c.menus.map((m) => `
          <label style="display:flex;align-items:center;gap:8px;padding:4px 0;font-size:13px;cursor:pointer;">
            <input type="checkbox" class="mxMenuChk" value="${esc(m.menu_key)}" ${activeSet.has(m.menu_key) ? "checked" : ""}>
            <span>${esc(m.icon || "")} ${esc(m.menu_label)}</span>
          </label>
        `).join("")}
      </div>
    `).join("");

    document.querySelectorAll(".mxCatChk").forEach((chk) => {
      chk.addEventListener("change", () => {
        chk.closest(".role-matrix-card").querySelectorAll(".mxMenuChk").forEach((m) => { m.checked = chk.checked; });
      });
    });
  }

  scopeSel.onchange = async () => { if (scopeSel.value === "user") await loadUsersForRest(); loadMatrix(); };
  restSel.onchange = async () => { if (scopeSel.value === "user") await loadUsersForRest(); loadMatrix(); };
  roleSel.onchange = loadMatrix;
  userSel.onchange = loadMatrix;

  document.getElementById("mxSaveBtn").onclick = async () => {
    const keys = Array.from(document.querySelectorAll(".mxMenuChk:checked")).map((c) => c.value);
    const isUser = scopeSel.value === "user";
    const url = isUser ? `${API_BASE}/super?action=save-user-menu-mapping` : `${API_BASE}/super?action=save-role-menu-mapping`;
    const body = isUser
      ? { user_id: userSel.value, menu_keys: keys }
      : { restaurant_id: restSel.value, role_name: roleSel.value, menu_keys: keys };
    const res = await fetch(url, { method: "POST", headers: authHeaders(), body: JSON.stringify(body) });
    const d = await res.json();
    if (d.success) showToast(d.message, "success");
    else showToast(d.error || "Save failed", "error");
    loadMatrix();
  };

  resetBtn.onclick = async () => {
    const res = await fetch(`${API_BASE}/super?action=reset-user-menu-mapping`, {
      method: "POST", headers: authHeaders(), body: JSON.stringify({ user_id: userSel.value })
    });
    const d = await res.json();
    if (d.success) { showToast(d.message, "success"); loadMatrix(); }
  };

  loadMatrix();
}

// 4. USER ACCOUNTS CRUD
async function renderUsersUI(sub) {
  sub.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
      <h3 style="font-size:16px;font-weight:700;">👤 User Accounts Across Restaurants</h3>
      <button class="btn btn-primary" id="addUserBtn">+ Create User</button>
    </div>
    <div class="table-container">
      <table class="data-table">
        <thead><tr><th>Username</th><th>Full Name</th><th>Role</th><th>Restaurant</th><th>Email / Phone</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody id="saUsersBody"></tbody>
      </table>
    </div>
  `;

  async function load() {
    const [uRes, rRes] = await Promise.all([
      fetch(`${API_BASE}/super?action=users-list`, { headers: authHeaders() }),
      fetch(`${API_BASE}/super?action=restaurants-list`, { headers: authHeaders() })
    ]);
    const uData = await uRes.json();
    const rData = await rRes.json();
    const rests = rData.restaurants || [];
    const users = uData.users || [];

    document.getElementById("saUsersBody").innerHTML = users.map((u) => `
      <tr>
        <td><strong>${esc(u.username)}</strong></td>
        <td>${esc(u.full_name || "—")}</td>
        <td><span class="badge badge-purple">${esc(u.role)}</span></td>
        <td>${esc(u.restaurant_name || "All Restaurants (Superadmin)")}</td>
        <td>${esc(u.email || "—")}<br><small style="color:var(--text3);">${esc(u.phone || "")}</small></td>
        <td><span class="badge ${u.is_active ? "badge-success" : "badge-danger"}">${u.is_active ? "Active" : "Disabled"}</span></td>
        <td>
          <div style="display:flex;gap:5px;flex-wrap:wrap;">
            <button class="btn btn-xs btn-secondary editUserBtn" data-id="${u.id}">✏️ Edit</button>
            <button class="btn btn-xs btn-outline resetPwBtn" data-id="${u.id}">🔑 Reset PW</button>
            ${u.role !== "superadmin" ? `<button class="btn btn-xs btn-outline toggleUBtn" data-id="${u.id}" data-act="${!u.is_active}">${u.is_active ? "Disable" : "Enable"}</button>` : ""}
          </div>
        </td>
      </tr>
    `).join("");

    sub.querySelectorAll(".editUserBtn").forEach((b) => b.addEventListener("click", () => {
      const u = users.find((x) => x.id == b.dataset.id);
      if (!u) return;
      const ov = document.createElement("div");
      ov.className = "modal-overlay";
      ov.innerHTML = `<div class="modal-box">
        <div style="display:flex;justify-content:space-between;align-items:center;"><h3>✏️ Edit User: ${esc(u.username)}</h3><button type="button" class="btn btn-xs btn-outline closeM">&times;</button></div>
        <form id="edUserForm" style="margin-top:12px;">
          <div class="form-grid">
            <div class="form-group"><label class="form-label">Full Name *</label><input id="euName" class="form-input" required value="${esc(u.full_name || "")}"></div>
            <div class="form-group"><label class="form-label">Role *</label>
              <select id="euRole" class="form-select">
                ${["superadmin", "storeadmin", "cashier", "waiter", "kitchen", "inventory", "accountant"].map((rl) => `<option value="${rl}" ${String(u.role) === rl ? "selected" : ""}>${rl}</option>`).join("")}
              </select>
            </div>
            <div class="form-group"><label class="form-label">Restaurant</label>
              <select id="euRest" class="form-select">
                <option value="">All Restaurants (Superadmin)</option>
                ${rests.map((r) => `<option value="${r.id}" ${Number(u.restaurant_id) === Number(r.id) ? "selected" : ""}>${esc(r.name)}</option>`).join("")}
              </select>
            </div>
            <div class="form-group"><label class="form-label">Phone</label><input id="euPhone" class="form-input" value="${esc(u.phone || "")}"></div>
            <div class="form-group" style="grid-column:1/-1;"><label class="form-label">Email</label><input type="email" id="euEmail" class="form-input" value="${esc(u.email || "")}"></div>
          </div>
          <div class="modal-footer"><button type="button" class="btn btn-secondary closeM">Cancel</button><button type="submit" class="btn btn-primary">💾 Update User</button></div>
        </form></div>`;
      document.body.appendChild(ov);
      ov.querySelectorAll(".closeM").forEach((x) => x.onclick = () => ov.remove());
      ov.querySelector("#edUserForm").onsubmit = async (e) => {
        e.preventDefault();
        const res = await fetch(`${API_BASE}/super?action=user-update`, {
          method: "POST", headers: authHeaders(),
          body: JSON.stringify({
            id: u.id,
            full_name: ov.querySelector("#euName").value.trim(),
            role: ov.querySelector("#euRole").value,
            restaurant_id: ov.querySelector("#euRest").value || null,
            phone: ov.querySelector("#euPhone").value.trim() || null,
            email: ov.querySelector("#euEmail").value.trim() || null
          })
        });
        const d = await res.json();
        showToast(d.message || d.error, d.success ? "success" : "error");
        ov.remove(); load();
      };
    }));

    sub.querySelectorAll(".resetPwBtn").forEach((b) => b.addEventListener("click", () => {
      const ov = document.createElement("div");
      ov.className = "modal-overlay";
      ov.innerHTML = `<div class="modal-box" style="max-width:400px;">
        <div style="display:flex;justify-content:space-between;align-items:center;"><h3>🔑 Reset Password</h3><button type="button" class="btn btn-xs btn-outline closeM">&times;</button></div>
        <form id="rpForm" style="margin-top:10px;">
          <div class="form-group"><label class="form-label">New Password * (min 6 chars)</label><input type="password" id="rpPass" class="form-input" required minlength="6"></div>
          <div class="modal-footer"><button type="button" class="btn btn-secondary closeM">Cancel</button><button type="submit" class="btn btn-primary">Reset Password</button></div>
        </form></div>`;
      document.body.appendChild(ov);
      ov.querySelectorAll(".closeM").forEach((x) => x.onclick = () => ov.remove());
      ov.querySelector("#rpForm").onsubmit = async (e) => {
        e.preventDefault();
        const res = await fetch(`${API_BASE}/super?action=user-reset-password`, {
          method: "POST", headers: authHeaders(), body: JSON.stringify({ id: b.dataset.id, new_password: ov.querySelector("#rpPass").value })
        });
        const d = await res.json();
        showToast(d.message || d.error, d.success ? "success" : "error");
        ov.remove();
      };
    }));

    sub.querySelectorAll(".toggleUBtn").forEach((b) => b.addEventListener("click", async () => {
      await fetch(`${API_BASE}/super?action=user-toggle-active`, {
        method: "POST", headers: authHeaders(), body: JSON.stringify({ id: b.dataset.id, is_active: b.dataset.act === "true" })
      });
      load();
    }));

    on("addUserBtn", "click", () => {
      const ov = document.createElement("div");
      ov.className = "modal-overlay";
      ov.innerHTML = `
        <div class="modal-box">
          <h3>👤 Create Staff / Admin Account</h3>
          <form id="newUserForm" style="margin-top:12px;">
            <div class="form-grid">
              <div class="form-group"><label class="form-label">Username *</label><input id="nuUser" class="form-input" required></div>
              <div class="form-group"><label class="form-label">Password *</label><input type="password" id="nuPass" class="form-input" required minlength="6"></div>
              <div class="form-group"><label class="form-label">Full Name *</label><input id="nuName" class="form-input" required></div>
              <div class="form-group"><label class="form-label">Role *</label>
                <select id="nuRole" class="form-select">
                  <option value="storeadmin">Store Admin</option>
                  <option value="cashier">Cashier</option>
                  <option value="waiter">Waiter</option>
                  <option value="kitchen">Kitchen / Chef</option>
                  <option value="inventory">Inventory Manager</option>
                  <option value="accountant">Accountant</option>
                  <option value="superadmin">Superadmin</option>
                </select>
              </div>
              <div class="form-group"><label class="form-label">Restaurant</label>
                <select id="nuRest" class="form-select">${rests.map((r) => `<option value="${r.id}">${esc(r.name)}</option>`).join("")}</select>
              </div>
              <div class="form-group"><label class="form-label">Email</label><input type="email" id="nuEmail" class="form-input"></div>
            </div>
            <div class="modal-footer">
              <button type="button" class="btn btn-secondary closeM">Cancel</button>
              <button type="submit" class="btn btn-primary">Create Account</button>
            </div>
          </form>
        </div>
      `;
      document.body.appendChild(ov);
      ov.querySelector(".closeM").onclick = () => ov.remove();
      ov.querySelector("#newUserForm").onsubmit = async (e) => {
        e.preventDefault();
        const res = await fetch(`${API_BASE}/super?action=user-create`, {
          method: "POST", headers: authHeaders(),
          body: JSON.stringify({
            username: ov.querySelector("#nuUser").value.trim(),
            password: ov.querySelector("#nuPass").value,
            full_name: ov.querySelector("#nuName").value.trim(),
            role: ov.querySelector("#nuRole").value,
            restaurant_id: ov.querySelector("#nuRest").value,
            email: ov.querySelector("#nuEmail").value.trim()
          })
        });
        const d = await res.json();
        if (d.success) { showToast("User created", "success"); ov.remove(); load(); }
        else showToast(d.error || "Failed", "error");
      };
    });
  }
  load();
}

// 5. THERMAL & SYSTEM CONTROLS
async function renderSystemControlsUI(sub) {
  const restId = window.getEffectiveRestaurantId() === "all" ? 1 : window.getEffectiveRestaurantId();
  const res = await fetch(`${API_BASE}/super?action=system-settings-get&restaurant_id=${restId}`, { headers: authHeaders() });
  const data = await res.json();
  const s = data.settings || {};

  sub.innerHTML = `
    <h3 style="font-size:16px;font-weight:700;margin-bottom:14px;">⚙️ Thermal Printer &amp; Store Operational Controls (${esc(s.name || "Restaurant")})</h3>
    <form id="sysCtrlForm" class="form-grid" style="max-width:720px;">
      <div class="form-group"><label class="form-label">KOT Thermal Printer Paper Width</label>
        <select id="scKotW" class="form-select"><option value="80mm" ${s.kot_printer_width !== "58mm" ? "selected" : ""}>80mm Standard Thermal</option><option value="58mm" ${s.kot_printer_width === "58mm" ? "selected" : ""}>58mm Compact Thermal</option></select>
      </div>
      <div class="form-group"><label class="form-label">Default GST Rate (%)</label><input type="number" step="0.5" id="scGst" class="form-input" value="${s.gst_rate_default ?? 5}"></div>
      <div class="form-group"><label class="form-label">Service Charge (%)</label><input type="number" step="0.5" id="scSvc" class="form-input" value="${s.service_charge_pct ?? 0}"></div>
      <div class="form-group"><label class="form-label">Kitchen Prep SLA (Minutes)</label><input type="number" id="scSla" class="form-input" value="${s.prep_sla_minutes ?? 15}"></div>
      <div class="form-group"><label class="form-label">UPI ID for Receipt QR</label><input id="scUpi" class="form-input" value="${esc(s.upi_id || "")}"></div>
      <div class="form-group"><label class="form-label">Flags</label>
        <label style="font-size:13px;"><input type="checkbox" id="scQrEn" ${s.qr_self_order_enabled !== false ? "checked" : ""}> Enable QR Self-Ordering</label>
        <label style="font-size:13px;"><input type="checkbox" id="scBkEn" ${s.online_booking_enabled !== false ? "checked" : ""}> Enable Online Table Booking</label>
      </div>
      <div style="grid-column:1 / -1;display:flex;gap:10px;flex-wrap:wrap;margin-top:6px;">
        <button type="submit" class="btn btn-primary">💾 Save Controls</button>
        <button type="button" class="btn btn-secondary" id="connectThermalBtn">🖨️ Connect USB/Serial Thermal Printer</button>
        <button type="button" class="btn btn-warning" id="scOpenLoyaltyBtn">🎁 Loyalty Stamps &amp; Reward</button>
      </div>
    </form>
  `;
  document.getElementById("connectThermalBtn").onclick = () => window.ThermalPrinter.connectSerial();
  document.getElementById("scOpenLoyaltyBtn").onclick = () => {
    if (typeof window.openLoyaltyConfigModal === "function") {
      window.openLoyaltyConfigModal(restId);
    } else {
      window.location.hash = "hr_customers";
      showToast("Open Customer Directory -> Reward & Stamps Rules", "info");
    }
  };
  document.getElementById("sysCtrlForm").onsubmit = async (e) => {
    e.preventDefault();
    const r = await fetch(`${API_BASE}/super?action=system-settings-save`, {
      method: "POST", headers: authHeaders(),
      body: JSON.stringify({
        restaurant_id: restId,
        kot_printer_width: document.getElementById("scKotW").value,
        gst_rate_default: document.getElementById("scGst").value,
        service_charge_pct: document.getElementById("scSvc").value,
        prep_sla_minutes: document.getElementById("scSla").value,
        upi_id: document.getElementById("scUpi").value.trim(),
        qr_self_order_enabled: document.getElementById("scQrEn").checked,
        online_booking_enabled: document.getElementById("scBkEn").checked
      })
    });
    const d = await r.json();
    showToast(d.message || d.error, d.success ? "success" : "error");
  };
}

// 6. SECURITY LOGS, SERVER MONITOR & AUDIT LOGS
async function renderSecurityLogsUI(container) {
  const [sumRes, logsRes, blkRes] = await Promise.all([
    fetch(`${API_BASE}/super?action=security-logs-summary`, { headers: authHeaders() }),
    fetch(`${API_BASE}/super?action=security-logs-list`, { headers: authHeaders() }),
    fetch(`${API_BASE}/super?action=security-blocked-list`, { headers: authHeaders() })
  ]);
  const sum = (await sumRes.json()).stats || {};
  const logs = (await logsRes.json()).logs || [];
  const blocks = (await blkRes.json()).blocks || [];

  container.innerHTML = `
    <div class="card">
      <h2 style="font-size:18px;font-weight:700;margin-bottom:14px;">🛡️ Security &amp; Login Audit Logs</h2>
      <div class="stats-grid">
        <div class="stat-card"><div class="stat-icon">✅</div><div><div class="stat-value">${sum.success_count || 0}</div><div class="stat-label">Logins (30d)</div></div></div>
        <div class="stat-card"><div class="stat-icon">⚠️</div><div><div class="stat-value">${sum.failed_count || 0}</div><div class="stat-label">Failed Attempts</div></div></div>
        <div class="stat-card"><div class="stat-icon">🔒</div><div><div class="stat-value">${sum.active_blocks || 0}</div><div class="stat-label">Blocked IPs</div></div></div>
      </div>
      ${blocks.filter((b) => b.is_blocked).length ? `
        <h4 style="margin:12px 0 8px;">Active IP Blocks</h4>
        <div class="table-container" style="margin-bottom:16px;"><table class="data-table"><thead><tr><th>IP</th><th>Attempts</th><th>Reason</th><th>Action</th></tr></thead>
          <tbody>${blocks.filter((b) => b.is_blocked).map((b) => `<tr><td>${esc(b.ip_address)}</td><td>${b.failed_attempts}</td><td>${esc(b.block_reason)}</td><td><button class="btn btn-xs btn-success unblockBtn" data-id="${b.id}">Unblock</button></td></tr>`).join("")}</tbody>
        </table></div>` : ""}
      <div class="table-container"><table class="data-table"><thead><tr><th>Time</th><th>User</th><th>Event</th><th>IP</th><th>Device</th><th>Reason</th></tr></thead>
        <tbody>${logs.map((l) => `<tr><td>${formatDateTime(l.created_at)}</td><td>${esc(l.username_attempted)}</td><td><span class="badge ${l.event_type === "login_success" ? "badge-success" : "badge-danger"}">${esc(l.event_type)}</span></td><td>${esc(l.ip_address)}</td><td>${esc(l.device_summary || "")}</td><td>${esc(l.failure_reason || "—")}</td></tr>`).join("")}</tbody>
      </table></div>
    </div>
  `;
  container.querySelectorAll(".unblockBtn").forEach((b) => b.addEventListener("click", async () => {
    await fetch(`${API_BASE}/super?action=security-ip-unblock`, { method: "POST", headers: authHeaders(), body: JSON.stringify({ id: b.dataset.id }) });
    renderSecurityLogsUI(container);
  }));
}

async function renderServerMonitorUI(container) {
  const res = await fetch(`${API_BASE}/super?action=security-server-summary`, { headers: authHeaders() });
  const data = await res.json();
  const s = data.summary || {};
  container.innerHTML = `
    <div class="card">
      <h2 style="font-size:18px;font-weight:700;margin-bottom:14px;">📡 Server &amp; API Telemetry (24h)</h2>
      <div class="stats-grid">
        <div class="stat-card"><div class="stat-icon">🌐</div><div><div class="stat-value">${s.total_requests || 0}</div><div class="stat-label">Requests</div></div></div>
        <div class="stat-card"><div class="stat-icon">⚡</div><div><div class="stat-value">${s.avg_duration_ms || 0} ms</div><div class="stat-label">Avg Latency</div></div></div>
        <div class="stat-card"><div class="stat-icon">🗄️</div><div><div class="stat-value">${s.avg_db_ms || 0} ms</div><div class="stat-label">Avg DB Time</div></div></div>
        <div class="stat-card"><div class="stat-icon">❌</div><div><div class="stat-value">${s.error_count || 0}</div><div class="stat-label">4xx/5xx Errors</div></div></div>
      </div>
      <div class="table-container"><table class="data-table"><thead><tr><th>Endpoint</th><th>Action</th><th>Method</th><th>Hits</th><th>Avg Latency</th><th>Errors</th></tr></thead>
        <tbody>${(data.endpoints || []).map((e) => `<tr><td>${esc(e.endpoint)}</td><td>${esc(e.action)}</td><td>${esc(e.method)}</td><td>${e.hits}</td><td>${e.avg_ms} ms</td><td>${e.errors}</td></tr>`).join("")}</tbody>
      </table></div>
    </div>
  `;
}

async function renderAuditLogsUI(container) {
  const res = await fetch(`${API_BASE}/super?action=security-audit-logs`, { headers: authHeaders() });
  const data = await res.json();
  container.innerHTML = `
    <div class="card">
      <h2 style="font-size:18px;font-weight:700;margin-bottom:14px;">📜 Action &amp; Mutation Audit Logs</h2>
      <div class="table-container"><table class="data-table"><thead><tr><th>Time</th><th>Actor</th><th>Module</th><th>Action</th><th>Entity</th><th>Record</th><th>IP</th></tr></thead>
        <tbody>${(data.logs || []).map((l) => `<tr><td>${formatDateTime(l.created_at)}</td><td>${esc(l.user_full_name || l.username)}</td><td>${esc(l.module)}</td><td>${esc(l.action)}</td><td>${esc(l.entity || "—")}</td><td>#${l.record_id || "—"}</td><td>${esc(l.ip_address)}</td></tr>`).join("")}</tbody>
      </table></div>
    </div>
  `;
}
