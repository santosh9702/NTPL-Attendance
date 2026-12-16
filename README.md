# NTPL Attendance Manager (PWA + Express + Supabase)

## Run

```bash
npm install
npm start            # http://localhost:3000
```

Requires Node 22.13+ (uses the built-in `node:sqlite`, so no native modules to compile). Data lives in `data/ntpl.db` (SQLite, WAL mode). Env vars: `PORT` (default 3000), `DB_PATH`.
On first start the 7 original employees are seeded.

## Features

- Daily register with **Now** buttons for in/out time (In-now also marks Present), prev/next day, bulk status, Sundays/holiday auto-fill
- **Late** and **Overtime** flags from Shift settings (menu ⋮ → Shift settings: start time, grace minutes, work hours)
- **Muster Roll** tab: employees × days for the whole month, with totals; CSV export and landscape print
- Monthly report with Late count and **Payable days** = P + ½·(P/2) + WFH + visits + Sunday + holiday + leave
- Calendar, employee master, backup/restore, offline queue

## Optional PIN

```bash
APP_PIN=1234 npm start      # Windows cmd:  set APP_PIN=1234 && npm start
```
Every `/api` call then requires the PIN (devices are asked once and remember it). Wrong attempts are rate-limited. Use HTTPS if exposing it beyond your LAN.

## Move your old data

In the **old** HTML file: Export Backup. In the new app: menu (⋮) → Import Backup.
The backup format is unchanged, so old files import as-is.

## Install on a phone

Browsers only allow service workers / "Install app" on **HTTPS** (or `localhost`).
A plain `http://192.168.x.x:3000` address will load the app but not install it.
Put it behind HTTPS (Caddy / nginx + Let's Encrypt, or a Cloudflare Tunnel), then:
- Android/Chrome: menu (⋮) → Install app
- iPhone/iPad: Safari → Share → Add to Home Screen

## How offline works

The server (SQLite) is the source of truth. The app also caches data on the device; edits made
offline are queued and sent automatically when the server is reachable again
(badge in the header shows Synced / Syncing / N pending / Offline). If two devices edit the
same field, the last write wins.

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/employees` | list |
| POST | `/api/employees` | add `{id,name,supervisor}` |
| PUT | `/api/employees/:id` | edit (changing the ID moves its history) |
| DELETE | `/api/employees/:id` | remove (attendance history is kept) |
| GET | `/api/records?month=YYYY-MM` | month's records |
| PUT | `/api/records/:empId/:date` | set any of `status,in,out,remarks` |
| POST | `/api/records/bulk` | `{items:[{empId,date}],status,onlyEmpty}` |
| DELETE | `/api/records?month=YYYY-MM` | clear a month |
| GET/PUT | `/api/settings` | shift start, grace minutes, work hours |
| GET | `/api/backup` / POST `/api/restore` | full JSON export / replace-all import |

## Editing the UI

Tailwind is compiled locally (no CDN) into `public/styles.css`. After adding new Tailwind
classes to `public/index.html`, run `npm run build:css`.

## Note

There is no login. Anyone who can reach the URL can read and edit attendance, so keep it on a
private network/VPN or put auth (e.g. basic auth in your reverse proxy) in front of it.

## Supabase setup

1. Supabase Dashboard > SQL Editor > run `supabase/schema.sql`.
2. `cp .env.example .env` and fill `SUPABASE_URL` + `SUPABASE_SERVICE_KEY` (Project Settings > API > service_role).
3. `npm install && npm run migrate` (loads the newest file from `Backup/`), then `npm start`.

The service key stays on the server; tables have RLS enabled with no policies, so the public anon key cannot read them.
