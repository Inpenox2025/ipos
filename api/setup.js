const { getSQL } = require("../shared/db");
const { verifySessionToken, hashPassword, ensureSessionSchema } = require("../shared/authSession");
const { safeErrorPayload, generateRandomToken } = require("../shared/sqlSafety");
const { ensureMenuCatalogSynced, seedDefaultRoleMenusForRestaurant } = require("../shared/menuCatalog");
const { ensureSecurityMonitorSchema, withRequestMonitor } = require("../shared/securityMonitor");
const { AUDITED_TABLES, ensureAuditColumnsForTables, ensureAuditLogsSchema } = require("../shared/auditTrail");
const { ensureNotificationsSchema } = require("../shared/notificationCenter");
const { ensureOtpTable } = require("../shared/settingsHandler");
const { SREE_AKSHAYA_RESTAURANT, SEED_CATEGORIES, SEED_DISHES, SEED_FLOORS } = require("../shared/seedMenuData");

module.exports = withRequestMonitor("setup", async function handler(req, res) {
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST" && req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const sql = getSQL();

    let existingUserCount = 0;
    try {
      const cntRows = await sql`SELECT COUNT(*)::int AS cnt FROM users`;
      existingUserCount = parseInt(cntRows[0]?.cnt, 10) || 0;
    } catch (_) {
      existingUserCount = 0;
    }

    if (existingUserCount > 0) {
      const caller = await verifySessionToken(req, sql);
      if (!caller || String(caller.role || "").trim().toLowerCase() !== "superadmin") {
        return res.status(401).json({
          error: "Database already initialized. Superadmin authentication required to run migrations."
        });
      }
    }

    // 1. Restaurants & Multi-Branch Tenancy
    await sql`
      CREATE TABLE IF NOT EXISTS restaurants (
        id SERIAL PRIMARY KEY,
        parent_restaurant_id INT REFERENCES restaurants(id) ON DELETE SET NULL,
        name VARCHAR(255) NOT NULL,
        slug VARCHAR(120) UNIQUE NOT NULL,
        tagline VARCHAR(255),
        gstin VARCHAR(25),
        pan VARCHAR(15),
        fssai_no VARCHAR(30),
        address TEXT,
        city VARCHAR(100),
        state VARCHAR(100),
        state_code VARCHAR(10),
        pincode VARCHAR(15),
        phone VARCHAR(80),
        email VARCHAR(150),
        website VARCHAR(255),
        upi_id VARCHAR(120),
        catering_note TEXT,
        logo_data TEXT,
        gst_rate_default NUMERIC(5,2) DEFAULT 5.00,
        service_charge_pct NUMERIC(5,2) DEFAULT 0.00,
        kot_printer_width VARCHAR(16) DEFAULT '80mm',
        auto_print_kot BOOLEAN DEFAULT true,
        prep_sla_minutes INT DEFAULT 15,
        qr_self_order_enabled BOOLEAN DEFAULT true,
        online_booking_enabled BOOLEAN DEFAULT true,
        is_active BOOLEAN DEFAULT true,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `;

    // 2. RBAC: Roles, Menu Categories, Menus, Role Menu Mappings, Users
    await sql`
      CREATE TABLE IF NOT EXISTS roles (
        id SERIAL PRIMARY KEY,
        restaurant_id INT REFERENCES restaurants(id) ON DELETE CASCADE,
        role_name VARCHAR(50) NOT NULL,
        description TEXT,
        is_system BOOLEAN DEFAULT false,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `;
    await sql`ALTER TABLE roles DROP CONSTRAINT IF EXISTS roles_role_rest_uniq`.catch(() => {});
    await sql`ALTER TABLE roles ADD CONSTRAINT roles_role_rest_uniq UNIQUE (role_name, restaurant_id)`.catch(() => {});

    await sql`
      CREATE TABLE IF NOT EXISTS menu_categories (
        id SERIAL PRIMARY KEY,
        category_key VARCHAR(60) UNIQUE NOT NULL,
        category_label VARCHAR(120) NOT NULL,
        icon VARCHAR(20),
        sort_order INT DEFAULT 0
      )
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS menus (
        id SERIAL PRIMARY KEY,
        category_id INT REFERENCES menu_categories(id) ON DELETE CASCADE,
        menu_key VARCHAR(80) UNIQUE NOT NULL,
        menu_label VARCHAR(120) NOT NULL,
        icon VARCHAR(20),
        sort_order INT DEFAULT 0,
        is_active BOOLEAN DEFAULT true
      )
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS role_menu_mappings (
        id SERIAL PRIMARY KEY,
        restaurant_id INT REFERENCES restaurants(id) ON DELETE CASCADE,
        role_name VARCHAR(50) NOT NULL,
        menu_key VARCHAR(80) NOT NULL,
        menu_label VARCHAR(120),
        menu_icon VARCHAR(20),
        created_at TIMESTAMP DEFAULT NOW()
      )
    `;
    await sql`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_role_menu_uniq
      ON role_menu_mappings(restaurant_id, LOWER(role_name), menu_key)
    `.catch(() => {});

    await sql`
      CREATE TABLE IF NOT EXISTS staff (
        id SERIAL PRIMARY KEY,
        restaurant_id INT REFERENCES restaurants(id) ON DELETE CASCADE,
        staff_code VARCHAR(40),
        full_name VARCHAR(150) NOT NULL,
        role_title VARCHAR(60) DEFAULT 'waiter',
        phone VARCHAR(30),
        email VARCHAR(150),
        salary NUMERIC(12,2) DEFAULT 0,
        shift VARCHAR(40) DEFAULT 'Full Day',
        is_active BOOLEAN DEFAULT true,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        restaurant_id INT REFERENCES restaurants(id) ON DELETE SET NULL,
        staff_id INT REFERENCES staff(id) ON DELETE SET NULL,
        username VARCHAR(100) UNIQUE NOT NULL,
        full_name VARCHAR(150),
        password_hash TEXT NOT NULL,
        email VARCHAR(180),
        phone VARCHAR(30),
        role VARCHAR(50) NOT NULL DEFAULT 'waiter',
        custom_menus_json TEXT,
        is_active BOOLEAN DEFAULT true,
        session_version INT DEFAULT 1,
        last_login_at TIMESTAMP,
        last_logout_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `;

    // 3. Menu Categories, Menu Items (with compressed DB image), Raw Materials & Suppliers
    await sql`
      CREATE TABLE IF NOT EXISTS dish_categories (
        id SERIAL PRIMARY KEY,
        restaurant_id INT REFERENCES restaurants(id) ON DELETE CASCADE,
        name VARCHAR(120) NOT NULL,
        icon VARCHAR(20) DEFAULT '🍲',
        food_type VARCHAR(20) DEFAULT 'mixed',
        description TEXT,
        sort_order INT DEFAULT 0,
        is_active BOOLEAN DEFAULT true,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS menu_items (
        id SERIAL PRIMARY KEY,
        restaurant_id INT REFERENCES restaurants(id) ON DELETE CASCADE,
        category_id INT REFERENCES dish_categories(id) ON DELETE SET NULL,
        sku VARCHAR(40),
        name VARCHAR(180) NOT NULL,
        description TEXT,
        food_type VARCHAR(20) DEFAULT 'veg',
        spice_level VARCHAR(20) DEFAULT 'medium',
        price NUMERIC(12,2) NOT NULL DEFAULT 0,
        half_price NUMERIC(12,2),
        gst_rate NUMERIC(5,2) DEFAULT 5.00,
        prep_time_mins INT DEFAULT 15,
        stock_qty INT DEFAULT 100,
        track_stock BOOLEAN DEFAULT false,
        is_available BOOLEAN DEFAULT true,
        is_featured BOOLEAN DEFAULT false,
        show_on_landing BOOLEAN DEFAULT true,
        has_image BOOLEAN DEFAULT false,
        image_data TEXT,
        image_thumb TEXT,
        image_mime VARCHAR(50),
        image_width INT,
        image_height INT,
        image_bytes INT,
        image_original_bytes INT,
        sort_order INT DEFAULT 0,
        is_active BOOLEAN DEFAULT true,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS raw_materials (
        id SERIAL PRIMARY KEY,
        restaurant_id INT REFERENCES restaurants(id) ON DELETE CASCADE,
        name VARCHAR(150) NOT NULL,
        unit VARCHAR(30) DEFAULT 'kg',
        current_qty NUMERIC(12,2) DEFAULT 0,
        min_alert_qty NUMERIC(12,2) DEFAULT 5,
        unit_cost NUMERIC(12,2) DEFAULT 0,
        last_restocked_at TIMESTAMP,
        is_active BOOLEAN DEFAULT true,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS suppliers (
        id SERIAL PRIMARY KEY,
        restaurant_id INT REFERENCES restaurants(id) ON DELETE CASCADE,
        name VARCHAR(180) NOT NULL,
        contact_person VARCHAR(120),
        phone VARCHAR(30),
        email VARCHAR(150),
        gstin VARCHAR(25),
        address TEXT,
        is_active BOOLEAN DEFAULT true,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS purchases (
        id SERIAL PRIMARY KEY,
        restaurant_id INT REFERENCES restaurants(id) ON DELETE CASCADE,
        supplier_id INT REFERENCES suppliers(id) ON DELETE SET NULL,
        bill_no VARCHAR(80),
        purchase_date DATE DEFAULT CURRENT_DATE,
        total_amount NUMERIC(12,2) DEFAULT 0,
        paid_amount NUMERIC(12,2) DEFAULT 0,
        notes TEXT,
        created_by INT,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `;

    // 4. Floors, Tables, QR Tokens & Table Bookings
    await sql`
      CREATE TABLE IF NOT EXISTS floors (
        id SERIAL PRIMARY KEY,
        restaurant_id INT REFERENCES restaurants(id) ON DELETE CASCADE,
        name VARCHAR(120) NOT NULL,
        description TEXT,
        sort_order INT DEFAULT 0,
        is_active BOOLEAN DEFAULT true,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS dining_tables (
        id SERIAL PRIMARY KEY,
        restaurant_id INT REFERENCES restaurants(id) ON DELETE CASCADE,
        floor_id INT REFERENCES floors(id) ON DELETE CASCADE,
        table_code VARCHAR(30) NOT NULL,
        table_name VARCHAR(80),
        capacity INT DEFAULT 4,
        shape VARCHAR(30) DEFAULT 'square',
        status VARCHAR(30) DEFAULT 'available',
        qr_token VARCHAR(80) UNIQUE NOT NULL,
        current_order_id INT,
        assigned_waiter_id INT,
        occupied_since TIMESTAMP,
        is_active BOOLEAN DEFAULT true,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS table_bookings (
        id SERIAL PRIMARY KEY,
        restaurant_id INT REFERENCES restaurants(id) ON DELETE CASCADE,
        booking_code VARCHAR(30) UNIQUE NOT NULL,
        floor_id INT REFERENCES floors(id) ON DELETE SET NULL,
        table_id INT REFERENCES dining_tables(id) ON DELETE SET NULL,
        customer_name VARCHAR(150) NOT NULL,
        customer_phone VARCHAR(30) NOT NULL,
        customer_email VARCHAR(150),
        party_size INT DEFAULT 2,
        booking_date DATE NOT NULL,
        booking_time VARCHAR(20) NOT NULL,
        occasion VARCHAR(80),
        special_requests TEXT,
        status VARCHAR(30) DEFAULT 'confirmed',
        source VARCHAR(30) DEFAULT 'website',
        created_at TIMESTAMP DEFAULT NOW()
      )
    `;

    // 5. Orders, KOT Tickets, Bills, Payments, Customers & Expenses
    await sql`
      CREATE TABLE IF NOT EXISTS customers (
        id SERIAL PRIMARY KEY,
        restaurant_id INT REFERENCES restaurants(id) ON DELETE CASCADE,
        name VARCHAR(150) NOT NULL,
        phone VARCHAR(30) NOT NULL,
        email VARCHAR(150),
        visits_count INT DEFAULT 0,
        total_spent NUMERIC(12,2) DEFAULT 0,
        last_visit_at TIMESTAMP,
        notes TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS orders (
        id SERIAL PRIMARY KEY,
        restaurant_id INT REFERENCES restaurants(id) ON DELETE CASCADE,
        order_number VARCHAR(50) UNIQUE NOT NULL,
        tracking_token VARCHAR(64),
        table_id INT REFERENCES dining_tables(id) ON DELETE SET NULL,
        floor_id INT REFERENCES floors(id) ON DELETE SET NULL,
        customer_id INT REFERENCES customers(id) ON DELETE SET NULL,
        customer_name VARCHAR(150),
        customer_phone VARCHAR(30),
        order_type VARCHAR(30) DEFAULT 'dine_in',
        source VARCHAR(30) DEFAULT 'pos',
        review_status VARCHAR(30) DEFAULT 'approved',
        status VARCHAR(30) DEFAULT 'open',
        payment_status VARCHAR(30) DEFAULT 'unpaid',
        waiter_id INT,
        waiter_name VARCHAR(120),
        reviewed_by INT,
        reviewed_by_name VARCHAR(120),
        reviewed_at TIMESTAMP,
        rejection_reason TEXT,
        notes TEXT,
        subtotal NUMERIC(12,2) DEFAULT 0,
        tax_amount NUMERIC(12,2) DEFAULT 0,
        discount_amount NUMERIC(12,2) DEFAULT 0,
        service_charge NUMERIC(12,2) DEFAULT 0,
        grand_total NUMERIC(12,2) DEFAULT 0,
        created_by INT,
        created_at TIMESTAMP DEFAULT NOW(),
        completed_at TIMESTAMP
      )
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS order_items (
        id SERIAL PRIMARY KEY,
        order_id INT REFERENCES orders(id) ON DELETE CASCADE,
        menu_item_id INT REFERENCES menu_items(id) ON DELETE SET NULL,
        item_name VARCHAR(180) NOT NULL,
        food_type VARCHAR(20) DEFAULT 'veg',
        variant VARCHAR(30) DEFAULT 'Regular',
        quantity INT NOT NULL DEFAULT 1,
        unit_price NUMERIC(12,2) NOT NULL DEFAULT 0,
        gst_rate NUMERIC(5,2) DEFAULT 5.00,
        line_total NUMERIC(12,2) NOT NULL DEFAULT 0,
        notes VARCHAR(255),
        sent_to_kot BOOLEAN DEFAULT false,
        kot_id INT,
        batch_source VARCHAR(30) DEFAULT 'pos',
        review_state VARCHAR(30) DEFAULT 'approved',
        created_at TIMESTAMP DEFAULT NOW()
      )
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS kot_tickets (
        id SERIAL PRIMARY KEY,
        restaurant_id INT REFERENCES restaurants(id) ON DELETE CASCADE,
        order_id INT REFERENCES orders(id) ON DELETE CASCADE,
        kot_number VARCHAR(50) NOT NULL,
        round_no INT DEFAULT 1,
        table_id INT,
        table_code VARCHAR(30),
        floor_name VARCHAR(120),
        order_type VARCHAR(30) DEFAULT 'dine_in',
        waiter_name VARCHAR(120),
        notes TEXT,
        status VARCHAR(30) DEFAULT 'pending',
        print_count INT DEFAULT 0,
        printed_at TIMESTAMP,
        started_at TIMESTAMP,
        ready_at TIMESTAMP,
        served_at TIMESTAMP,
        created_by INT,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS kot_items (
        id SERIAL PRIMARY KEY,
        kot_id INT REFERENCES kot_tickets(id) ON DELETE CASCADE,
        order_item_id INT REFERENCES order_items(id) ON DELETE CASCADE,
        item_name VARCHAR(180) NOT NULL,
        food_type VARCHAR(20) DEFAULT 'veg',
        variant VARCHAR(30) DEFAULT 'Regular',
        quantity INT NOT NULL DEFAULT 1,
        notes VARCHAR(255),
        status VARCHAR(30) DEFAULT 'pending'
      )
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS bills (
        id SERIAL PRIMARY KEY,
        restaurant_id INT REFERENCES restaurants(id) ON DELETE CASCADE,
        order_id INT REFERENCES orders(id) ON DELETE SET NULL,
        bill_number VARCHAR(60) UNIQUE NOT NULL,
        table_id INT,
        table_code VARCHAR(30),
        customer_name VARCHAR(150),
        customer_phone VARCHAR(30),
        customer_gstin VARCHAR(25),
        subtotal NUMERIC(12,2) DEFAULT 0,
        discount_type VARCHAR(20) DEFAULT 'flat',
        discount_value NUMERIC(12,2) DEFAULT 0,
        discount_amount NUMERIC(12,2) DEFAULT 0,
        taxable_amount NUMERIC(12,2) DEFAULT 0,
        cgst_amount NUMERIC(12,2) DEFAULT 0,
        sgst_amount NUMERIC(12,2) DEFAULT 0,
        tax_amount NUMERIC(12,2) DEFAULT 0,
        service_charge NUMERIC(12,2) DEFAULT 0,
        round_off NUMERIC(12,2) DEFAULT 0,
        grand_total NUMERIC(12,2) DEFAULT 0,
        paid_amount NUMERIC(12,2) DEFAULT 0,
        payment_mode VARCHAR(30) DEFAULT 'cash',
        denominations_json TEXT,
        status VARCHAR(30) DEFAULT 'paid',
        void_reason TEXT,
        cashier_id INT,
        cashier_name VARCHAR(120),
        bill_date DATE DEFAULT CURRENT_DATE,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS bill_payments (
        id SERIAL PRIMARY KEY,
        restaurant_id INT REFERENCES restaurants(id) ON DELETE CASCADE,
        bill_id INT REFERENCES bills(id) ON DELETE CASCADE,
        payment_mode VARCHAR(30) NOT NULL,
        amount NUMERIC(12,2) NOT NULL DEFAULT 0,
        transaction_ref VARCHAR(120),
        received_by INT,
        received_by_name VARCHAR(120),
        created_at TIMESTAMP DEFAULT NOW()
      )
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS expenses (
        id SERIAL PRIMARY KEY,
        restaurant_id INT REFERENCES restaurants(id) ON DELETE CASCADE,
        category VARCHAR(80) DEFAULT 'Kitchen Supplies',
        description TEXT NOT NULL,
        amount NUMERIC(12,2) NOT NULL DEFAULT 0,
        payment_mode VARCHAR(30) DEFAULT 'cash',
        expense_date DATE DEFAULT CURRENT_DATE,
        created_by INT,
        created_by_name VARCHAR(120),
        created_at TIMESTAMP DEFAULT NOW()
      )
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS document_sequences (
        id SERIAL PRIMARY KEY,
        restaurant_id INT REFERENCES restaurants(id) ON DELETE CASCADE,
        document_type VARCHAR(40) NOT NULL,
        prefix VARCHAR(30),
        current_number INT DEFAULT 0
      )
    `;
    await sql`ALTER TABLE document_sequences DROP CONSTRAINT IF EXISTS doc_seq_rest_type_uniq`.catch(() => {});
    await sql`ALTER TABLE document_sequences ADD CONSTRAINT doc_seq_rest_type_uniq UNIQUE (restaurant_id, document_type)`.catch(() => {});

    // 6. Supporting system schemas & indexes
    await ensureSessionSchema(sql);
    await ensureOtpTable(sql);
    await ensureNotificationsSchema(sql);
    await ensureAuditLogsSchema(sql);
    await ensureAuditColumnsForTables(sql, "setup", Array.from(AUDITED_TABLES));
    await ensureSecurityMonitorSchema(sql);

    const indexes = [
      `CREATE INDEX IF NOT EXISTS idx_menu_items_rest_cat ON menu_items(restaurant_id, category_id, is_active)`,
      `CREATE INDEX IF NOT EXISTS idx_menu_items_showcase ON menu_items(restaurant_id, is_active, is_available, show_on_landing)`,
      `CREATE INDEX IF NOT EXISTS idx_tables_rest_status ON dining_tables(restaurant_id, status, is_active)`,
      `CREATE INDEX IF NOT EXISTS idx_bookings_rest_date ON table_bookings(restaurant_id, booking_date, status)`,
      `CREATE INDEX IF NOT EXISTS idx_orders_rest_status ON orders(restaurant_id, status, review_status, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_orders_table ON orders(table_id, status)`,
      `CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id, sent_to_kot)`,
      `CREATE INDEX IF NOT EXISTS idx_kot_rest_status ON kot_tickets(restaurant_id, status, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_bills_rest_date ON bills(restaurant_id, bill_date DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_bill_payments_bill ON bill_payments(bill_id)`,
      `CREATE INDEX IF NOT EXISTS idx_expenses_rest_date ON expenses(restaurant_id, expense_date DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_users_rest_active ON users(restaurant_id, is_active)`
    ];
    await Promise.all(indexes.map((q) => Promise.resolve().then(() => sql.unsafe(q)).catch(() => {})));

    // 7. Sync Menu Catalog
    await ensureMenuCatalogSynced(sql, { force: true });

    // 8. Seed Sree Akshaya Inn Family Restaurant on fresh DB
    let restRows = await sql`SELECT id FROM restaurants ORDER BY id ASC LIMIT 1`;
    let seededRestaurantId = restRows[0]?.id || null;

    if (!seededRestaurantId) {
      const r = SREE_AKSHAYA_RESTAURANT;
      const inserted = await sql`
        INSERT INTO restaurants (
          name, slug, tagline, address, city, state, state_code, pincode,
          phone, email, upi_id, catering_note, gst_rate_default, service_charge_pct,
          kot_printer_width, prep_sla_minutes, is_active
        ) VALUES (
          ${r.name}, ${r.slug}, ${r.tagline}, ${r.address}, ${r.city}, ${r.state}, ${r.state_code}, ${r.pincode},
          ${r.phone}, ${r.email}, ${r.upi_id}, ${r.catering_note}, ${r.gst_rate_default}, ${r.service_charge_pct},
          ${r.kot_printer_width}, ${r.prep_sla_minutes}, true
        )
        RETURNING id
      `;
      seededRestaurantId = inserted[0].id;
    }

    await seedDefaultRoleMenusForRestaurant(sql, seededRestaurantId);

    // Seed Categories & 197 Dishes in batched unnest queries
    const existingDishes = await sql`
      SELECT COUNT(*)::int AS cnt FROM menu_items WHERE restaurant_id = ${seededRestaurantId}
    `;
    let dishesSeeded = 0;
    if ((existingDishes[0]?.cnt || 0) === 0) {
      const insertedCats = await sql`
        INSERT INTO dish_categories (restaurant_id, name, icon, food_type, sort_order)
        SELECT ${seededRestaurantId}, v.name, v.icon, v.food_type, v.sort_order
        FROM unnest(
          ${SEED_CATEGORIES.map((c) => c.name)}::text[],
          ${SEED_CATEGORIES.map((c) => c.icon)}::text[],
          ${SEED_CATEGORIES.map((c) => c.food_type)}::text[],
          ${SEED_CATEGORIES.map((c) => c.sort_order)}::int[]
        ) AS v(name, icon, food_type, sort_order)
        RETURNING id, name
      `;
      const catIdByName = new Map(insertedCats.map((c) => [c.name, c.id]));

      const dRest = [], dCat = [], dSku = [], dName = [], dFood = [], dSpice = [], dPrice = [], dFeat = [], dSort = [];
      for (let i = 0; i < SEED_DISHES.length; i++) {
        const [catName, dishName, price, foodType, isFeatured, spiceLevel] = SEED_DISHES[i];
        dRest.push(seededRestaurantId);
        dCat.push(catIdByName.get(catName) || null);
        dSku.push(`SAK-${String(i + 1).padStart(3, "0")}`);
        dName.push(dishName);
        dFood.push(foodType);
        dSpice.push(spiceLevel);
        dPrice.push(price);
        dFeat.push(Boolean(isFeatured));
        dSort.push(i + 1);
      }
      await sql`
        INSERT INTO menu_items (
          restaurant_id, category_id, sku, name, food_type, spice_level,
          price, gst_rate, prep_time_mins, is_available, is_featured, show_on_landing, sort_order
        )
        SELECT v.restaurant_id, v.category_id, v.sku, v.name, v.food_type, v.spice_level,
               v.price, 5.00, 15, true, v.is_featured, true, v.sort_order
        FROM unnest(
          ${dRest}::int[],
          ${dCat}::int[],
          ${dSku}::text[],
          ${dName}::text[],
          ${dFood}::text[],
          ${dSpice}::text[],
          ${dPrice}::numeric[],
          ${dFeat}::boolean[],
          ${dSort}::int[]
        ) AS v(restaurant_id, category_id, sku, name, food_type, spice_level, price, is_featured, sort_order)
      `;
      dishesSeeded = SEED_DISHES.length;
    }

    // Seed Floors & Dining Tables with QR tokens in batched queries
    const existingTables = await sql`
      SELECT COUNT(*)::int AS cnt FROM dining_tables WHERE restaurant_id = ${seededRestaurantId}
    `;
    let tablesSeeded = 0;
    if ((existingTables[0]?.cnt || 0) === 0) {
      const insertedFloors = await sql`
        INSERT INTO floors (restaurant_id, name, description, sort_order)
        SELECT ${seededRestaurantId}, v.name, v.description, v.sort_order
        FROM unnest(
          ${SEED_FLOORS.map((f) => f.name)}::text[],
          ${SEED_FLOORS.map((f) => f.description)}::text[],
          ${SEED_FLOORS.map((f) => f.sort_order)}::int[]
        ) AS v(name, description, sort_order)
        RETURNING id, name
      `;
      const floorIdByName = new Map(insertedFloors.map((f) => [f.name, f.id]));
      const tRest = [], tFloor = [], tCode = [], tName = [], tCap = [], tShape = [], tToken = [];
      for (const f of SEED_FLOORS) {
        const fid = floorIdByName.get(f.name);
        for (const t of f.tables) {
          tRest.push(seededRestaurantId);
          tFloor.push(fid);
          tCode.push(t.code);
          tName.push(t.name);
          tCap.push(t.capacity);
          tShape.push(t.shape);
          tToken.push(generateRandomToken(12));
        }
      }
      await sql`
        INSERT INTO dining_tables (
          restaurant_id, floor_id, table_code, table_name, capacity, shape, status, qr_token
        )
        SELECT v.restaurant_id, v.floor_id, v.table_code, v.table_name, v.capacity, v.shape, 'available', v.qr_token
        FROM unnest(
          ${tRest}::int[],
          ${tFloor}::int[],
          ${tCode}::text[],
          ${tName}::text[],
          ${tCap}::int[],
          ${tShape}::text[],
          ${tToken}::text[]
        ) AS v(restaurant_id, floor_id, table_code, table_name, capacity, shape, qr_token)
      `;
      tablesSeeded = tCode.length;
    }

    // Seed Initial Users if users table is empty
    const existingUsers = await sql`SELECT COUNT(*)::int AS cnt FROM users`;
    let usersSeeded = false;
    if ((existingUsers[0]?.cnt || 0) === 0) {
      const seedAccounts = [
        { username: "superadmin", full_name: "Platform Superadmin", pass: "Admin@123", role: "superadmin", restId: null, email: "superadmin@ipos.local", phone: "9553328899" },
        { username: "akshaya_admin", full_name: "Sree Akshaya Store Admin", pass: "Store@123", role: "storeadmin", restId: seededRestaurantId, email: "manager@sreeakshayainn.in", phone: "8886656111" },
        { username: "cashier1", full_name: "Front Counter Cashier", pass: "Cashier@123", role: "cashier", restId: seededRestaurantId, email: "cashier@sreeakshayainn.in", phone: "9553328899" },
        { username: "waiter1", full_name: "Captain Waiter", pass: "Waiter@123", role: "waiter", restId: seededRestaurantId, email: "waiter@sreeakshayainn.in", phone: "9553328899" },
        { username: "kitchen1", full_name: "Head Chef (KOT)", pass: "Kitchen@123", role: "kitchen", restId: seededRestaurantId, email: "kitchen@sreeakshayainn.in", phone: "9553328899" }
      ];
      const staffAccs = seedAccounts.filter((a) => a.restId);
      const insertedStaff = staffAccs.length > 0
        ? await sql`
          INSERT INTO staff (restaurant_id, staff_code, full_name, role_title, phone, email)
          SELECT * FROM unnest(
            ${staffAccs.map((a) => a.restId)}::int[],
            ${staffAccs.map((a) => a.username.toUpperCase())}::text[],
            ${staffAccs.map((a) => a.full_name)}::text[],
            ${staffAccs.map((a) => a.role)}::text[],
            ${staffAccs.map((a) => a.phone)}::text[],
            ${staffAccs.map((a) => a.email)}::text[]
          ) AS v(restaurant_id, staff_code, full_name, role_title, phone, email)
          RETURNING id, staff_code
        `
        : [];
      const staffIdByCode = new Map(insertedStaff.map((s) => [s.staff_code, s.id]));

      await sql`
        INSERT INTO users (restaurant_id, staff_id, username, full_name, password_hash, email, phone, role, is_active)
        SELECT v.restaurant_id, v.staff_id, v.username, v.full_name, v.password_hash, v.email, v.phone, v.role, true
        FROM unnest(
          ${seedAccounts.map((a) => a.restId)}::int[],
          ${seedAccounts.map((a) => (a.restId ? staffIdByCode.get(a.username.toUpperCase()) || null : null))}::int[],
          ${seedAccounts.map((a) => a.username)}::text[],
          ${seedAccounts.map((a) => a.full_name)}::text[],
          ${seedAccounts.map((a) => hashPassword(a.pass))}::text[],
          ${seedAccounts.map((a) => a.email)}::text[],
          ${seedAccounts.map((a) => a.phone)}::text[],
          ${seedAccounts.map((a) => a.role)}::text[]
        ) AS v(restaurant_id, staff_id, username, full_name, password_hash, email, phone, role)
      `;
      usersSeeded = true;
    }

    return res.status(200).json({
      success: true,
      message: usersSeeded
        ? "iPOS database initialized with Sree Akshaya Inn menu, tables & role accounts."
        : "iPOS database schema & indexes verified successfully.",
      seeded_restaurant_id: seededRestaurantId,
      dishes_seeded: dishesSeeded,
      tables_seeded: tablesSeeded,
      users_seeded: usersSeeded
    });
  } catch (error) {
    console.error("Setup error:", error);
    const rawMsg = String(error?.message || "Unknown setup error")
      .replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, "[REDACTED_DATABASE_URL]");
    return res.status(500).json({
      ...safeErrorPayload("Database setup failed", error),
      error: `Database setup failed: ${rawMsg}`,
      reason: rawMsg,
      code: error?.code || undefined
    });
  }
});
