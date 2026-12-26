// ═══════════════════════════════════════════════════
// STAFF, GUESTS & EXPENSES MODULE — admin/modules/staff.js
// ═══════════════════════════════════════════════════

window.renderStaffModule = async function (tabKey, container) {
  const tabs = [
    { key: "hr_staff", label: "Staff & Waiters", icon: "🧑‍🍳" },
    { key: "hr_customers", label: "Guests & Customers", icon: "🧑" },
    { key: "acc_expenses", label: "Expenses & Cash Drawer", icon: "💸" }
  ];
  const bar = window.renderModuleSubTabsBar(tabs, tabKey);
  if (!bar.activeKey) { container.innerHTML = bar.html; return; }

  container.innerHTML = `<div class="card" style="padding:0;overflow:hidden;">${bar.html}<div class="sub-content-area" id="stfSubContent"></div></div>`;
  container.querySelectorAll(".sub-tab").forEach((b) => b.addEventListener("click", () => window.switchTab(b.dataset.tabkey)));

  const sub = document.getElementById("stfSubContent");
  if (bar.activeKey === "hr_customers") return renderCustomersUI(sub);
  if (bar.activeKey === "acc_expenses") return renderExpensesCashUI(sub);
  return renderStaffListUI(sub);
};

window.registerModuleRoute(["hr_staff", "hr_customers", "acc_expenses"], window.renderStaffModule);

async function renderStaffListUI(sub) {
  const effRest = window.getEffectiveRestaurantId();
  const targetRest = effRest === "all" ? 1 : effRest;

  sub.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
      <h3>🧑‍🍳 Staff Directory &amp; Role Portal Access</h3>
      <button class="btn btn-primary" id="addStaffBtn">+ Add Staff Member</button>
    </div>
    <div class="table-container"><table class="data-table"><thead><tr><th>Code</th><th>Name</th><th>Role</th><th>Phone</th><th>Portal Login</th><th>Actions</th></tr></thead><tbody id="stfBody"></tbody></table></div>
  `;

  async function load() {
    const res = await fetch(`${API_BASE}/employees?action=staff-list&restaurant_id=${effRest}`, { headers: authHeaders() });
    const rows = (await res.json()).staff || [];
    document.getElementById("stfBody").innerHTML = rows.map((s) => `
      <tr>
        <td><code>${esc(s.staff_code || s.id)}</code></td>
        <td><strong>${esc(s.full_name)}</strong></td>
        <td><span class="badge badge-info">${esc(s.role_title)}</span></td>
        <td>${esc(s.phone || "—")}</td>
        <td>${s.username ? `<span class="badge badge-success">${esc(s.username)} (${esc(s.login_role)})</span>` : `<button class="btn btn-xs btn-primary enableLogBtn" data-id="${s.id}" data-role="${esc(s.role_title)}">Enable Login</button>`}</td>
        <td><button class="btn btn-xs btn-danger delStfBtn" data-id="${s.id}">Remove</button></td>
      </tr>
    `).join("") || `<tr><td colspan="6" style="text-align:center;">No staff members yet.</td></tr>`;

    sub.querySelectorAll(".enableLogBtn").forEach((b) => b.onclick = async () => {
      const username = prompt("Login username:");
      if (!username) return;
      const password = prompt("Temporary password (min 6 chars):", "Staff@123");
      if (!password || password.length < 6) return;
      const r = await fetch(`${API_BASE}/employees?action=staff-enable-access`, {
        method: "POST", headers: authHeaders(),
        body: JSON.stringify({ staff_id: b.dataset.id, username, password, role: b.dataset.role })
      });
      const d = await r.json();
      showToast(d.message || d.error, d.success ? "success" : "error");
      load();
    });

    sub.querySelectorAll(".delStfBtn").forEach((b) => b.onclick = async () => {
      if (!(await confirmDialog("Remove Staff?", "Deactivate staff member and login?"))) return;
      await fetch(`${API_BASE}/employees?action=staff-delete`, { method: "POST", headers: authHeaders(), body: JSON.stringify({ id: b.dataset.id }) });
      load();
    });
  }

  document.getElementById("addStaffBtn").onclick = async () => {
    const full_name = prompt("Staff Full Name:");
    if (!full_name) return;
    const role_title = prompt("Role (waiter / cashier / kitchen / storeadmin / inventory):", "waiter") || "waiter";
    const phone = prompt("Phone Number:", "");
    await fetch(`${API_BASE}/employees?action=staff-save`, {
      method: "POST", headers: authHeaders(), body: JSON.stringify({ restaurant_id: targetRest, full_name, role_title, phone })
    });
    load();
  };
  load();
}

async function renderCustomersUI(sub) {
  const effRest = window.getEffectiveRestaurantId();
  const res = await fetch(`${API_BASE}/employees?action=customers-list&restaurant_id=${effRest}`, { headers: authHeaders() });
  const customers = (await res.json()).customers || [];
  sub.innerHTML = `
    <h3 style="margin-bottom:12px;">🧑 Guests &amp; Loyalty Directory</h3>
    <div class="table-container"><table class="data-table"><thead><tr><th>Name</th><th>Phone</th><th>Visits</th><th>Total Spent</th><th>Last Visit</th></tr></thead>
      <tbody>${customers.map((c) => `
        <tr><td><strong>${esc(c.name)}</strong></td><td>${esc(c.phone)}</td><td>${c.visits_count || 0}</td><td><strong>${formatCurrency(c.total_spent)}</strong></td><td>${formatDateTime(c.last_visit_at)}</td></tr>
      `).join("") || `<tr><td colspan="5" style="text-align:center;">Guests appear automatically as bills settle.</td></tr>`}</tbody>
    </table></div>
  `;
}

async function renderExpensesCashUI(sub) {
  const effRest = window.getEffectiveRestaurantId();
  const targetRest = effRest === "all" ? 1 : effRest;

  sub.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
      <h3>💸 Daily Expenses &amp; Cash Drawer</h3>
      <button class="btn btn-primary" id="addExpBtn">+ Record Expense</button>
    </div>
    <div class="stats-grid" id="cashGrid"></div>
    <div class="table-container"><table class="data-table"><thead><tr><th>Date</th><th>Category</th><th>Description</th><th>Mode</th><th>Amount</th><th>Actions</th></tr></thead><tbody id="expBody"></tbody></table></div>
  `;

  async function load() {
    const res = await fetch(`${API_BASE}/employees?action=expenses-list&restaurant_id=${effRest}`, { headers: authHeaders() });
    const d = await res.json();
    const cs = d.cash_summary || {};
    const netCash = Number(cs.today_cash_sales || 0) - Number(cs.today_expenses || 0);

    document.getElementById("cashGrid").innerHTML = `
      <div class="stat-card"><div class="stat-icon">💵</div><div><div class="stat-value">${formatCurrency(cs.today_cash_sales)}</div><div class="stat-label">Today Cash Sales</div></div></div>
      <div class="stat-card"><div class="stat-icon">📱</div><div><div class="stat-value">${formatCurrency(cs.today_digital_sales)}</div><div class="stat-label">Today UPI / Card</div></div></div>
      <div class="stat-card"><div class="stat-icon">💸</div><div><div class="stat-value" style="color:var(--danger);">${formatCurrency(cs.today_expenses)}</div><div class="stat-label">Today Expenses</div></div></div>
      <div class="stat-card"><div class="stat-icon">🏦</div><div><div class="stat-value" style="color:var(--success);">${formatCurrency(netCash)}</div><div class="stat-label">Est. Net Cash in Drawer</div></div></div>
    `;

    document.getElementById("expBody").innerHTML = (d.expenses || []).map((e) => `
      <tr>
        <td>${formatDate(e.expense_date)}</td>
        <td><span class="badge badge-info">${esc(e.category)}</span></td>
        <td>${esc(e.description)}</td>
        <td>${esc(e.payment_mode).toUpperCase()}</td>
        <td style="color:var(--danger);font-weight:700;">${formatCurrency(e.amount)}</td>
        <td><button class="btn btn-xs btn-danger delExpBtn" data-id="${e.id}">Delete</button></td>
      </tr>
    `).join("") || `<tr><td colspan="6" style="text-align:center;">No expenses recorded.</td></tr>`;

    sub.querySelectorAll(".delExpBtn").forEach((b) => b.onclick = async () => {
      await fetch(`${API_BASE}/employees?action=expense-delete`, { method: "POST", headers: authHeaders(), body: JSON.stringify({ id: b.dataset.id }) });
      load();
    });
  }

  document.getElementById("addExpBtn").onclick = async () => {
    const description = prompt("Expense description (e.g. Fresh Milk, Gas Cylinder):");
    if (!description) return;
    const amount = prompt("Amount (₹):");
    if (!amount || Number(amount) <= 0) return;
    await fetch(`${API_BASE}/employees?action=expense-save`, {
      method: "POST", headers: authHeaders(), body: JSON.stringify({ restaurant_id: targetRest, description, amount })
    });
    load();
  };
  load();
}
