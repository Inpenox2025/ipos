// ═══════════════════════════════════════════════════
// iPOS RESTAURANT PLATFORM — admin/dashboard.js
// Auth, Dynamic Menu Routing, Lookahead Pager, Charts,
// ISO QR Generator, Lossless Image Compressor, Thermal Printer
// ═══════════════════════════════════════════════════

const API_BASE = "/api";
let activeTab = null;
let currentUser = null;
let currentMenus = [];
let currentRestaurants = [];
let selectedRestaurantId = localStorage.getItem("ipos_selected_restaurant") || "all";

window.getEffectiveRestaurantId = function () {
  const u = window.currentUser || currentUser;
  if (!u || String(u.role).toLowerCase() !== "superadmin") {
    return u?.restaurant_id ? parseInt(u.restaurant_id, 10) : 1;
  }
  const sel = window.selectedRestaurantId || selectedRestaurantId;
  return sel && sel !== "all" ? parseInt(sel, 10) : "all";
};

function getToken() { return localStorage.getItem("ipos_token"); }
function getUser() {
  try { return JSON.parse(localStorage.getItem("ipos_user") || "null"); } catch { return null; }
}

function authHeaders() {
  const token = getToken();
  const h = { "Content-Type": "application/json" };
  if (token && token !== "null" && token !== "undefined" && token !== "__httponly__") {
    h.Authorization = `Bearer ${token}`;
  }
  return h;
}
window.authHeaders = authHeaders;

function esc(str) {
  if (str === null || str === undefined) return "";
  const d = document.createElement("div");
  d.textContent = String(str);
  return d.innerHTML;
}
window.esc = esc;

function formatCurrency(amt) {
  const num = parseFloat(amt) || 0;
  return "₹" + num.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
window.formatCurrency = formatCurrency;

function formatDate(str) {
  if (!str) return "—";
  const d = new Date(str);
  if (isNaN(d.getTime())) return String(str).slice(0, 10);
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}
window.formatDate = formatDate;

function formatDateTime(str) {
  if (!str) return "—";
  const d = new Date(str);
  if (isNaN(d.getTime())) return String(str).slice(0, 16);
  return d.toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}
window.formatDateTime = formatDateTime;

function today() { return new Date().toISOString().split("T")[0]; }
window.today = today;

function on(id, evt, handler) {
  const el = typeof id === "string" ? document.getElementById(id) : id;
  if (el) el.addEventListener(evt, handler);
}
window.on = on;

function showToast(msg, type = "info") {
  const c = document.getElementById("toastContainer");
  if (!c) return;
  const t = document.createElement("div");
  t.className = `toast toast-${type}`;
  t.textContent = msg;
  c.appendChild(t);
  setTimeout(() => { if (t.parentNode) t.remove(); }, type === "error" ? 6500 : 3800);
}
window.showToast = showToast;

let _confirmResolve = null;
function confirmDialog(title, message) {
  return new Promise((resolve) => {
    _confirmResolve = resolve;
    document.getElementById("modalHeader").textContent = title;
    document.getElementById("modalBody").textContent = message;
    document.getElementById("modalOverlay").style.display = "flex";
  });
}
window.confirmDialog = confirmDialog;
on("modalConfirm", "click", () => {
  document.getElementById("modalOverlay").style.display = "none";
  if (_confirmResolve) _confirmResolve(true);
});
on("modalCancel", "click", () => {
  document.getElementById("modalOverlay").style.display = "none";
  if (_confirmResolve) _confirmResolve(false);
});

// ═══════════════ LOOKAHEAD-1 SERVER PAGINATION ENGINE ═══════════════
function renderPagination(container, currentPage, totalPages, onPageChange) {
  if (totalPages <= 1) { container.innerHTML = ""; return; }
  let html = `<button ${currentPage === 1 ? "disabled" : ""} data-page="${currentPage - 1}">‹ Prev</button>`;
  const maxV = 5;
  let start = Math.max(1, currentPage - Math.floor(maxV / 2));
  let end = Math.min(totalPages, start + maxV - 1);
  if (end - start < maxV - 1) start = Math.max(1, end - maxV + 1);
  for (let i = start; i <= end; i++) {
    html += `<button class="${i === currentPage ? "active" : ""}" data-page="${i}">${i}</button>`;
  }
  html += `<button ${currentPage === totalPages ? "disabled" : ""} data-page="${currentPage + 1}">Next ›</button>`;
  container.innerHTML = html;
  container.querySelectorAll("button[data-page]").forEach((b) => {
    b.addEventListener("click", () => {
      const p = parseInt(b.dataset.page, 10);
      if (p >= 1 && p <= totalPages) onPageChange(p);
    });
  });
}

window.createServerPagedTable = function (config = {}) {
  const pageSize = Math.max(1, parseInt(config.pageSize, 10) || 10);
  const state = { generation: 0, currentPage: 1, total: 0, cache: new Map(), inflight: new Map() };
  const getEl = (t) => (typeof t === "string" ? document.getElementById(t) || document.querySelector(t) : t);

  function abortUnused(keepPage) {
    for (const [pg, entry] of state.inflight.entries()) {
      if (pg !== keepPage) {
        try { entry.controller.abort(); } catch (_) {}
        state.inflight.delete(pg);
      }
    }
  }

  function fetchOrJoin(pageNum, gen) {
    if (state.cache.has(pageNum)) return Promise.resolve(state.cache.get(pageNum));
    if (state.inflight.has(pageNum)) return state.inflight.get(pageNum).promise;
    const controller = new AbortController();
    const promise = (async () => {
      try {
        const res = await config.fetchPage(pageNum, pageSize, controller.signal);
        if (gen !== state.generation || controller.signal.aborted) return null;
        const items = Array.isArray(res?.items) ? res.items : [];
        const total = typeof res?.total === "number" ? res.total : res?.pagination?.total ?? items.length;
        const norm = { items, total, meta: res };
        state.cache.set(pageNum, norm);
        return norm;
      } finally {
        const cur = state.inflight.get(pageNum);
        if (cur && cur.controller === controller) state.inflight.delete(pageNum);
      }
    })();
    state.inflight.set(pageNum, { promise, controller });
    return promise;
  }

  function renderResolved(resolved, curPage, gen) {
    if (!resolved || gen !== state.generation) return;
    const tbodyEl = getEl(config.tbody);
    const pagEl = getEl(config.paginationContainer);
    const infoEl = getEl(config.infoContainer);
    if (!tbodyEl) return;

    const { items, total, meta } = resolved;
    state.total = total;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.max(1, Math.min(curPage, totalPages));
    state.currentPage = safePage;

    if (typeof config.onDataLoaded === "function") config.onDataLoaded(meta, items, safePage, total);

    if (total === 0 || items.length === 0) {
      tbodyEl.innerHTML = config.emptyHtml || `<tr><td colspan="100" style="text-align:center;padding:20px;color:var(--text3);">No records found.</td></tr>`;
      if (pagEl) pagEl.innerHTML = "";
      if (infoEl) infoEl.innerHTML = `<span style="font-size:12px;color:var(--text3);">Showing 0 entries</span>`;
      if (typeof config.onRender === "function") config.onRender([], safePage, meta);
      return;
    }

    const startIdx = (safePage - 1) * pageSize;
    tbodyEl.innerHTML = items.map((item, i) => config.renderRow(item, startIdx + i, meta)).join("");
    if (infoEl) {
      infoEl.innerHTML = `<span style="font-size:12px;color:var(--text3);">Showing <strong>${startIdx + 1}</strong> to <strong>${Math.min(total, startIdx + items.length)}</strong> of <strong>${total}</strong></span>`;
    }
    if (pagEl) renderPagination(pagEl, safePage, totalPages, (np) => goToPage(np));
    if (typeof config.onRender === "function") config.onRender(items, safePage, meta);

    // 1-page lookahead prefetch
    const nextPage = safePage + 1;
    if (nextPage <= totalPages && !state.cache.has(nextPage) && !state.inflight.has(nextPage)) {
      setTimeout(() => {
        if (gen === state.generation && state.currentPage === safePage) fetchOrJoin(nextPage, gen).catch(() => {});
      }, 80);
    }
  }

  async function goToPage(pageNum = 1) {
    const target = Math.max(1, parseInt(pageNum, 10) || 1);
    const gen = state.generation;
    state.currentPage = target;
    abortUnused(target);
    const cached = state.cache.get(target);
    if (cached) { renderResolved(cached, target, gen); return cached; }
    const tbodyEl = getEl(config.tbody);
    if (tbodyEl) tbodyEl.innerHTML = `<tr><td colspan="100" style="text-align:center;padding:24px;color:var(--text3);">Loading...</td></tr>`;
    try {
      const resolved = await fetchOrJoin(target, gen);
      if (resolved && gen === state.generation) renderResolved(resolved, target, gen);
      return resolved;
    } catch (err) {
      if (err?.name !== "AbortError" && tbodyEl) {
        tbodyEl.innerHTML = `<tr><td colspan="100" style="text-align:center;padding:20px;color:var(--danger);">${esc(err?.message || "Load failed")}</td></tr>`;
      }
      return null;
    }
  }

  async function reload(page = 1) {
    state.generation++;
    abortUnused(-1);
    state.cache.clear();
    state.inflight.clear();
    return goToPage(page);
  }

  return { reload, goToPage };
};

// ═══════════════ SVG ANALYTICS CHARTS ENGINE ═══════════════
window.ErpCharts = (function () {
  function formatCompactINR(v) {
    const n = Number(v || 0);
    if (Math.abs(n) >= 10000000) return `₹${(n / 10000000).toFixed(2)}Cr`;
    if (Math.abs(n) >= 100000) return `₹${(n / 100000).toFixed(2)}L`;
    if (Math.abs(n) >= 1000) return `₹${(n / 1000).toFixed(1)}k`;
    return `₹${n.toFixed(0)}`;
  }

  function renderCashflowTrendChart(wrap, series, opts = {}) {
    if (!wrap) return;
    if (!Array.isArray(series) || series.length === 0) {
      wrap.innerHTML = `<div style="padding:36px;text-align:center;color:var(--text3);font-size:13px;">No billing data in selected period yet.</div>`;
      return;
    }
    const mode = opts.mode || "bar";
    const W = 620, H = 220, padL = 52, padR = 16, padT = 18, padB = 34;
    const plotW = W - padL - padR, plotH = H - padT - padB;
    const maxVal = Math.max(100, ...series.map((d) => Math.max(Number(d.inflow || 0), Number(d.outflow || 0))));
    const step = plotW / Math.max(1, series.length);

    let grid = "";
    for (let i = 0; i <= 4; i++) {
      const y = padT + (plotH * i) / 4;
      const val = maxVal * (1 - i / 4);
      grid += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="currentColor" stroke-opacity="0.1"/>
               <text x="${padL - 6}" y="${y + 4}" text-anchor="end" font-size="10" fill="currentColor" fill-opacity="0.55">${esc(formatCompactINR(val))}</text>`;
    }

    let shapes = "";
    let labels = "";
    if (mode === "line") {
      const ptsIn = series.map((d, i) => `${padL + step * i + step / 2},${padT + plotH - (Number(d.inflow || 0) / maxVal) * plotH}`).join(" ");
      shapes += `<polyline fill="none" stroke="#10b981" stroke-width="3" points="${ptsIn}"/>`;
      series.forEach((d, i) => {
        const cx = padL + step * i + step / 2;
        const cy = padT + plotH - (Number(d.inflow || 0) / maxVal) * plotH;
        shapes += `<circle cx="${cx}" cy="${cy}" r="4" fill="#10b981"><title>${esc(d.bucket)}: ${formatCurrency(d.inflow)}</title></circle>`;
      });
    } else {
      const barW = Math.min(26, Math.max(6, step * 0.42));
      series.forEach((d, i) => {
        const x = padL + step * i + (step - barW) / 2;
        const hIn = (Number(d.inflow || 0) / maxVal) * plotH;
        const yIn = padT + plotH - hIn;
        shapes += `<rect x="${x}" y="${yIn}" width="${barW}" height="${Math.max(2, hIn)}" rx="3" fill="#10b981"><title>${esc(d.bucket)} Inflow: ${formatCurrency(d.inflow)}</title></rect>`;
        if (Number(d.outflow || 0) > 0) {
          const hOut = (Number(d.outflow || 0) / maxVal) * plotH;
          shapes += `<rect x="${x + barW * 0.65}" y="${padT + plotH - hOut}" width="${Math.max(4, barW * 0.5)}" height="${Math.max(2, hOut)}" rx="2" fill="#f43f5e" opacity="0.85"><title>${esc(d.bucket)} Expenses: ${formatCurrency(d.outflow)}</title></rect>`;
        }
      });
    }

    const labelEvery = Math.max(1, Math.ceil(series.length / 8));
    series.forEach((d, i) => {
      if (i % labelEvery === 0 || i === series.length - 1) {
        const cx = padL + step * i + step / 2;
        labels += `<text x="${cx}" y="${H - 10}" text-anchor="middle" font-size="10" fill="currentColor" fill-opacity="0.6">${esc(String(d.bucket).slice(-5))}</text>`;
      }
    });

    wrap.innerHTML = `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;color:var(--text2);">${grid}${shapes}${labels}</svg>`;
  }

  function renderMixDonutChart(wrap, segments, centerOpts = {}) {
    if (!wrap) return;
    const valid = (segments || []).filter((s) => Number(s.value || 0) > 0);
    const total = valid.reduce((a, b) => a + Number(b.value || 0), 0);
    if (total <= 0) {
      wrap.innerHTML = `<div style="padding:36px;text-align:center;color:var(--text3);font-size:13px;">No breakdown values yet.</div>`;
      return;
    }
    const R = 64, C = 2 * Math.PI * R;
    let offset = 0;
    const arcs = valid.map((s) => {
      const frac = Number(s.value) / total;
      const len = frac * C;
      const dash = `${len} ${C - len}`;
      const el = `<circle cx="90" cy="90" r="${R}" fill="transparent" stroke="${s.color}" stroke-width="20" stroke-dasharray="${dash}" stroke-dashoffset="${-offset}" transform="rotate(-90 90 90)"><title>${esc(s.label)}: ${formatCurrency(s.value)}</title></circle>`;
      offset += len;
      return el;
    }).join("");

    const legend = valid.map((s) => `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:12.5px;">
        <span style="display:inline-flex;align-items:center;gap:6px;"><span style="width:10px;height:10px;border-radius:3px;background:${s.color};"></span>${esc(s.label)}</span>
        <strong>${formatCompactINR(s.value)}</strong>
      </div>
    `).join("");

    wrap.innerHTML = `
      <div style="display:flex;align-items:center;gap:18px;flex-wrap:wrap;justify-content:center;">
        <svg width="180" height="180" viewBox="0 0 180 180">
          ${arcs}
          <text x="90" y="84" text-anchor="middle" font-size="11" fill="var(--text3)">${esc(centerOpts.centerLabel || "Total")}</text>
          <text x="90" y="104" text-anchor="middle" font-size="16" font-weight="800" fill="${centerOpts.centerColor || "var(--text1)"}">${esc(centerOpts.centerValue || formatCompactINR(total))}</text>
        </svg>
        <div style="flex:1;min-width:160px;display:flex;flex-direction:column;gap:8px;">${legend}</div>
      </div>
    `;
  }

  return { formatCompactINR, renderCashflowTrendChart, renderMixDonutChart };
})();

// ═══════════════ ISO/IEC 18004 SVG QR GENERATOR ═══════════════
window.generateQRCodeSVG = function (text, size = 120) {
  const inputStr = String(text || "https://ipos.local").trim();
  const toUtf8Bytes = (str) => Array.from(new TextEncoder().encode(str));
  const GF_EXP = new Array(512).fill(0), GF_LOG = new Array(256).fill(0);
  let x = 1;
  for (let i = 0; i < 255; i++) { GF_EXP[i] = x; GF_LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
  const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]]);
  function rsRemainder(dataBytes, ecLen) {
    let gen = [1];
    for (let i = 0; i < ecLen; i++) {
      const next = new Array(gen.length + 1).fill(0);
      for (let j = 0; j < gen.length; j++) { next[j] ^= gen[j]; next[j + 1] ^= gfMul(gen[j], GF_EXP[i]); }
      gen = next;
    }
    const rem = new Array(ecLen).fill(0);
    for (let i = 0; i < dataBytes.length; i++) {
      const f = dataBytes[i] ^ rem[0];
      rem.shift(); rem.push(0);
      if (f !== 0) for (let j = 0; j < ecLen; j++) rem[j] ^= gfMul(gen[j + 1], f);
    }
    return rem;
  }
  const QR_M_SPECS = [
    null,
    [1, 26, 10, 1, 16, 0, 0, [], 0],
    [2, 44, 16, 1, 28, 0, 0, [6, 18], 7],
    [3, 70, 26, 1, 44, 0, 0, [6, 22], 7],
    [4, 100, 18, 2, 32, 0, 0, [6, 26], 7],
    [5, 134, 24, 2, 43, 0, 0, [6, 30], 7],
    [6, 172, 16, 4, 27, 0, 0, [6, 34], 7],
    [7, 196, 18, 4, 31, 0, 0, [6, 22, 38], 0],
    [8, 242, 22, 2, 38, 2, 39, [6, 24, 42], 0],
    [9, 292, 22, 3, 36, 2, 37, [6, 26, 46], 0],
    [10, 346, 26, 4, 43, 1, 44, [6, 28, 50], 0]
  ];
  const payload = toUtf8Bytes(inputStr);
  let chosen = QR_M_SPECS[10];
  for (let v = 1; v <= 10; v++) {
    const s = QR_M_SPECS[v];
    if (4 + (v <= 9 ? 8 : 16) + payload.length * 8 <= (s[3] * s[4] + s[5] * s[6]) * 8) { chosen = s; break; }
  }
  const [version, , ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data, alignPos, remBits] = chosen;
  const totalDataCW = g1Blocks * g1Data + g2Blocks * g2Data;
  const bitBuf = [];
  const pushBits = (val, len) => { for (let i = len - 1; i >= 0; i--) bitBuf.push((val >>> i) & 1); };
  const bytes = payload.slice(0, totalDataCW - 2);
  pushBits(0b0100, 4);
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  bytes.forEach((b) => pushBits(b, 8));
  pushBits(0, Math.min(4, totalDataCW * 8 - bitBuf.length));
  while (bitBuf.length % 8 !== 0) bitBuf.push(0);
  let padIdx = 0;
  while (bitBuf.length < totalDataCW * 8) { pushBits(padIdx % 2 === 0 ? 0xec : 0x11, 8); padIdx++; }
  const dataCW = [];
  for (let i = 0; i < bitBuf.length; i += 8) {
    let bv = 0;
    for (let b = 0; b < 8; b++) bv = (bv << 1) | bitBuf[i + b];
    dataCW.push(bv);
  }
  const dataBlocks = [], ecBlocks = [];
  let off = 0;
  for (let i = 0; i < g1Blocks; i++) { const blk = dataCW.slice(off, off + g1Data); off += g1Data; dataBlocks.push(blk); ecBlocks.push(rsRemainder(blk, ecPerBlock)); }
  for (let i = 0; i < g2Blocks; i++) { const blk = dataCW.slice(off, off + g2Data); off += g2Data; dataBlocks.push(blk); ecBlocks.push(rsRemainder(blk, ecPerBlock)); }
  const interleaved = [];
  for (let col = 0; col < Math.max(g1Data, g2Data); col++) for (const blk of dataBlocks) if (col < blk.length) interleaved.push(blk[col]);
  for (let col = 0; col < ecPerBlock; col++) for (const blk of ecBlocks) interleaved.push(blk[col]);
  const allBits = [];
  for (const cw of interleaved) for (let b = 7; b >= 0; b--) allBits.push((cw >>> b) & 1);
  for (let i = 0; i < remBits; i++) allBits.push(0);

  const N = version * 4 + 17;
  const base = Array.from({ length: N }, () => Array(N).fill(0));
  const isFunc = Array.from({ length: N }, () => Array(N).fill(false));
  const setFunc = (r, c, v) => { if (r >= 0 && r < N && c >= 0 && c < N) { base[r][c] = v ? 1 : 0; isFunc[r][c] = true; } };
  const drawFinder = (cr, cc) => {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const rr = cr + dy, cc2 = cc + dx;
      if (rr >= 0 && rr < N && cc2 >= 0 && cc2 < N) setFunc(rr, cc2, Math.max(Math.abs(dy), Math.abs(dx)) !== 2 && Math.max(Math.abs(dy), Math.abs(dx)) !== 4);
    }
  };
  drawFinder(3, 3); drawFinder(3, N - 4); drawFinder(N - 4, 3);
  for (let i = 8; i < N - 8; i++) { setFunc(6, i, i % 2 === 0); setFunc(i, 6, i % 2 === 0); }
  for (let i = 0; i < alignPos.length; i++) for (let j = 0; j < alignPos.length; j++) {
    if ((i === 0 && j === 0) || (i === 0 && j === alignPos.length - 1) || (i === alignPos.length - 1 && j === 0)) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) setFunc(alignPos[i] + dy, alignPos[j] + dx, Math.max(Math.abs(dy), Math.abs(dx)) !== 1);
  }
  setFunc(N - 8, 8, 1);
  for (let i = 0; i < 9; i++) if (i !== 6) { isFunc[8][i] = true; isFunc[i][8] = true; }
  for (let i = 0; i < 8; i++) isFunc[8][N - 1 - i] = true;
  for (let i = 0; i < 7; i++) isFunc[N - 1 - i][8] = true;
  if (version >= 7) {
    let remV = version << 12;
    for (let i = 5; i >= 0; i--) if ((remV >>> (i + 12)) & 1) remV ^= 0x1f25 << i;
    const vb = (version << 12) | remV;
    for (let i = 0; i < 18; i++) { const bit = (vb >>> i) & 1; setFunc(Math.floor(i / 3), N - 11 + (i % 3), bit); setFunc(N - 11 + (i % 3), Math.floor(i / 3), bit); }
  }
  let bi = 0, up = true;
  for (let right = N - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < N; step++) {
      const r = up ? N - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (!isFunc[r][c]) { base[r][c] = bi < allBits.length ? allBits[bi] : 0; bi++; }
      }
    }
    up = !up;
  }
  let best = null, bestScore = Infinity;
  for (let m = 0; m < 8; m++) {
    const mat = base.map((r) => r.slice());
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) if (!isFunc[r][c]) {
      const inv = [ (r+c)%2===0, r%2===0, c%3===0, (r+c)%3===0, (Math.floor(r/2)+Math.floor(c/3))%2===0, (r*c)%2+(r*c)%3===0, (((r*c)%2)+((r*c)%3))%2===0, (((r+c)%2)+((r*c)%3))%2===0 ][m];
      if (inv) mat[r][c] ^= 1;
    }
    let remF = m << 10;
    for (let i = 4; i >= 0; i--) if ((remF >>> (i + 10)) & 1) remF ^= 0x537 << i;
    const fmt = ((m << 10) | remF) ^ 0x5412;
    for (let i = 0; i <= 5; i++) mat[8][i] = (fmt >>> (14 - i)) & 1;
    mat[8][7] = (fmt >>> 8) & 1; mat[8][8] = (fmt >>> 7) & 1; mat[7][8] = (fmt >>> 6) & 1;
    for (let i = 0; i <= 5; i++) mat[5 - i][8] = (fmt >>> (5 - i)) & 1;
    for (let i = 0; i < 7; i++) mat[N - 1 - i][8] = (fmt >>> (14 - i)) & 1;
    for (let i = 0; i < 8; i++) mat[8][N - 8 + i] = (fmt >>> (7 - i)) & 1;
    let sc = 0;
    for (let r = 0; r < N - 1; r++) for (let c = 0; c < N - 1; c++) if (mat[r][c] === mat[r][c+1] && mat[r][c] === mat[r+1][c] && mat[r][c] === mat[r+1][c+1]) sc += 3;
    if (sc < bestScore) { bestScore = sc; best = mat; }
  }
  const margin = 3, vs = N + margin * 2;
  let dPath = "";
  for (let r = 0; r < N; r++) {
    let c = 0;
    while (c < N) {
      if (best[r][c]) { const s = c; while (c < N && best[r][c]) c++; dPath += `M${s + margin} ${r + margin}h${c - s}v1h-${c - s}z`; }
      else c++;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${vs} ${vs}" shape-rendering="crispEdges" style="display:inline-block;background:#ffffff;border:1px solid #cbd5e1;border-radius:6px;"><rect width="${vs}" height="${vs}" fill="#ffffff"/><path d="${dPath}" fill="#000000"/></svg>`;
};

// ═══════════════ VISUALLY-LOSSLESS IMAGE COMPRESSION ENGINE ═══════════════
window.compressImageForDb = async function (file, opts = {}) {
  const maxDim = opts.maxDim || 1200;
  const thumbDim = opts.thumbDim || 360;
  const quality = opts.quality || 0.90;
  const origBytes = file.size || 0;

  const img = await new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const im = new Image();
    im.onload = () => { URL.revokeObjectURL(url); resolve(im); };
    im.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Invalid image file")); };
    im.src = url;
  });

  function renderAtMax(targetMax, q) {
    let w = img.naturalWidth || img.width;
    let h = img.naturalHeight || img.height;
    if (w > targetMax || h > targetMax) {
      const ratio = Math.min(targetMax / w, targetMax / h);
      w = Math.max(1, Math.round(w * ratio));
      h = Math.max(1, Math.round(h * ratio));
    }
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, w, h);
    let dataUrl = canvas.toDataURL("image/webp", q);
    if (!dataUrl.startsWith("data:image/webp")) {
      dataUrl = canvas.toDataURL("image/jpeg", q);
    }
    const approxBytes = Math.round(((dataUrl.split(",")[1] || "").length * 3) / 4);
    return { dataUrl, width: w, height: h, bytes: approxBytes };
  }

  const mainRes = renderAtMax(maxDim, quality);
  const thumbRes = renderAtMax(thumbDim, 0.84);
  const savedPct = origBytes > 0 ? Math.max(0, Math.round(((origBytes - mainRes.bytes) / origBytes) * 100)) : 0;

  return {
    dataUrl: mainRes.dataUrl,
    thumbUrl: thumbRes.dataUrl,
    width: mainRes.width,
    height: mainRes.height,
    bytes: mainRes.bytes,
    originalBytes: origBytes || mainRes.bytes,
    savedPct
  };
};

// ═══════════════ THERMAL PRINTER ENGINE (Web Serial ESC/POS + 80mm/58mm Print Window) ═══════════════
window.ThermalPrinter = (function () {
  let serialPort = null;

  async function connectSerial() {
    if (!("serial" in navigator)) {
      showToast("Direct Web Serial requires Chrome/Edge on Desktop. Using Browser Thermal Print Popup.", "warning");
      return false;
    }
    try {
      serialPort = await navigator.serial.requestPort();
      await serialPort.open({ baudRate: 9600 });
      showToast("USB/Serial Thermal Printer connected!", "success");
      return true;
    } catch (err) {
      if (err?.name !== "NotFoundError") showToast("Printer connect error: " + err.message, "error");
      return false;
    }
  }

  async function sendEscPosLines(lines) {
    if (!serialPort || !serialPort.writable) return false;
    try {
      const encoder = new TextEncoder();
      const writer = serialPort.writable.getWriter();
      const initCmd = new Uint8Array([0x1b, 0x40]); // ESC @ initialize
      const cutCmd = new Uint8Array([0x0a, 0x0a, 0x0a, 0x1d, 0x56, 0x00]); // Feed & Cut
      await writer.write(initCmd);
      await writer.write(encoder.encode(lines.join("\n") + "\n"));
      await writer.write(cutCmd);
      writer.releaseLock();
      return true;
    } catch (_) {
      return false;
    }
  }

  async function printThermalKOT({ kot, items, restaurant, width }) {
    const paperW = width || restaurant?.kot_printer_width || kot?.kot_printer_width || "80mm";
    const cols = paperW === "58mm" ? 32 : 42;
    const hr = "-".repeat(cols);

    // Direct ESC/POS if USB serial thermal printer is connected
    if (serialPort && serialPort.writable) {
      const lines = [
        (restaurant?.name || "SREE AKSHAYA INN").toUpperCase(),
        `*** KITCHEN ORDER TICKET (${kot.kot_number}) ***`,
        hr,
        `Table: ${kot.table_code || "COUNTER"}  Floor: ${kot.floor_name || "-"}`,
        `Round: #${kot.round_no || 1}   Waiter: ${kot.waiter_name || "-"}`,
        `Time : ${new Date(kot.created_at || Date.now()).toLocaleTimeString("en-IN")}`,
        hr,
        "QTY  ITEM",
        hr,
        ...(items || []).map((it) => `${String(it.quantity).padEnd(4)} ${it.item_name}${it.variant && it.variant !== "Regular" ? ` (${it.variant})` : ""}${it.notes ? `\n     >> ${it.notes}` : ""}`),
        hr,
        kot.notes ? `NOTE: ${kot.notes}` : "",
        `PREP SLA: ${restaurant?.prep_sla_minutes || 15} MINS`
      ].filter(Boolean);
      const sent = await sendEscPosLines(lines);
      if (sent) {
        showToast(`${kot.kot_number} sent directly to ESC/POS Thermal Printer!`, "success");
        return;
      }
    }

    const win = window.open("", "_blank", "width=420,height=640");
    if (!win) { showToast("Allow popups to print KOT.", "warning"); return; }

    const itemsHtml = (items || []).map((it) => `
      <tr>
        <td style="font-size:15px;font-weight:900;width:36px;vertical-align:top;">${it.quantity}×</td>
        <td style="font-size:13.5px;font-weight:700;">
          ${esc(it.item_name)} ${it.variant && it.variant !== "Regular" ? `<small>(${esc(it.variant)})</small>` : ""}
          ${it.notes ? `<div style="font-size:11px;font-weight:600;border-left:2px solid #000;padding-left:4px;margin-top:2px;">Note: ${esc(it.notes)}</div>` : ""}
        </td>
      </tr>
    `).join("");

    win.document.write(`<!DOCTYPE html><html><head><title>${esc(kot.kot_number)}</title>
      <style>
        @page { size: ${paperW} auto; margin: 2mm; }
        body { font-family: 'Courier New', monospace; width: ${paperW === "58mm" ? "54mm" : "74mm"}; margin: 0 auto; padding: 4px; color: #000; }
        .center { text-align: center; }
        .line { border-top: 1px dashed #000; margin: 6px 0; }
        table { width: 100%; border-collapse: collapse; }
        td { padding: 3px 0; }
        @media screen { .no-print { text-align: center; margin-bottom: 10px; } }
        @media print { .no-print { display: none; } }
      </style></head><body>
      <div class="no-print"><button onclick="window.print()" style="padding:7px 14px;font-weight:bold;cursor:pointer;">🖨️ Print KOT (${paperW})</button></div>
      <div class="center">
        <div style="font-size:14px;font-weight:900;">${esc(restaurant?.name || "SREE AKSHAYA INN")}</div>
        <div style="font-size:15px;font-weight:900;margin-top:2px;">KITCHEN ORDER TICKET</div>
        <div style="font-size:16px;font-weight:900;border:2px solid #000;display:inline-block;padding:2px 8px;margin-top:4px;">${esc(kot.kot_number)} (Round #${kot.round_no || 1})</div>
      </div>
      <div class="line"></div>
      <div style="font-size:12.5px;font-weight:700;">TABLE: ${esc(kot.table_code || "COUNTER")} &nbsp;|&nbsp; ${esc(kot.floor_name || "")}</div>
      <div style="font-size:11.5px;">Waiter: ${esc(kot.waiter_name || "Staff")}</div>
      <div style="font-size:11.5px;">Time: ${new Date(kot.created_at || Date.now()).toLocaleString("en-IN")}</div>
      <div class="line"></div>
      <table>${itemsHtml}</table>
      <div class="line"></div>
      ${kot.notes ? `<div style="font-size:12px;font-weight:700;">KITCHEN NOTE: ${esc(kot.notes)}</div><div class="line"></div>` : ""}
      <div class="center" style="font-size:11px;font-weight:700;">Prep Target: ${restaurant?.prep_sla_minutes || 15} mins • Do Not Discard</div>
      <script>setTimeout(() => { window.print(); }, 250);</script>
    </body></html>`);
    win.document.close();
  }

  function printThermalReceipt({ bill, items, payments, restaurant, loyalty, width }) {
    const paperW = width || restaurant?.kot_printer_width || "80mm";
    const win = window.open("", "_blank", "width=440,height=740");
    if (!win) { showToast("Allow popups to print receipt.", "warning"); return; }

    const upiStr = restaurant?.upi_id
      ? `upi://pay?pa=${encodeURIComponent(restaurant.upi_id)}&pn=${encodeURIComponent(restaurant.name || "Restaurant")}&am=${Number(bill.grand_total).toFixed(2)}&cu=INR`
      : "";
    const qrSvg = upiStr && window.generateQRCodeSVG ? window.generateQRCodeSVG(upiStr, 110) : "";

    const lc = loyalty?.card;
    const lp = loyalty?.program || {};
    const loyaltyPassUrl = lc && window.location?.origin
      ? `${window.location.origin}/card.html?c=${encodeURIComponent(lc.card_code)}&t=${encodeURIComponent(lc.card_token)}`
      : "";
    const loyaltyQrSvg = loyaltyPassUrl && window.generateQRCodeSVG ? window.generateQRCodeSVG(loyaltyPassUrl, 108) : "";

    const rowsHtml = (items || []).map((it) => `
      <tr>
        <td>${esc(it.item_name)}<br><small>${it.quantity} × ₹${Number(it.unit_price).toFixed(2)}</small></td>
        <td style="text-align:right;vertical-align:top;font-weight:700;">₹${Number(it.line_total).toFixed(2)}</td>
      </tr>
    `).join("");

    win.document.write(`<!DOCTYPE html><html><head><title>${esc(bill.bill_number)}</title>
      <style>
        @page { size: ${paperW} auto; margin: 2mm; }
        body { font-family: 'Courier New', monospace; width: ${paperW === "58mm" ? "54mm" : "74mm"}; margin: 0 auto; padding: 6px; color: #000; font-size: 12px; }
        .center { text-align: center; }
        .line { border-top: 1px dashed #000; margin: 6px 0; }
        table { width: 100%; border-collapse: collapse; }
        td { padding: 3px 0; }
        @media print { .no-print { display: none; } }
      </style></head><body>
      <div class="no-print" style="text-align:center;margin-bottom:8px;"><button onclick="window.print()" style="padding:6px 14px;font-weight:bold;cursor:pointer;">🖨️ Print Receipt (${paperW})</button></div>
      <div class="center">
        <div style="font-size:15px;font-weight:900;">${esc(restaurant?.name || "Sree Akshaya Inn")}</div>
        <div style="font-size:10.5px;">${esc(restaurant?.address || "")}</div>
        <div style="font-size:10.5px;">Ph: ${esc(restaurant?.phone || "")}</div>
        ${restaurant?.gstin ? `<div style="font-size:10.5px;">GSTIN: ${esc(restaurant.gstin)}</div>` : ""}
      </div>
      <div class="line"></div>
      <div><strong>Bill:</strong> ${esc(bill.bill_number)} &nbsp; <strong>Table:</strong> ${esc(bill.table_code || "Takeaway")}</div>
      <div><strong>Guest:</strong> ${esc(bill.customer_name || "Guest")} ${bill.customer_phone ? `(${esc(bill.customer_phone)})` : ""}</div>
      <div><strong>Date:</strong> ${new Date(bill.created_at || Date.now()).toLocaleString("en-IN")}</div>
      <div class="line"></div>
      <table>${rowsHtml}</table>
      <div class="line"></div>
      <table>
        <tr><td>Subtotal</td><td style="text-align:right;">₹${Number(bill.subtotal).toFixed(2)}</td></tr>
        ${Number(bill.discount_amount) > 0 ? `<tr><td>Discount</td><td style="text-align:right;">-₹${Number(bill.discount_amount).toFixed(2)}</td></tr>` : ""}
        <tr><td>CGST</td><td style="text-align:right;">₹${Number(bill.cgst_amount).toFixed(2)}</td></tr>
        <tr><td>SGST</td><td style="text-align:right;">₹${Number(bill.sgst_amount).toFixed(2)}</td></tr>
        ${Number(bill.service_charge) > 0 ? `<tr><td>Service Charge</td><td style="text-align:right;">₹${Number(bill.service_charge).toFixed(2)}</td></tr>` : ""}
        <tr style="font-size:15px;font-weight:900;"><td>GRAND TOTAL</td><td style="text-align:right;">₹${Number(bill.grand_total).toFixed(2)}</td></tr>
      </table>
      <div class="line"></div>
      <div><strong>Paid (${esc(bill.payment_mode || "cash").toUpperCase()}):</strong> ₹${Number(bill.paid_amount).toFixed(2)}</div>
      ${qrSvg ? `<div class="center" style="margin-top:8px;">${qrSvg}<div style="font-size:10px;margin-top:3px;">UPI: ${esc(restaurant.upi_id)}</div></div>` : ""}
      ${lc ? `<div class="line"></div>
        <div class="center" style="margin-top:6px;">
          <div style="font-size:11.5px;font-weight:900;">🎁 ${esc(lp.program_name || "ROYAL BIRYANI CLUB")}</div>
          <div style="font-size:11px;margin:2px 0;">Stamps: <strong>${lc.stamps_count}/${lp.stamps_required || 6}</strong> ${lc.rewards_available > 0 ? `(★ ${lc.rewards_available} FREE REWARD READY!)` : ""}</div>
          ${loyaltyQrSvg ? `${loyaltyQrSvg}<div style="font-size:9.5px;margin-top:2px;">Scan to add Loyalty Card to Apple/Google Wallet</div>` : ""}
        </div>` : ""}
      <div class="center" style="margin-top:8px;font-size:11px;font-weight:700;">THANK YOU! VISIT AGAIN</div>
      <div class="center" style="margin-top:4px;font-size:9.5px;">Powered by Inspenox</div>
      <script>setTimeout(() => { window.print(); }, 250);</script>
    </body></html>`);
    win.document.close();
  }

  return { connectSerial, isConnected: () => Boolean(serialPort && serialPort.writable), printThermalKOT, printThermalReceipt };
})();

// ═══════════════ MODULE ROUTING & RBAC ═══════════════
window.moduleRoutes = window.moduleRoutes || {};
window.registerModuleRoute = function (keys, renderFn) {
  (Array.isArray(keys) ? keys : [keys]).forEach((k) => { window.moduleRoutes[k] = renderFn; });
  if (activeTab && (Array.isArray(keys) ? keys.includes(activeTab) : keys === activeTab)) {
    const ca = document.getElementById("contentArea");
    if (ca) window.renderModuleTab(activeTab, ca);
  }
};

window.renderModuleTab = async function (tabKey, container) {
  const fn = window.moduleRoutes[tabKey];
  if (typeof fn === "function") {
    await fn(tabKey, container);
  } else {
    container.innerHTML = `<div class="card"><h3>Loading ${esc(tabKey)}...</h3></div>`;
  }
};

window.hasMenuAccess = function (menuKey) {
  if (!menuKey) return false;
  const u = window.currentUser || currentUser;
  if (!u) return false;
  if (String(u.role).toLowerCase() === "superadmin") return true;
  if (["gen_settings", "gen_security", "gen_notifications"].includes(menuKey)) return true;
  return (window.currentMenus || currentMenus || []).some((m) => m.menu_key === menuKey);
};

window.renderModuleSubTabsBar = function (allTabs, activeKey) {
  const permitted = allTabs.filter((t) => window.hasMenuAccess(t.key));
  if (!permitted.length) {
    return {
      html: `<div class="card" style="text-align:center;padding:36px;"><h3>🚫 Access Restricted</h3><p style="color:var(--text3);">Contact Superadmin to enable menu permissions for your role.</p></div>`,
      activeKey: null
    };
  }
  const active = permitted.find((t) => t.key === activeKey) || permitted[0];
  return {
    html: `<div class="sub-tabs-bar">${permitted.map((t) => `<button type="button" class="sub-tab ${t.key === active.key ? "active" : ""}" data-tabkey="${t.key}">${t.icon || ""} ${esc(t.label)}</button>`).join("")}</div>`,
    activeKey: active.key
  };
};

function renderSidebar() {
  const nav = document.getElementById("sidebarNav");
  if (!nav) return;
  const catsMap = new Map();
  for (const m of currentMenus) {
    if (!catsMap.has(m.category_key)) {
      catsMap.set(m.category_key, { key: m.category_key, label: m.category_label, icon: m.category_icon, items: [] });
    }
    catsMap.get(m.category_key).items.push(m);
  }
  let html = "";
  for (const cat of catsMap.values()) {
    const isOpen = cat.items.some((m) => m.menu_key === activeTab) || catsMap.size <= 3;
    html += `
      <div class="nav-group ${isOpen ? "is-open" : ""}" data-cat="${esc(cat.key)}">
        <button type="button" class="nav-category">
          <span>${esc(cat.icon || "")} ${esc(cat.label)}</span>
          <span class="nav-cat-chevron">▸</span>
        </button>
        <div class="nav-group-items">
          ${cat.items.map((m) => `
            <a href="#${esc(m.menu_key)}" class="nav-item ${m.menu_key === activeTab ? "active" : ""}" data-tab="${esc(m.menu_key)}">
              <span>${esc(m.icon || "")}</span><span>${esc(m.menu_label)}</span>
            </a>
          `).join("")}
        </div>
      </div>
    `;
  }
  nav.innerHTML = html;

  nav.querySelectorAll(".nav-category").forEach((btn) => {
    btn.addEventListener("click", () => {
      const grp = btn.closest(".nav-group");
      const wasOpen = grp.classList.contains("is-open");
      nav.querySelectorAll(".nav-group").forEach((g) => g.classList.remove("is-open"));
      if (!wasOpen) grp.classList.add("is-open");
    });
  });
  nav.querySelectorAll(".nav-item[data-tab]").forEach((a) => {
    a.addEventListener("click", (e) => {
      e.preventDefault();
      switchTab(a.dataset.tab);
    });
  });
}

function switchTab(tabKey) {
  if (!window.hasMenuAccess(tabKey)) {
    const fallback = currentMenus[0]?.menu_key;
    if (fallback && fallback !== tabKey) return switchTab(fallback);
    return;
  }
  activeTab = tabKey;
  localStorage.setItem("ipos_current_route", tabKey);
  if (location.hash !== `#${tabKey}`) try { history.replaceState(null, "", `#${tabKey}`); } catch (_) {}

  document.querySelectorAll(".nav-item[data-tab]").forEach((el) => {
    const isAct = el.dataset.tab === tabKey;
    el.classList.toggle("active", isAct);
    if (isAct) el.closest(".nav-group")?.classList.add("is-open");
  });
  const activeMenuObj = currentMenus.find((m) => m.menu_key === tabKey);
  document.getElementById("pageTitle").textContent = activeMenuObj ? activeMenuObj.menu_label : tabKey;

  document.getElementById("sidebar")?.classList.remove("open");
  document.getElementById("sidebarOverlay")?.classList.remove("open");

  const ca = document.getElementById("contentArea");
  ca.classList.remove("tab-anim");
  void ca.offsetWidth;
  ca.classList.add("tab-anim");
  ca.innerHTML = `<div class="loading-spinner"><div class="spinner"></div> Loading...</div>`;
  window.renderModuleTab(tabKey, ca);
}
window.switchTab = switchTab;

function renderRestaurantSwitcher() {
  const wrap = document.getElementById("restaurantSwitcher");
  const sel = document.getElementById("restaurantSelect");
  if (!wrap || !sel) return;
  if (String(currentUser?.role).toLowerCase() !== "superadmin" || !currentRestaurants.length) {
    wrap.style.display = "none";
    return;
  }
  wrap.style.display = "block";
  sel.innerHTML = `<option value="all">🏪 All Restaurants</option>` +
    currentRestaurants.map((r) => `<option value="${r.id}">${esc(r.name)} (${esc(r.city || "")})</option>`).join("");
  sel.value = selectedRestaurantId;
  sel.onchange = () => {
    window.selectedRestaurantId = selectedRestaurantId = sel.value;
    localStorage.setItem("ipos_selected_restaurant", selectedRestaurantId);
    if (activeTab) switchTab(activeTab);
  };
}

function renderTopbarActions() {
  const wrap = document.getElementById("topbarQuickActions");
  const posBtn = document.getElementById("topbarQuickPosBtn");
  const qrBtn = document.getElementById("topbarQrReviewBtn");
  if (!wrap || !posBtn || !qrBtn) return;

  const canPos = window.hasMenuAccess("pos_billing");
  const canQr = window.hasMenuAccess("pos_qr_review");
  posBtn.style.display = canPos ? "inline-flex" : "none";
  qrBtn.style.display = canQr ? "inline-flex" : "none";
  wrap.style.display = canPos || canQr ? "inline-flex" : "none";

  posBtn.onclick = () => switchTab("pos_billing");
  qrBtn.onclick = () => switchTab("pos_qr_review");
}

// ═══════════════ LIVE QR QUEUE & NOTIFICATIONS POLLER ═══════════════
let lastQrPendingCount = 0;
async function pollLiveSignals() {
  if (!getToken()) return;
  try {
    if (window.hasMenuAccess("pos_qr_review")) {
      const restParam = window.getEffectiveRestaurantId();
      const res = await fetch(`${API_BASE}/orders?action=pending-review-list&restaurant_id=${restParam}`, { headers: authHeaders() });
      const data = await res.json();
      if (data.success) {
        const cnt = (data.orders || []).length;
        const badge = document.getElementById("topbarQrCount");
        if (badge) {
          badge.textContent = cnt;
          badge.style.display = cnt > 0 ? "inline-block" : "none";
        }
        if (cnt > lastQrPendingCount) {
          showToast(`📲 New QR table order received (${cnt} waiting review)!`, "warning");
        }
        lastQrPendingCount = cnt;
      }
    }
    const nRes = await fetch(`${API_BASE}/notifications?action=poll&limit=15`, { headers: authHeaders() });
    const nData = await nRes.json();
    if (nData.success) {
      const unread = nData.summary?.unread || 0;
      const badge = document.getElementById("notifUnreadBadge");
      if (badge) {
        badge.textContent = unread;
        badge.style.display = unread > 0 ? "inline-block" : "none";
      }
      window._latestNotifications = nData.notifications || [];
    }
  } catch (_) {}
}

function toggleNotifDrawer() {
  const wrap = document.getElementById("notifBellWrap");
  const existing = document.getElementById("notifDrawer");
  if (existing) { existing.remove(); return; }
  const drawer = document.createElement("div");
  drawer.id = "notifDrawer";
  drawer.className = "notif-drawer";
  const items = window._latestNotifications || [];
  drawer.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
      <strong>🔔 Alerts &amp; Activity</strong>
      <button type="button" class="btn btn-xs btn-secondary" id="notifMarkAllBtn">Mark all read</button>
    </div>
    ${items.length === 0
      ? `<div style="padding:20px;text-align:center;color:var(--text3);font-size:12.5px;">No notifications yet.</div>`
      : items.map((n) => `
          <div style="padding:8px;border-bottom:1px solid var(--border);cursor:pointer;opacity:${n.is_read ? 0.65 : 1};" data-route="${esc(n.target_route || "gen_notifications")}" data-nid="${n.id}">
            <div style="font-size:12.5px;font-weight:700;">${esc(n.icon || "🔔")} ${esc(n.title)}</div>
            <div style="font-size:11.5px;color:var(--text3);margin-top:2px;">${esc(n.message)}</div>
          </div>
        `).join("")}
  `;
  wrap.appendChild(drawer);
  drawer.querySelector("#notifMarkAllBtn")?.addEventListener("click", async () => {
    await fetch(`${API_BASE}/notifications?action=mark-all-read`, { method: "POST", headers: authHeaders() });
    drawer.remove();
    pollLiveSignals();
  });
  drawer.querySelectorAll("[data-route]").forEach((el) => {
    el.addEventListener("click", () => {
      drawer.remove();
      switchTab(el.dataset.route);
    });
  });
}

// ═══════════════ SESSION TIMEOUT (10 MIN INACTIVITY, SUPERADMIN EXEMPT) ═══════════════
function initSessionTimeout() {
  if (!currentUser || String(currentUser.role).toLowerCase() === "superadmin") {
    localStorage.removeItem("ipos_session_expires_at");
    return;
  }
  const TIMEOUT_MS = 600 * 1000;
  const reset = () => localStorage.setItem("ipos_session_expires_at", String(Date.now() + TIMEOUT_MS));
  reset();
  ["click", "keydown", "mousemove", "scroll"].forEach((evt) => window.addEventListener(evt, reset, { passive: true }));
  setInterval(() => {
    const exp = parseInt(localStorage.getItem("ipos_session_expires_at") || "0", 10);
    if (exp && Date.now() >= exp) {
      sessionStorage.setItem("ipos_session_expired", "Logged out due to 10 minutes of inactivity.");
      logout(true);
    }
  }, 4000);
}

function clearLocalAuthSession() {
  localStorage.removeItem("ipos_token");
  localStorage.removeItem("ipos_user");
  localStorage.removeItem("ipos_current_route");
  localStorage.removeItem("ipos_session_expires_at");
}

async function logout(isAuto = false) {
  await fetch(`${API_BASE}/auth?action=logout`, { method: "POST", credentials: "same-origin", headers: authHeaders() }).catch(() => {});
  clearLocalAuthSession();
  if (!isAuto) sessionStorage.removeItem("ipos_session_expired");
  window.location.replace("/admin/");
}
window.logout = logout;

// ═══════════════ BOOTSTRAP ═══════════════
function loadModules() {
  const ver = "20261226_v6";
  const files = [
    "/admin/modules/super-panel.js",
    "/admin/modules/analytics.js",
    "/admin/modules/pos.js",
    "/admin/modules/floors.js",
    "/admin/modules/inventory.js",
    "/admin/modules/staff.js",
    "/admin/modules/settings.js",
    "/admin/modules/notifications.js"
  ];
  files.forEach((src) => {
    if (!document.querySelector(`script[src^="${src}"]`)) {
      const s = document.createElement("script");
      s.src = `${src}?v=${ver}`;
      s.async = false;
      document.head.appendChild(s);
    }
  });
}

(function initUIControls() {
  const themeBtn = document.getElementById("themeToggleBtn");
  const saved = localStorage.getItem("ipos_theme") || "dark";
  function applyTheme(t) {
    document.documentElement.setAttribute("data-theme", t);
    localStorage.setItem("ipos_theme", t);
    if (themeBtn) themeBtn.innerHTML = t === "dark" ? "☀️ Light" : "🌙 Dark";
  }
  applyTheme(saved);
  themeBtn?.addEventListener("click", () => {
    applyTheme((document.documentElement.getAttribute("data-theme") || "dark") === "dark" ? "light" : "dark");
  });

  on("menuToggle", "click", () => {
    if (window.innerWidth <= 1024) {
      document.getElementById("sidebar")?.classList.toggle("open");
      document.getElementById("sidebarOverlay")?.classList.toggle("open");
    } else {
      document.body.classList.toggle("sidebar-collapsed");
    }
  });
  on("sidebarClose", "click", () => {
    document.getElementById("sidebar")?.classList.remove("open");
    document.getElementById("sidebarOverlay")?.classList.remove("open");
  });
  on("sidebarOverlay", "click", () => {
    document.getElementById("sidebar")?.classList.remove("open");
    document.getElementById("sidebarOverlay")?.classList.remove("open");
  });
  on("logoutBtn", "click", () => logout(false));
  on("sidebarLogoutBtn", "click", () => logout(false));
  on("notifBellBtn", "click", (e) => { e.stopPropagation(); toggleNotifDrawer(); });

  const dEl = document.getElementById("topbarDate");
  if (dEl) dEl.textContent = new Date().toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
})();

async function initDashboard() {
  if (!getToken()) { window.location.replace("/admin/"); return; }
  try {
    const res = await fetch(`${API_BASE}/auth/me`, { credentials: "same-origin", headers: authHeaders() });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) {
      if (res.status >= 500) {
        const area = document.getElementById("contentArea");
        if (area) {
          area.innerHTML = `<div class="card" style="max-width:460px;margin:48px auto;padding:24px;text-align:center;">
            <h3>Unable to reach server (HTTP ${res.status})</h3>
            <p style="color:var(--text3);margin:8px 0 16px;">${esc(data.error || "Please try again in a moment.")}</p>
            <div style="display:flex;gap:10px;justify-content:center;">
              <button type="button" class="btn btn-primary" onclick="location.reload()">Retry</button>
              <button type="button" class="btn btn-secondary" id="dashResetLoginBtn">Back to Sign In</button>
            </div>
          </div>`;
          document.getElementById("dashResetLoginBtn")?.addEventListener("click", () => {
            clearLocalAuthSession();
            window.location.replace("/admin/");
          });
        }
        return;
      }
      clearLocalAuthSession();
      window.location.replace("/admin/");
      return;
    }

    window.currentUser = currentUser = data.user;
    window.currentMenus = currentMenus = data.menus || [];
    window.currentRestaurants = currentRestaurants = data.restaurants || [];

    document.getElementById("userName").textContent = currentUser.full_name || currentUser.username;
    document.getElementById("userRole").textContent = currentUser.role;
    document.getElementById("headerAvatar").textContent = (currentUser.full_name || currentUser.username || "U")[0].toUpperCase();
    document.getElementById("brandTitleText").textContent = currentUser.restaurant_name || "iPOS Platform";
    document.getElementById("portalLabel").textContent = currentUser.role === "superadmin" ? "Superadmin Cloud" : "Store POS";

    renderRestaurantSwitcher();
    renderTopbarActions();
    loadModules();

    const hashRoute = location.hash.replace(/^#/, "");
    const savedRoute = localStorage.getItem("ipos_current_route");
    const firstPermitted = currentMenus[0]?.menu_key || "gen_settings";
    const startRoute =
      (hashRoute && window.hasMenuAccess(hashRoute) && hashRoute) ||
      (savedRoute && window.hasMenuAccess(savedRoute) && savedRoute) ||
      firstPermitted;

    activeTab = startRoute;
    renderSidebar();
    switchTab(startRoute);
    initSessionTimeout();
    pollLiveSignals();
    setInterval(pollLiveSignals, 8000);
  } catch (err) {
    clearLocalAuthSession();
    window.location.replace("/admin/");
  }
}

initDashboard();
