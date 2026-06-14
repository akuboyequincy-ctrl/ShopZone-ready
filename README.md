# ShopZone

A lightweight store dashboard with admin and customer views, real-time WebSocket sync, and order tracking.

## What’s included

- `index.html` — full client-side admin + customer UI
- `server.js` — Node.js backend with Express and WebSocket support
- `package.json` / `package-lock.json` — project dependencies and startup scripts
- `render.yaml` — Render Blueprint configured for the **free** instance type
- `.gitignore` — excludes `node_modules`, environment files, logs, and editor artifacts

## Local setup

1. Open a terminal in the project folder.
2. Install dependencies:

```bash
npm install
```

3. Start the server:

```bash
npm start
```

By default this uses the local `shop-data.json` file for storage. To test against your Neon database locally too, set `DATABASE_URL` before starting (e.g. `DATABASE_URL="postgresql://..." npm start`).

4. Open the app in your browser:

```text
http://localhost:3000
```

## Login credentials

- Admin: `Nii` / `11223344` (default — override with `ADMIN_USERNAME` / `ADMIN_PASSWORD` env vars, see below)
- Customer: any name + valid phone number

## Deploying to Render (free tier)

1. Create a free database on **[Neon](https://neon.tech)** (Postgres, no expiry on the free tier):
   - Sign up, create a project, and copy the connection string shown (it looks like `postgresql://user:password@ep-xxxx.neon.tech/dbname?sslmode=require`).
2. Push this repo to GitHub (see below).
3. In the Render dashboard, click **New → Blueprint** and select your repo. Render reads `render.yaml` and creates a free web service.
4. Render will prompt for the secret env vars marked `sync: false`:
   - `DATABASE_URL` — paste the Neon connection string from step 1.
   - `ADMIN_USERNAME` / `ADMIN_PASSWORD` — your chosen admin login.
   - `CORS_ORIGIN` — leave blank for now, set it to your live URL once you have it.
5. Deploy. On first boot, the database table is created automatically and seeded with the 4 sample products and no orders.

### How storage works on the free tier

Render's free web services have **no persistent disk** — any changes to the filesystem are lost every time the service redeploys, restarts, or spins down, and a free service can be restarted at any time, including after the standard 15-minute inactivity spin-down.

To handle this, the server stores all data (products, orders, customers) in your **Neon Postgres database** whenever `DATABASE_URL` is set — products you add, stock changes, and customer orders are written there on every change and survive restarts, redeploys, and spin-downs indefinitely. If `DATABASE_URL` is not set (e.g. running `npm start` locally), the server falls back to the local `shop-data.json` file, which is fine for development but resets on Render without a database.

**Realistic example:** Monday you add 3 new products and a customer places an order. The site goes quiet overnight and Render spins the instance down. Tuesday morning a customer visits — Render spins up a fresh container, but because `DATABASE_URL` is set, the server loads Monday's products and that order straight from Neon. Nothing is lost.

**Extra safety net — manual backups:** Even with Postgres, it's good practice to keep your own backups:

1. In the admin dashboard's Overview tab, click **⬇️ Download Backup** periodically to save a `shopzone-backup-YYYY-MM-DD.json` file with your current products, orders and customers.
2. If you ever need to restore (e.g. recovering from a mistake or migrating databases), click **⬆️ Restore Backup** and select a backup file.
3. Both buttons require your admin login and call protected `/api/export` and `/api/import` endpoints.

**Neon free tier limits to be aware of:** the free plan includes a generous storage allowance and the database does not expire, but Neon may auto-suspend an idle database after a period of inactivity — the first request after suspension takes a moment longer while it wakes up (similar to Render's own spin-down), then behaves normally.

## How to update this repository on GitHub

Use the Git CLI from the `shop` folder:

1. Initialize Git if needed:

```bash
git init
```

2. Add all files:

```bash
git add .
```

3. Commit the current snapshot:

```bash
git commit -m "Initial ShopZone production-ready version"
```

4. Add your GitHub repo remote:

```bash
git remote add origin https://github.com/<your-username>/<your-repo>.git
```

5. Push to GitHub:

```bash
git branch -M main
 git push -u origin main
```

### Updating the repo later

1. Pull the latest changes:

```bash
git pull --rebase origin main
```

2. Make your changes.
3. Stage and commit:

```bash
git add .
 git commit -m "Describe your update"
```

4. Push:

```bash
git push origin main
```

## Production and security notes

- **Storage:** when `DATABASE_URL` is set, all shop data (products, orders, customers) is stored in Postgres and persists across restarts/redeploys — required for Render's free tier, whose filesystem is ephemeral. Without `DATABASE_URL`, the server falls back to the local `shop-data.json` file (fine for local development only). The `pg` package connects with `ssl: { rejectUnauthorized: false }`, which works with Neon and most hosted Postgres providers.
- **Set `ADMIN_USERNAME` and `ADMIN_PASSWORD` environment variables before deploying** — otherwise the defaults (`Nii` / `11223344`) remain active. Admin login is verified server-side via `POST /api/admin/login` and is rate-limited (5 attempts per 15 minutes per IP). The same credentials and rate limit protect `/api/export` and `/api/import`.
- A `CORS_ORIGIN` environment variable can be set to restrict allowed origins.
- Use HTTPS and a proper reverse proxy when deploying. The server sets `trust proxy` so rate limiting works correctly behind one.
- Do not commit secrets. `.gitignore` already excludes common secret files.
- Review the hardcoded WhatsApp numbers and replace them with your own or remove them if not needed.

## Recommended commands

- Install packages: `npm install`
- Start server: `npm start`
- Run audit: `npm audit --production`

## Notes

- Orders are now normalized and synced via WebSockets.
- The server will fall back to a REST API if WebSocket is unavailable.
- Client-side templates are sanitized to reduce XSS risk.
