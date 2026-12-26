const CATALOG_VERSION = "20261226_ipos_v3";

const MENU_CATEGORIES = [
  { key: "superadmin", label: "Owner & Platform", icon: "🛡️", sort: 0 },
  { key: "analytics", label: "Business Reports", icon: "📊", sort: 1 },
  { key: "pos", label: "Billing & Kitchen Orders", icon: "🍽️", sort: 2 },
  { key: "floors", label: "Tables & Bookings", icon: "🪑", sort: 3 },
  { key: "inventory", label: "Menu & Stock", icon: "📦", sort: 4 },
  { key: "staff", label: "Staff & Expenses", icon: "👥", sort: 5 },
  { key: "general", label: "My Account", icon: "⚙️", sort: 6 }
];

const MENU_ITEMS = [
  // Owner & Platform
  { cat: "superadmin", key: "sa_dashboard", label: "All Branches Overview", icon: "📈", sort: 0 },
  { cat: "superadmin", key: "sa_restaurants", label: "Manage Restaurants", icon: "🏪", sort: 1 },
  { cat: "superadmin", key: "sa_menu_mapping", label: "Staff Access & Permissions", icon: "🔐", sort: 2 },
  { cat: "superadmin", key: "sa_users", label: "Team Logins & Users", icon: "👤", sort: 3 },
  { cat: "superadmin", key: "sa_controls", label: "Printer & Bill Settings", icon: "⚙️", sort: 4 },
  { cat: "superadmin", key: "sa_login_logs", label: "Login History", icon: "🛡️", sort: 5, superadminOnly: true },
  { cat: "superadmin", key: "sa_server_monitor", label: "System Health", icon: "📡", sort: 6, superadminOnly: true },
  { cat: "superadmin", key: "sa_audit_logs", label: "Activity History", icon: "📜", sort: 7, superadminOnly: true },

  // Business Reports
  { cat: "analytics", key: "store_dashboard", label: "Today's Summary", icon: "📊", sort: 0 },
  { cat: "analytics", key: "rpt_sales", label: "Daily Sales Report", icon: "💰", sort: 1 },
  { cat: "analytics", key: "rpt_items", label: "Best Selling Dishes", icon: "🍛", sort: 2 },
  { cat: "analytics", key: "rpt_gst", label: "Tax & GST Summary", icon: "📑", sort: 3 },

  // Billing & Kitchen Orders
  { cat: "pos", key: "pos_billing", label: "Quick Billing", icon: "🧾", sort: 0 },
  { cat: "pos", key: "pos_qr_review", label: "QR Customer Orders", icon: "📲", sort: 1 },
  { cat: "pos", key: "pos_kot", label: "Kitchen Screen (KOT)", icon: "🔥", sort: 2 },
  { cat: "pos", key: "pos_bills", label: "Past Bills & Receipts", icon: "🖨️", sort: 3 },
  { cat: "pos", key: "pos_aggregators", label: "Zomato & Swiggy", icon: "🛵", sort: 4 },

  // Tables & Bookings
  { cat: "floors", key: "tbl_floor_map", label: "Live Table View", icon: "🗺️", sort: 0 },
  { cat: "floors", key: "tbl_manage", label: "Edit Halls & Tables", icon: "🪑", sort: 1 },
  { cat: "floors", key: "tbl_qr_codes", label: "Print Table QR Codes", icon: "📷", sort: 2 },
  { cat: "floors", key: "tbl_bookings", label: "Table Bookings", icon: "📅", sort: 3 },

  // Menu & Stock
  { cat: "inventory", key: "inv_menu_items", label: "Dishes & Photos", icon: "🍲", sort: 0 },
  { cat: "inventory", key: "inv_categories", label: "Food Categories", icon: "🏷️", sort: 1 },
  { cat: "inventory", key: "inv_stock", label: "Raw Ingredients Stock", icon: "🥬", sort: 2 },
  { cat: "inventory", key: "inv_suppliers", label: "Vendors & Purchases", icon: "🚚", sort: 3 },

  // Staff & Expenses
  { cat: "staff", key: "hr_staff", label: "Waiters & Staff", icon: "🧑‍🍳", sort: 0 },
  { cat: "staff", key: "hr_customers", label: "Customer Directory", icon: "🧑", sort: 1 },
  { cat: "staff", key: "acc_expenses", label: "Daily Expenses & Cash", icon: "💸", sort: 2 },

  // My Account
  { cat: "general", key: "gen_settings", label: "My Profile", icon: "👤", sort: 0, grantExistingRolesOnFirstSeed: true },
  { cat: "general", key: "gen_security", label: "Change Password", icon: "🔑", sort: 1, grantExistingRolesOnFirstSeed: true },
  { cat: "general", key: "gen_notifications", label: "Alerts & Notifications", icon: "🔔", sort: 2, grantExistingRolesOnFirstSeed: true }
];

const DEFAULT_ROLE_MENU_MAP = {
  storeadmin: [
    "store_dashboard", "rpt_sales", "rpt_items", "rpt_gst",
    "pos_billing", "pos_qr_review", "pos_kot", "pos_bills", "pos_aggregators",
    "tbl_floor_map", "tbl_manage", "tbl_qr_codes", "tbl_bookings",
    "inv_menu_items", "inv_categories", "inv_stock", "inv_suppliers",
    "hr_staff", "hr_customers", "acc_expenses",
    "gen_settings", "gen_security", "gen_notifications"
  ],
  cashier: [
    "pos_billing", "pos_qr_review", "pos_kot", "pos_bills", "pos_aggregators",
    "tbl_floor_map", "tbl_bookings",
    "hr_customers", "acc_expenses",
    "gen_settings", "gen_security", "gen_notifications"
  ],
  waiter: [
    "pos_qr_review", "pos_billing", "pos_kot", "pos_aggregators",
    "tbl_floor_map", "tbl_bookings",
    "gen_settings", "gen_security", "gen_notifications"
  ],
  kitchen: [
    "pos_kot", "pos_aggregators", "inv_menu_items", "inv_stock",
    "gen_settings", "gen_security", "gen_notifications"
  ],
  inventory: [
    "inv_menu_items", "inv_categories", "inv_stock", "inv_suppliers",
    "rpt_items",
    "gen_settings", "gen_security", "gen_notifications"
  ],
  accountant: [
    "store_dashboard", "rpt_sales", "rpt_items", "rpt_gst",
    "pos_bills", "pos_aggregators", "acc_expenses", "inv_suppliers",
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

      const catsToUpsert = MENU_CATEGORIES.filter((c) => {
        const prev = prevCatMap.get(c.key);
        return !prev || force || prev.category_label !== c.label || prev.icon !== c.icon || Number(prev.sort_order) !== Number(c.sort);
      });

      if (catsToUpsert.length > 0) {
        const upsertedCats = await sql`
          INSERT INTO menu_categories (category_key, category_label, icon, sort_order)
          SELECT * FROM unnest(
            ${catsToUpsert.map((c) => c.key)}::text[],
            ${catsToUpsert.map((c) => c.label)}::text[],
            ${catsToUpsert.map((c) => c.icon)}::text[],
            ${catsToUpsert.map((c) => c.sort)}::int[]
          ) AS v(category_key, category_label, icon, sort_order)
          ON CONFLICT (category_key) DO UPDATE SET
            category_label = EXCLUDED.category_label,
            icon = EXCLUDED.icon,
            sort_order = EXCLUDED.sort_order
          RETURNING id, category_key
        `;
        upsertedCats.forEach((row) => catIdMap.set(row.category_key, row.id));
      }

      const existingMap = new Map(existingMenus.map((m) => [m.menu_key, m]));
      const toInsert = [];
      const toUpdate = [];
      for (const m of MENU_ITEMS) {
        const catId = catIdMap.get(m.cat) || null;
        const prev = existingMap.get(m.key);
        if (!prev) toInsert.push({ ...m, catId });
        else if (force || prev.category_id !== catId || prev.menu_label !== m.label || prev.icon !== m.icon) {
          toUpdate.push({ ...m, catId });
        }
      }

      if (toInsert.length > 0) {
        await sql`
          INSERT INTO menus (category_id, menu_key, menu_label, icon, sort_order)
          SELECT * FROM unnest(
            ${toInsert.map((m) => m.catId)}::int[],
            ${toInsert.map((m) => m.key)}::text[],
            ${toInsert.map((m) => m.label)}::text[],
            ${toInsert.map((m) => m.icon)}::text[],
            ${toInsert.map((m) => m.sort)}::int[]
          ) AS v(category_id, menu_key, menu_label, icon, sort_order)
          ON CONFLICT (menu_key) DO NOTHING
        `;

        // Auto-grant newly introduced POS aggregator screen to core store roles on existing restaurants
        const aggNew = toInsert.find((m) => m.key === "pos_aggregators");
        if (aggNew) {
          const coreRoles = ["storeadmin", "cashier", "waiter", "kitchen", "accountant"];
          await sql`
            INSERT INTO role_menu_mappings (restaurant_id, role_name, menu_key, menu_label, menu_icon)
            SELECT r.id, rl.role_name, ${aggNew.key}, ${aggNew.label}, ${aggNew.icon}
            FROM restaurants r
            CROSS JOIN unnest(${coreRoles}::text[]) AS rl(role_name)
            WHERE NOT EXISTS (
              SELECT 1 FROM role_menu_mappings rmm
              WHERE rmm.restaurant_id = r.id AND LOWER(rmm.role_name) = rl.role_name AND rmm.menu_key = ${aggNew.key}
            )
          `.catch(() => {});
        }
      }

      if (toUpdate.length > 0) {
        await sql`
          UPDATE menus AS m SET
            category_id = v.category_id,
            menu_label = v.menu_label,
            icon = v.icon,
            sort_order = v.sort_order
          FROM unnest(
            ${toUpdate.map((m) => m.key)}::text[],
            ${toUpdate.map((m) => m.catId)}::int[],
            ${toUpdate.map((m) => m.label)}::text[],
            ${toUpdate.map((m) => m.icon)}::text[],
            ${toUpdate.map((m) => m.sort)}::int[]
          ) AS v(menu_key, category_id, menu_label, icon, sort_order)
          WHERE m.menu_key = v.menu_key
        `;
        await sql`
          UPDATE role_menu_mappings AS rmm SET
            menu_label = v.menu_label,
            menu_icon = v.icon
          FROM unnest(
            ${toUpdate.map((m) => m.key)}::text[],
            ${toUpdate.map((m) => m.label)}::text[],
            ${toUpdate.map((m) => m.icon)}::text[]
          ) AS v(menu_key, menu_label, icon)
          WHERE rmm.menu_key = v.menu_key
        `.catch(() => {});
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

  const roleEntries = Object.entries(rolesMeta);
  await sql`
    INSERT INTO roles (restaurant_id, role_name, description, is_system)
    SELECT ${restaurantId}, v.role_name, v.description, true
    FROM unnest(
      ${roleEntries.map(([r]) => r)}::text[],
      ${roleEntries.map(([, d]) => d)}::text[]
    ) AS v(role_name, description)
    ON CONFLICT (role_name, restaurant_id) DO NOTHING
  `.catch(() => {});

  const existingRoles = await sql`
    SELECT DISTINCT LOWER(role_name) AS role_name FROM role_menu_mappings WHERE restaurant_id = ${restaurantId}
  `.catch(() => []);
  const seededSet = new Set(existingRoles.map((r) => r.role_name));

  const mapRest = [];
  const mapRole = [];
  const mapKey = [];
  const mapLabel = [];
  const mapIcon = [];

  for (const [roleName] of roleEntries) {
    if (seededSet.has(roleName)) continue;
    for (const mk of DEFAULT_ROLE_MENU_MAP[roleName] || []) {
      const meta = menuLookup.get(mk);
      if (!meta) continue;
      mapRest.push(restaurantId);
      mapRole.push(roleName);
      mapKey.push(mk);
      mapLabel.push(meta.label);
      mapIcon.push(meta.icon);
    }
  }

  if (mapKey.length > 0) {
    await sql`
      INSERT INTO role_menu_mappings (restaurant_id, role_name, menu_key, menu_label, menu_icon)
      SELECT * FROM unnest(
        ${mapRest}::int[],
        ${mapRole}::text[],
        ${mapKey}::text[],
        ${mapLabel}::text[],
        ${mapIcon}::text[]
      ) AS v(restaurant_id, role_name, menu_key, menu_label, menu_icon)
      ON CONFLICT DO NOTHING
    `.catch(() => {});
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
