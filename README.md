# iPOS — Multi-Restaurant Cloud POS, QR Ordering, KOT & Table Management

Cloud POS & Restaurant Hospitality Suite (zero-build frontend + modular vanilla JS SPA + Neon Serverless PostgreSQL + strict security & telemetry) and (Cloudflare Pages/Workers `cf-adapter` + dual Vercel deployment).

Pre-seeded with the complete menu, floors, and catering profile of **Sree Akshaya Inn Family Restaurant** (Ramachandrapuram).

## Key Features
- **Public Showcase & Online Table Booking (`/`, `index.html`)**: Live dish showcase with DB-stored compressed HD photos, category & Veg/Non-Veg/Egg filters, online table booking (`BK-...`) & reservation status lookup.
- **QR Table Self-Ordering (`/menu.html`)**: Printable table QR codes (A4 standees + thermal stickers) generated via standalone ISO/IEC 18004 SVG QR generator. Customers scan, browse, and place orders that enter the Cashier/Waiter review queue.
- **Cashier / Waiter Review & Thermal KOT (`/admin`)**: Incoming QR orders trigger live alerts; Cashiers/Waiters review/edit quantities and approve to generate sequential Kitchen Order Tickets (`KOT-0001`...) printed via Web Serial ESC/POS thermal printer or 80mm/58mm thermal popup.
- **Table & Floor Management**: Real-time visual floor map (`Available`, `Pending QR`, `Occupied`, `Reserved`). Settling a bill in POS automatically frees the table back to `Available` for the next guests.
- **Compressed Lossless-Quality Images in DB**: Client bicubic WebP compression (`window.compressImageForDb`) + binary magic-byte validation (`shared/uploadSecurity.js`) + fast binary streaming (`/api/inventory?action=dish-image`).
- **Superadmin & Store Admin Analytics + Role Menu Control**: Cross-restaurant executive dashboard, store-level analytics dashboard, and granular per-restaurant/per-role/per-user sidebar menu permissions matrix.
- **Dual Cloudflare & Vercel Compatibility**: Runs on Cloudflare Pages/Workers (`wrangler.toml`, `functions/api/[[path]].js`, `lib/cf-adapter.js`), Vercel (`vercel.json`, 9 serverless `api/*.js` functions), and local Express (`dev-server.js`).

## Local Setup
1. Copy `.env.example` to `.env.local` and set `DATABASE_URL` (Neon Postgres) and `JWT_SECRET`.
2. Install dependencies & run local Express server:
   ```bash
   npm install
   npm run dev
   ```
3. Initialize schema & seed data once:
   - Open `http://localhost:3000/admin` and click **First-Time Setup / Initialize DB** (or `POST http://localhost:3000/api/setup`).
4. Cloudflare local dev & deploy:
   ```bash
   npm run cf:dev
   npm run cf:deploy
   ```
5. Vercel deploy:
   ```bash
   vercel --prod
   ```
