const CATALOG_VERSION = "20261226_ipos_v1";

const MENU_CATEGORIES = [
  { key: "superadmin", label: "Superadmin Control", icon: "🛡️", sort: 0 },
  { key: "analytics", label: "Store Analytics & Reports", icon: "📊", sort: 1 },
  { key: "pos", label: "POS, QR Orders & KOT", icon: "🍽️", sort: 2 },
  { key: "floors", label: "Floors, Tables & QR", icon: "🪑", sort: 3 },
  { key: "inventory", label: "Menu & Inventory", icon: "📦", sort: 4 },
  { key: "staff", label: "Staff, Guests & Cash", icon: "👥", sort: 5 },
  { key: "general", label: "Account & Alerts", icon: "⚙️", sort: 6 }
];

const MENU_ITEMS = [
  // Superadmin Control
  { cat: "superadmin", key: "sa_dashboard", label: "Executive Dashboard", icon: "📈", sort: 0 },
  { cat: "superadmin", key: "sa_restaurants", label: "Restaurants & Branches", icon: "🏪", sort: 1 },
  { cat: "superadmin", key: "sa_menu_mapping", label: "Roles & Menu Control", icon: "🔐", sort: 2 },
  { cat: "superadmin", key: "sa_users", label: "User Accounts", icon: "👤", sort: 3 },
  { cat: "superadmin", key: "sa_controls", label: "Thermal & System Settings", icon: "⚙️", sort: 4 },
  { cat: "superadmin", key: "sa_login_logs", label: "Security & Login Logs", icon: "🛡️", sort: 5, superadminOnly: true },
  { cat: "superadmin", key: "sa_server_monitor", label: "Server & API Monitor", icon: "📡", sort: 6, superadminOnly: true },
  { cat: "superadmin", key: "sa_audit_logs", label: "Action & Audit Logs", icon: "📜", sort: 7, superadminOnly: true },

  // Store Analytics & Reports
  { cat: "analytics", key: "store_dashboard", label: "Store Dashboard", icon: "📊", sort: 0 },
  { cat: "analytics", key: "rpt_sales", label: "Sales & Order Reports", icon: "💰", sort: 1 },
  { cat: "analytics", key: "rpt_items", label: "Dish & Category Analytics", icon: "🍛", sort: 2 },
  { cat: "analytics", key: "rpt_gst", label: "GST & Tax Ledger", icon: "📑", sort: 3 },

  // POS, Orders & KOT
  { cat: "pos", key: "pos_billing", label: "Quick POS & Billing", icon: "🧾", sort: 0 },
  { cat: "pos", key: "pos_qr_review", label: "QR Order Review Queue", icon: "📲", sort: 1 },
  { cat: "pos", key: "pos_kot", label: "Kitchen KOT & KDS", icon: "🔥", sort: 2 },
  { cat: "pos", key: "pos_bills", label: "Settled Bills & Invoices", icon: "🖨️", sort: 3 },

  // Floors, Tables & Bookings
  { cat: "floors", key: "tbl_floor_map", label: "Live Floor & Table Map", icon: "🗺️", sort: 0 },
  { cat: "floors", key: "tbl_manage", label: "Manage Floors & Tables", icon: "🪑", sort: 1 },
  { cat: "floors", key: "tbl_qr_codes", label: "Table QR Codes & Print", icon: "📷", sort: 2 },
  { cat: "floors", key: "tbl_bookings", label: "Table Reservations", icon: "📅", sort: 3 },

  // Menu & Inventory
  { cat: "inventory", key: "inv_menu_items", label: "Menu Items & Photos", icon: "🍲", sort: 0 },
  { cat: "inventory", key: "inv_categories", label: "Menu Categories", icon: "🏷️", sort: 1 },
  { cat: "inventory", key: "inv_stock", label: "Kitchen Stock & Raw Items", icon: "🥬", sort: 2 },
  { cat: "inventory", key: "inv_suppliers", label: "Suppliers & Purchases", icon: "🚚", sort: 3 },

  // Staff, Guests & Cash
  { cat: "staff", key: "hr_staff", label: "Staff & Waiters", icon: "🧑‍🍳", sort: 0 },
  { cat: "staff", key: "hr_customers", label: "Guests & Customers", icon: "🧑", sort: 1 },
  { cat: "staff", key: "acc_expenses", label: "Expenses & Cash Drawer", icon: "💸", sort: 2 },

  // General
  { cat: "general", key: "gen_settings", label: "My Profile", icon: "👤", sort: 0, grantExistingRolesOnFirstSeed: true },
  { cat: "general", key: "gen_security", label: "Security & Password Reset", icon: "🔑", sort: 1, grantExistingRolesOnFirstSeed: true },
  { cat: "general", key: "gen_notifications", label: "Notifications Center", icon: "🔔", sort: 2, grantExistingRolesOnFirstSeed: true }
];

const DEFAULT_ROLE_MENU_MAP = {
  storeadmin: [
    "store_dashboard", "rpt_sales", "rpt_items", "rpt_gst",
    "pos_billing", "pos_qr_review", "pos_kot", "pos_bills",
    "tbl_floor_map", "tbl_manage", "tbl_qr_codes", "tbl_bookings",
    "inv_menu_items", "inv_categories", "inv_stock", "inv_suppliers",
    "hr_staff", "hr_customers", "acc_expenses",
    "gen_settings", "gen_security", "gen_notifications"
  ],
  cashier: [
    "pos_billing", "pos_qr_review", "pos_kot", "pos_bills",
    "tbl_floor_map", "tbl_bookings",
    "hr_customers", "acc_expenses",
    "gen_settings", "gen_security", "gen_notifications"
  ],
  waiter: [
    "pos_qr_review", "pos_billing", "pos_kot",
    "tbl_floor_map", "tbl_bookings",
    "gen_settings", "gen_security", "gen_notifications"
  ],
  kitchen: [
    "pos_kot", "inv_menu_items", "inv_stock",
    "gen_settings", "gen_security", "gen_notifications"
  ],
  inventory: [
    "inv_menu_items", "inv_categories", "inv_stock", "inv_suppliers",
    "rpt_items",
    "gen_settings", "gen_security", "gen_notifications"
  ],
  accountant: [
    "store_dashboard", "rpt_sales", "rpt_items", "rpt_gst",
    "pos_bills", "acc_expenses", "inv_suppliers",
    "gen_settings", "gen_security", "gen_notifications"
  ]
};

let syncedVersion = null;
let inFlightSync = null;

async function ensureMenuCatalogSynced(sql, options = {}) {
  const { force = false } = options;
  if (!force && syncedVersion === CATALOG_VERSION) return;
  if (!force && inFlightSync) return inFlightSync;

  const runSync = async () => {
    try {
      const [existingCats, existingMenus] = await Promise.all([
        sql`SELECT id, category_key, category_label, icon, sort_order FROM menu_categories`,
        sql`SELECT menu_key, menu_label, icon, category_id, sort_order FROM menus`
      ]);

      const catIdMap = new Map(existingCats.map((c) => [c.category_key, c.id]));
      const prevCatMap = new Map(existingCats.map((c) => [c.category_key, c]));

      for (const c of MENU_CATEGORIES) {
        const prev = prevCatMap.get(c.key);
        if (!prev || force || prev.category_label !== c.label || prev.icon !== c.icon || Number(prev.sort_order) !== Number(c.sort)) {
          const rows = await sql`
            INSERT INTO menu_categories (category_key, category_label, icon, sort_order)
            VALUES (${c.key}, ${c.label}, ${c.icon}, ${c.sort})
            ON CONFLICT (category_key) DO UPDATE SET
              category_label = EXCLUDED.category_label,
              icon = EXCLUDED.icon,
              sort_order = EXCLUDED.sort_order
            RETURNING id
          `;
          if (rows[0]) catIdMap.set(c.key, rows[0].id);
        }
      }

      const existingMap = new Map(existingMenus.map((m) => [m.menu_key, m]));
      for (const m of MENU_ITEMS) {
        const catId = catIdMap.get(m.cat) || null;
        const prev = existingMap.get(m.key);
        if (!prev) {
          await sql`
            INSERT INTO menus (category_id, menu_key, menu_label, icon, sort_order)
            VALUES (${catId}, ${m.key}, ${m.label}, ${m.icon}, ${m.sort})
            ON CONFLICT (menu_key) DO NOTHING
          `;
        } else if (force || prev.category_id !== catId || prev.menu_label !== m.label || prev.icon !== m.icon) {
          await sql`
            UPDATE menus SET category_id = ${catId}, menu_label = ${m.label}, icon = ${m.icon}, sort_order = ${m.sort}
            WHERE menu_key = ${m.key}
          `;
        }
      }

      await sql`
        DELETE FROM role_menu_mappings
        WHERE menu_key IN ('sa_login_logs', 'sa_server_monitor', 'sa_audit_logs')
          AND LOWER(role_name) != 'superadmin'
      `.catch(() => {});

      syncedVersion = CATALOG_VERSION;
    } finally {
      inFlightSync = null;
    }
  };

  inFlightSync = runSync();
  return inFlightSync;
}

async function seedDefaultRoleMenusForRestaurant(sql, restaurantId) {
  if (!restaurantId) return;
  const menuLookup = new Map(MENU_ITEMS.map((m) => [m.key, m]));
  const rolesMeta = {
    storeadmin: "Full restaurant store analytics, POS, KOT, inventory & floor control",
    cashier: "Counter POS, QR order review, KOT print, bills & cash drawer",
    waiter: "Floor & table map, QR order review, table ordering & bookings",
    kitchen: "Kitchen Display System (KDS), KOT preparation & dish availability",
    inventory: "Menu items & compressed photo showcase, categories & stock",
    accountant: "Store dashboard, GST & sales reports, expenses & supplier bills"
  };

  for (const [roleName, desc] of Object.entries(rolesMeta)) {
    await sql`
      INSERT INTO roles (restaurant_id, role_name, description, is_system)
      VALUES (${restaurantId}, ${roleName}, ${desc}, true)
      ON CONFLICT (role_name, restaurant_id) DO NOTHING
    `.catch(() => {});

    const existing = await sql`
      SELECT COUNT(*)::int AS cnt FROM role_menu_mappings
      WHERE restaurant_id = ${restaurantId} AND LOWER(role_name) = ${roleName}
    `.catch(() => [{ cnt: 0 }]);

    if ((existing[0]?.cnt || 0) === 0) {
      const keys = DEFAULT_ROLE_MENU_MAP[roleName] || [];
      for (const mk of keys) {
        const meta = menuLookup.get(mk);
        if (!meta) continue;
        await sql`
          INSERT INTO role_menu_mappings (restaurant_id, role_name, menu_key, menu_label, menu_icon)
          VALUES (${restaurantId}, ${roleName}, ${mk}, ${meta.label}, ${meta.icon})
          ON CONFLICT DO NOTHING
        `.catch(() => {});
      }
    }
  }
}

module.exports = {
  CATALOG_VERSION,
  MENU_CATEGORIES,
  MENU_ITEMS,
  DEFAULT_ROLE_MENU_MAP,
  ensureMenuCatalogSynced,
  seedDefaultRoleMenusForRestaurant
};
