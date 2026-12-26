// ═══════════════════════════════════════════════════
// STORE ANALYTICS & REPORTS MODULE — admin/modules/analytics.js
// Store Admin Analytics Dashboard, Sales Reports, Dish Analytics, GST Ledger
// ═══════════════════════════════════════════════════

window.renderAnalyticsModule = async function (tabKey, container) {
  if (tabKey === "store_dashboard") return renderStoreDashboard(container);

  const tabs = [
    { key: "store_dashboard", label: "Store Dashboard", icon: "📊" },
    { key: "rpt_sales", label: "Sales & Order Reports", icon: "💰" },
    { key: "rpt_items", label: "Dish & Category Analytics", icon: "🍛" },
    { key: "rpt_gst", label: "GST & Tax Ledger", icon: "📑" }
  ];
  const bar = window.renderModuleSubTabsBar(tabs, tabKey);
  if (!bar.activeKey) { container.innerHTML = bar.html; return; }

  container.innerHTML = `<div class="card" style="padding:0;overflow:hidden;">${bar.html}<div class="sub-content-area" id="rptSubContent"></div></div>`;
  container.querySelectorAll(".sub-tab").forEach((b) => b.addEventListener("click", () => window.switchTab(b.dataset.tabkey)));

  const sub = document.getElementById("rptSubContent");
  if (bar.activeKey === "rpt_items") return renderItemAnalytics(sub);
  if (bar.activeKey === "rpt_gst") return renderGstReport(sub);
  return renderSalesReport(sub);
};

window.registerModuleRoute(["store_dashboard", "rpt_sales", "rpt_items", "rpt_gst"], window.renderAnalyticsModule);

async function renderStoreDashboard(container) {
  const restId = window.getEffectiveRestaurantId();
  const firstDay = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, "0")}-01`;
  const endDay = today();

  container.innerHTML = `
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-bottom:16px;">
        <div>
          <h2 style="font-size:18px;font-weight:700;">📊 Store Analytics Dashboard</h2>
          <p style="font-size:12.5px;color:var(--text3);">Live store revenue, table turnover, QR orders &amp; top selling dishes</p>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <input type="date" id="stStart" class="form-input" style="width:auto;" value="${firstDay}">
          <span>to</span>
          <input type="date" id="stEnd" class="form-input" style="width:auto;" value="${endDay}">
          <button class="btn btn-primary btn-sm" id="stApplyBtn">Apply</button>
          <button class="btn btn-secondary btn-xs" id="stTodayBtn">Today</button>
        </div>
      </div>

      <div class="stats-grid" id="stStatsGrid">Loading store analytics...</div>

      <div class="erp-charts-grid">
        <div class="erp-chart-card">
          <div class="erp-chart-header"><div><div class="erp-chart-title">📈 Daily Store Revenue Trend</div></div></div>
          <div id="stTrendChart"></div>
        </div>
        <div class="erp-chart-card">
          <div class="erp-chart-header"><div><div class="erp-chart-title">🍛 Top Category Revenue Mix</div></div></div>
          <div id="stCatMixChart"></div>
        </div>
      </div>

      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:16px;">
        <div>
          <h3 style="font-size:15px;font-weight:700;margin-bottom:10px;">🏆 Top 10 Best-Selling Dishes</h3>
          <div class="table-container">
            <table class="data-table"><thead><tr><th>Dish</th><th>Qty Sold</th><th>Revenue</th></tr></thead><tbody id="stTopDishesBody"></tbody></table>
          </div>
        </div>
        <div>
          <h3 style="font-size:15px;font-weight:700;margin-bottom:10px;">⏰ Peak Order Hours</h3>
          <div class="table-container">
            <table class="data-table"><thead><tr><th>Hour</th><th>Bills</th><th>Revenue</th></tr></thead><tbody id="stHourlyBody"></tbody></table>
          </div>
        </div>
      </div>
    </div>
  `;

  async function load() {
    const sDate = document.getElementById("stStart").value;
    const eDate = document.getElementById("stEnd").value;
    const res = await fetch(`${API_BASE}/reports?action=store-dashboard&restaurant_id=${restId}&start_date=${sDate}&end_date=${eDate}`, { headers: authHeaders() });
    const data = await res.json();
    if (!data.success) return showToast(data.error || "Failed", "error");
    const s = data.stats || {};

    document.getElementById("stStatsGrid").innerHTML = `
      <div class="stat-card"><div class="stat-icon">🌞</div><div><div class="stat-value">${formatCurrency(s.today_revenue)}</div><div class="stat-label">Today's Sales (${s.today_bills} bills)</div></div></div>
      <div class="stat-card"><div class="stat-icon">💰</div><div><div class="stat-value">${formatCurrency(s.revenue)}</div><div class="stat-label">Period Revenue (${s.bills_count} bills)</div></div></div>
      <div class="stat-card"><div class="stat-icon">🪑</div><div><div class="stat-value">${s.occupied_tables} / ${s.total_tables} (${s.occupancy_pct}%)</div><div class="stat-label">Live Table Occupancy</div></div></div>
      <div class="stat-card"><div class="stat-icon">📲</div><div><div class="stat-value">${s.qr_orders} (${s.pending_qr_reviews} pending)</div><div class="stat-label">QR Self-Orders</div></div></div>
      <div class="stat-card"><div class="stat-icon">🧾</div><div><div class="stat-value">${formatCurrency(s.avg_ticket)}</div><div class="stat-label">Average Ticket Size</div></div></div>
      <div class="stat-card"><div class="stat-icon">📈</div><div><div class="stat-value" style="color:${s.net_profit >= 0 ? "var(--success)" : "var(--danger)"};">${formatCurrency(s.net_profit)}</div><div class="stat-label">Net Profit (after expenses)</div></div></div>
    `;

    window.ErpCharts.renderCashflowTrendChart(document.getElementById("stTrendChart"), data.trend_series || [], { mode: "bar" });
    const colors = ["#6366f1", "#10b981", "#f59e0b", "#ef4444", "#06b6d4", "#a855f7"];
    const catSegs = (data.category_mix || []).slice(0, 6).map((c, idx) => ({
      label: c.category_name, value: Number(c.revenue || 0), color: colors[idx % colors.length]
    }));
    window.ErpCharts.renderMixDonutChart(document.getElementById("stCatMixChart"), catSegs, {
      centerLabel: "Total Sales", centerValue: window.ErpCharts.formatCompactINR(s.revenue || 0)
    });

    document.getElementById("stTopDishesBody").innerHTML = (data.top_dishes || []).map((d) => `
      <tr><td><strong>${esc(d.item_name)}</strong></td><td>${d.qty_sold}</td><td>${formatCurrency(d.revenue)}</td></tr>
    `).join("") || `<tr><td colspan="3" style="text-align:center;color:var(--text3);">No dishes sold yet.</td></tr>`;

    document.getElementById("stHourlyBody").innerHTML = (data.hourly_trend || []).map((h) => `
      <tr><td>${String(h.hour_of_day).padStart(2, "0")}:00</td><td>${h.orders_count}</td><td>${formatCurrency(h.revenue)}</td></tr>
    `).join("") || `<tr><td colspan="3" style="text-align:center;color:var(--text3);">No hourly data yet.</td></tr>`;
  }

  on("stApplyBtn", "click", load);
  on("stTodayBtn", "click", () => { document.getElementById("stStart").value = today(); document.getElementById("stEnd").value = today(); load(); });
  load();
}

async function renderSalesReport(sub) {
  const restId = window.getEffectiveRestaurantId();
  const firstDay = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, "0")}-01`;
  sub.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
      <h3>💰 Sales &amp; Order Reports</h3>
      <div style="display:flex;gap:8px;align-items:center;">
        <input type="date" id="rsStart" class="form-input" style="width:auto;" value="${firstDay}">
        <input type="date" id="rsEnd" class="form-input" style="width:auto;" value="${today()}">
        <button class="btn btn-primary btn-sm" id="rsLoadBtn">Load</button>
      </div>
    </div>
    <div class="table-container"><table class="data-table"><thead><tr><th>Bill #</th><th>Date</th><th>Table</th><th>Guest</th><th>Subtotal</th><th>Discount</th><th>Tax</th><th>Total</th><th>Mode</th></tr></thead><tbody id="rsBody"></tbody></table></div>
  `;
  async function load() {
    const res = await fetch(`${API_BASE}/reports?action=sales-report&restaurant_id=${restId}&start_date=${document.getElementById("rsStart").value}&end_date=${document.getElementById("rsEnd").value}`, { headers: authHeaders() });
    const data = await res.json();
    document.getElementById("rsBody").innerHTML = (data.bills || []).map((b) => `
      <tr>
        <td><strong>${esc(b.bill_number)}</strong></td><td>${formatDate(b.bill_date)}</td><td>${esc(b.table_code)}</td>
        <td>${esc(b.customer_name)}</td><td>${formatCurrency(b.subtotal)}</td><td>${formatCurrency(b.discount_amount)}</td>
        <td>${formatCurrency(b.tax_amount)}</td><td><strong>${formatCurrency(b.grand_total)}</strong></td>
        <td><span class="badge badge-info">${esc(b.payment_mode).toUpperCase()}</span></td>
      </tr>
    `).join("") || `<tr><td colspan="9" style="text-align:center;">No bills found.</td></tr>`;
  }
  on("rsLoadBtn", "click", load);
  load();
}

async function renderItemAnalytics(sub) {
  const restId = window.getEffectiveRestaurantId();
  const res = await fetch(`${API_BASE}/reports?action=item-analytics&restaurant_id=${restId}`, { headers: authHeaders() });
  const data = await res.json();
  sub.innerHTML = `
    <h3 style="margin-bottom:12px;">🍛 Dish-wise Quantity &amp; Revenue Analytics</h3>
    <div class="table-container"><table class="data-table"><thead><tr><th>#</th><th>Dish</th><th>Category</th><th>Type</th><th>Qty Sold</th><th>Gross Sales</th></tr></thead>
      <tbody>${(data.items || []).map((it, idx) => `
        <tr><td>${idx + 1}</td><td><strong>${esc(it.item_name)}</strong></td><td>${esc(it.category_name)}</td><td>${esc(it.food_type)}</td><td><strong>${it.qty_sold}</strong></td><td>${formatCurrency(it.gross_sales)}</td></tr>
      `).join("") || `<tr><td colspan="6" style="text-align:center;">No item sales yet.</td></tr>`}</tbody>
    </table></div>
  `;
}

async function renderGstReport(sub) {
  const restId = window.getEffectiveRestaurantId();
  const res = await fetch(`${API_BASE}/reports?action=gst-report&restaurant_id=${restId}`, { headers: authHeaders() });
  const data = await res.json();
  sub.innerHTML = `
    <h3 style="margin-bottom:12px;">📑 GST &amp; Tax Ledger</h3>
    <div class="table-container"><table class="data-table"><thead><tr><th>Bill #</th><th>Date</th><th>Guest / GSTIN</th><th>Taxable</th><th>CGST</th><th>SGST</th><th>Total GST</th><th>Grand Total</th></tr></thead>
      <tbody>${(data.rows || []).map((r) => `
        <tr><td><strong>${esc(r.bill_number)}</strong></td><td>${formatDate(r.bill_date)}</td><td>${esc(r.customer_name)} ${r.customer_gstin ? `(${esc(r.customer_gstin)})` : ""}</td><td>${formatCurrency(r.taxable_amount)}</td><td>${formatCurrency(r.cgst_amount)}</td><td>${formatCurrency(r.sgst_amount)}</td><td>${formatCurrency(r.tax_amount)}</td><td><strong>${formatCurrency(r.grand_total)}</strong></td></tr>
      `).join("") || `<tr><td colspan="8" style="text-align:center;">No GST records yet.</td></tr>`}</tbody>
    </table></div>
  `;
}
