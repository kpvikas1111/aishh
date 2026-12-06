# SeatSync — Event Booking & Smart Seat Allocation

A full-stack seat booking system where SQLite is the only source of truth. Every
event card, seat, booking, and audit row is read from `database.db` through a
Flask REST API — there is no mock data in the templates or JavaScript.

Changes made directly in the SQLite CLI appear in the UI on the next refresh or
poll, and seat locking, sold-out transitions, seat release on cancellation, and
the audit trail are all enforced by database triggers.

---

## Stack

| Layer     | Technology |
| --------- | ---------- |
| Backend   | Python 3, Flask 3, `sqlite3` (stdlib), Werkzeug password hashing, Flask sessions |
| Database  | SQLite 3 with foreign keys, CHECK/UNIQUE constraints, and 6 triggers |
| Frontend  | Jinja templates, Tailwind CSS via CDN, vanilla JavaScript modules |
| Testing   | Python smoke test (Flask test client) + manual/browser test matrix |

---

## Quick start

```bash
cd /home/sharvesh/Documents/cca

python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

python init_db.py          # create and seed database.db
python app.py              # http://127.0.0.1:5000
```

To wipe and reseed at any time:

```bash
python init_db.py --reset
```

The server refuses to start if the database is missing and prints the fix.

### Demo accounts

| Role  | Email               | Password  |
| ----- | ------------------- | --------- |
| Admin | `admin@example.com` | `admin123` |
| User  | `user@example.com`  | `user123`  |

The login page has one-click fill buttons for both accounts.

---

## Hosting the demo

### ⚠️ Vercel cannot run this app correctly

SeatSync is not a static site: every booking writes to a real SQLite file
(`database.db`). Vercel runs each request in a serverless function whose
deployment bundle is **read-only**, with only an ephemeral `/tmp` per instance.
That means:

- the bundled `database.db` cannot be written to, so booking/cancel fails; or
- if you copy it to `/tmp`, every instance gets its own copy and everything
  resets when the function recycles — two presenters can even see different data.

The seat map, double-booking trigger, cancellation, and audit trail all need a
**persistent disk**. Deploy to one of these instead:

| Option | Cost | Why |
| ------ | ---- | --- |
| **Render + persistent disk** | Starter plan | `render.yaml` is included; push and click **New → Blueprint** |
| **Docker on any VPS / Fly.io / Railway** | varies | `Dockerfile` + `docker-compose.yml` included; mount a volume at `/data` |
| **PythonAnywhere** | free tier | Persistent filesystem, Flask + SQLite work; upload the repo and set the WSGI file |
| **Your laptop + Cloudflare Tunnel / ngrok** | free | Simplest for a one-off demo; the presenters just open the public URL |

### Render (easiest)

1. Push this repository to GitHub (already done).
2. In Render: **New → Blueprint** → select the repo → **Apply**.
   `render.yaml` creates the web service, generates `SECRET_KEY`, mounts a 1 GB
   disk at `/var/data`, and sets `CCA_DB=/var/data/database.db`.
3. Open the service URL. The first boot runs `python init_db.py --ensure`, which
   seeds the demo data only when the database is missing.

> Render's **free** web services have no disk. Use the Starter plan (or Docker /
> PythonAnywhere) so `database.db` survives restarts and redeploys.

To reset the hosted demo, open the Render shell and run:

```bash
python init_db.py --reset
```

### Docker / any VPS

```bash
docker compose up --build       # http://localhost:8000
```

The named volume keeps `/data/database.db` across restarts. Change
`SECRET_KEY` in `docker-compose.yml` before sharing the URL. The container uses
Gunicorn with **one worker** (threads handle concurrency) so the SQL-log buffer
stays coherent and SQLite writes stay serialised.

```bash
docker compose down             # stop
docker compose down -v          # stop and wipe the demo database
```

### Showing the database to non-technical presenters

The **Database** page in the nav is built for exactly this. No CLI, no terminal:

- live row counts and file size for `database.db`;
- click any of the seven tables to browse its real rows (passwords are hidden);
- **Booked seats**, **All bookings**, **Audit trail**, and **Event availability**
  one-click queries show the rows a booking just created;
- expandable list of the six SQLite triggers, read from `sqlite_master`;
- read-only by design, so a presenter cannot break the demo.

The **SQL log** page remains available for the technical part of the demo.

---

## Five-minute demo script

Run `python init_db.py --reset` first so counts start clean (2 users, 2 venues,
4 events, 104 free seats, 0 bookings, 0 audit rows).

1. **Login as the user** — open the service URL, click the `user@example.com`
   fill button, sign in. The dashboard numbers come from `GET /api/events`, not
   from static markup.
2. **Show the real database** — open **Database** in the nav. Click **Bookings**
   (empty), **Seats**, and expand a trigger. This is the same SQLite file the
   website is using; no mock data anywhere.
3. **Live DB proof (optional)** — on a local/laptop run, leave the dashboard open
   and run
   `sqlite3 database.db "UPDATE Events SET title='Edited live in SQLite' WHERE event_id=1;"`.
   The first card updates on the next 5-second poll. On a hosted demo without a
   shell, skip this step or use the **Database → Advanced query** box to read the
   current rows instead.
4. **Search** — type `comedy` or `mumbai`; the grid narrows without a reload.
5. **Smart allocation** — open an event, set quantity to 3, press
   **Smart auto-allocate**. It selects the first contiguous run in the
   front-most row. Book it; the success dialog shows seats + server-computed
   total.
6. **See what the booking wrote** — open **Database → Booked seats** and
   **All bookings**. The seats are `booked`, the booking row exists, and the
   dashboard count has dropped. This is the cleanest proof for a non-technical
   audience: a click, then rows.
7. **Seat map truth** — refresh the page: the chosen seats are now booked
   (trigger 2 flipped them). In a second browser (or incognito) the same seats
   are unavailable, and booking them manually returns *“Seat is already
   occupied”* from trigger 1.
8. **Cancel + triggers** — go to **My bookings**, cancel the booking. Seats
   return to available and the event flips back from `Sold Out` if it had sold
   out.
9. **Audit trail** — open **Live activity**: the booking/cancel rows were
   written by triggers 5 and 6 with actor, table, record, details, and timestamp.
10. **SQL trace** — open **SQL log**, pause it, then create one more booking in
    another tab and resume. Walk through `BEGIN IMMEDIATE` → `INSERT Bookings` →
    `INSERT Booking_Details` → `COMMIT`, with parameters and timings, then expand
    the trigger definitions panel and open **Live activity** to show what those
    triggers changed. `tail -f sql.log` shows the same lines on disk.
11. **Admin console** — log out, sign in as `admin@example.com`. Create an event
    (pick a venue, rows, seats-per-row); the seat layout is generated in the same
    transaction. Edit the title, then try to delete an event that has a booking:
    the attempt is blocked with a readable 409 by `ON DELETE RESTRICT`.
12. **Mobile** — narrow the browser to ~500 px: nav collapses to a menu, cards
    stack, the seat map and admin table scroll inside their own containers, and
    the page itself never scrolls sideways.

Finish by running `python smoke_test.py` to show all 48 checks green, then
`python init_db.py --reset` to leave the project in seed state.

---

## What you can do

- **Dashboard** — search the catalogue by title, category, venue, or city.
  Shows live seat availability, event status, and polls every 5 seconds while
  the Live switch is on. "Refresh from DB" forces an immediate re-read.
- **Seat map** — click available seats manually (up to 10 per booking), or use
  **Smart auto-allocate** to pick the first contiguous block in the front-most
  row. The selection reconciles against fresh data on every poll.
- **Booking** — totals are computed server-side; confirmed bookings write a
  `Bookings` row, `Booking_Details` rows, and flip seat status inside one
  explicit `BEGIN IMMEDIATE` transaction.
- **My bookings** — full history with confirmed/cancelled status, seat chips,
  totals, and one-click cancellation. Cancelling releases seats via a trigger.
- **Audit log** — every trigger write, newest first, with aggregate stats
  (confirmed/cancelled bookings, revenue, occupancy, top-grossing event). Polls
  every 3 seconds.
- **SQL query log** — a connection wrapper streams every statement the app
  sends to SQLite (with bound parameters and duration) to the terminal, to
  `sql.log`, and to a live `/sql-log` page. API queries and transaction control
  (`BEGIN IMMEDIATE` / `COMMIT`) are all visible, and the page lists the six
  installed trigger definitions.
- **Database explorer** — a read-only, presenter-friendly view of `database.db`:
  browse every table, see live row counts and file size, run one-click queries
  (“Booked seats”, “Audit trail”, “Event availability”), and expand the six
  triggers. Passwords are never returned.
- **Admin console** — create, edit, and delete events. Seat layout is generated
  with the event in the same transaction. Deleting an event referenced by a
  booking is blocked by `ON DELETE RESTRICT` and surfaced as a readable 409.

---

## Project structure

```
cca/
├── app.py               # Flask pages + REST API + transaction helpers
├── init_db.py           # schema creation, seed users/venues/events/seats
├── schema.sql           # tables, constraints, indexes, 6 triggers
├── sql_log.py           # connection wrapper → memory + sql.log + terminal
├── database.db          # generated SQLite database (seed state)
├── smoke_test.py        # end-to-end API/trigger test suite
├── start.sh             # production entrypoint: init + Gunicorn
├── Dockerfile           # container image (persistent volume at /data)
├── docker-compose.yml   # local container run with a named volume
├── render.yaml          # Render blueprint with a persistent disk
├── requirements.txt
├── README.md
├── templates/
│   ├── base.html        # nav, session user, toast root, Tailwind config
│   ├── login.html
│   ├── register.html
│   ├── dashboard.html
│   ├── event.html
│   ├── bookings.html
│   ├── audit.html
│   ├── database.html    # read-only database explorer
│   ├── sql_log.html
│   ├── admin.html
│   ├── 404.html
│   └── 500.html
└── static/
    ├── css/styles.css   # design system + seat map + animations
    └── js/
        ├── api.js       # fetch wrapper, toasts, confirm dialog, formatters
        ├── auth.js
        ├── dashboard.js
        ├── event.js
        ├── bookings.js
        ├── admin.js
        ├── audit.js
        ├── database.js  # table browser, presets, trigger viewer
        └── sql_log.js
```

---

## Database design

### Tables

| Table             | Purpose | Key constraints |
| ----------------- | ------- | --------------- |
| `Users`           | Accounts | PK `user_id`; `email` UNIQUE NOT NULL; `role` CHECK `user`/`admin` |
| `Venues`          | Physical venues | PK `venue_id`; `total_capacity > 0` |
| `Events`          | Events | PK `event_id`; FK `venue_id` RESTRICT; `ticket_price >= 0`; status CHECK `Available`/`Sold Out`/`Cancelled` |
| `Seats`           | Per-event seats | PK `seat_id`; FK `event_id` CASCADE; UNIQUE `(event_id, seat_number)`; status CHECK `available`/`booked`/`reserved` |
| `Bookings`        | One row per booking | PK `booking_id`; FKs user/event RESTRICT; `total_amount >= 0`; status CHECK `confirmed`/`cancelled` |
| `Booking_Details` | Booking ↔ seat join | PK `detail_id`; FKs booking/seat; UNIQUE `(booking_id, seat_id)` |
| `Audit_Log`       | Trigger-written trail | PK `log_id`; action/table/record/details/timestamp |

Indexes cover event dates, seat lookups, booking ownership, and audit ordering.
Foreign keys are enabled on every connection (`PRAGMA foreign_keys = ON`).

### Triggers (`schema.sql`)

| Trigger | When | What it does |
| ------- | ---- | ------------ |
| `trg_prevent_double_booking` | BEFORE INSERT on `Booking_Details` | `RAISE(ABORT, 'Seat is already occupied')` if the seat is not `available` |
| `trg_mark_seat_booked` | AFTER INSERT on `Booking_Details` | Sets the seat to `booked` |
| `trg_release_seats_on_cancel` | AFTER UPDATE of status on `Bookings` → `cancelled` | Releases every seat in that booking back to `available` |
| `trg_update_event_availability` | AFTER UPDATE of status on `Seats` | Sets event to `Sold Out` when no seats remain, `Available` when seats return (never overwrites `Cancelled`) |
| `trg_booking_audit_insert` | AFTER INSERT on `Bookings` | Writes an `INSERT` row to `Audit_Log` |
| `trg_booking_audit_update` | AFTER UPDATE of status on `Bookings` | Writes an `UPDATE` row with the released seat count |

The API also validates input for friendly errors, but the database is the final
authority: even a raw `sqlite3` duplicate insert is rejected by the trigger.

### Seed data

- 2 users (admin + regular)
- 2 venues — Aurora Arena (Bengaluru, 180) and The Grand Hall (Mumbai, 120)
- 4 events — Music, Technology, Comedy, Theatre (Jan–Mar 2027)
- 104 seats total (30, 30, 24, 20)
- **No seeded bookings** — the audit log starts empty so trigger activity is
  visible during a demo.

---

## API reference

Page routes (`/`, `/events/<id>`, `/bookings`, `/audit`, `/database`,
`/sql-log`, `/admin`) require a session and redirect to `/login`; `/admin`
additionally requires the `admin` role. Read APIs for events, seats, and venues
are public so availability can be verified without an account; booking, audit,
database, and SQL-log APIs require login; event writes require admin.

### Auth

| Method | Endpoint | Body / notes |
| ------ | -------- | ------------ |
| POST | `/api/register` | `{name, email, password}` → 201 `{user}`; duplicate email 409 `Email already registered` |
| POST | `/api/login` | `{email, password}` → `{user, redirect}`; bad credentials 401 `Invalid email or password` |
| POST | `/api/logout` | Ends the Flask session |
| GET | `/api/me` | Current session user or 401 |

### Events & seats

| Method | Endpoint | Notes |
| ------ | -------- | ----- |
| GET | `/api/events?q=` | Search title/category/venue/city; returns `{events, count, query}` |
| GET | `/api/events/<id>` | Single event with venue and live counts |
| POST | `/api/events` | Admin only. `{title, category, venue_id, event_date, ticket_price, rows?, seats_per_row?}`; generates seats in the same transaction |
| PUT | `/api/events/<id>` | Admin only. Partial update; seat layout cannot be regenerated |
| DELETE | `/api/events/<id>` | Admin only. 409 with an explanatory message if bookings reference it |
| GET | `/api/venues` | Venue list |
| GET | `/api/events/<id>/seats` | `{event, seats, counts}` |
| POST | `/api/events/<id>/auto-allocate` | `{count}` → `{seats, contiguous, message}`; 409 if no contiguous block |

### Bookings & audit

| Method | Endpoint | Notes |
| ------ | -------- | ----- |
| POST | `/api/bookings` | `{event_id, seat_ids: [...]}` → 201 `{booking_id, seats, total_amount}`; 409 if any seat was taken |
| GET | `/api/bookings/my` | `{bookings, summary}` joined with event, venue, and seat numbers |
| POST | `/api/bookings/<id>/cancel` | Cancels, triggers seat release, returns released seats |
| GET | `/api/audit-logs?limit=` | `{logs, stats, server_time}`; stats include revenue, occupancy, top event |
| GET | `/api/sql-log?since=` | `{entries, triggers, total, buffer_size, enabled, log_file}`; newest application SQL plus trigger definitions |
| GET | `/api/database/overview` | `{database, size_bytes, tables, total_rows, triggers, sqlite_version}` |
| GET | `/api/database/table/<table>?limit=&offset=` | Columns (PK flagged, password hash hidden) + paginated rows; whitelisted tables only |
| POST | `/api/database/query` | `{sql}` — read-only `SELECT`/`WITH` on a separate `PRAGMA query_only` connection, 200-row cap, 3-second limit |

All multi-step writes use an explicit transaction:

```python
with write_transaction(db):   # BEGIN IMMEDIATE
    ...
    # COMMIT, or ROLLBACK on any exception
```

Queries use `JOIN`s (bookings ↔ events ↔ venues), aggregates (`SUM`, `COUNT`,
`GROUP BY`), and correlated subqueries (seat counts per event) rather than
loading tables into Python.

---

## Prove the database is the source of truth

**No terminal needed:** open **Database** in the nav. Every table, row, and
trigger shown there is read live from `database.db`. Use **Booked seats**,
**All bookings**, and **Audit trail** after a booking to show exactly what the
application wrote.

For the CLI version, with the server running, open the dashboard, then in
another terminal:

```bash
sqlite3 database.db "UPDATE Events SET title = 'Edited in CLI' WHERE event_id = 1;"
```

Press **Refresh from DB** (or wait 5 seconds) — the first card now shows the new
title. No restart, no cache.

Watch a seat flip live while the seat map is open:

```bash
sqlite3 database.db "UPDATE Seats SET status = 'reserved' WHERE event_id = 1 AND seat_number = 'A1';"
```

The seat turns grey on the next 5-second poll. Reset it with
`status = 'available'`.

Watch the audit trigger fire from the CLI:

```bash
sqlite3 database.db "UPDATE Bookings SET status = 'cancelled' WHERE booking_id = 1;"
```

Seats are released, the event may become `Available` again, and a new
`Audit_Log` row appears on `/audit` within 3 seconds.

Open the seat map in two browser windows and book the same seat twice — the
second booking is rejected with a 409 and the trigger message *“Seat is already
occupied”*.

---

## Watch the SQL as it happens

`sql_log.py` wraps every application connection in a thin proxy, so each
statement the Flask app sends to SQLite is recorded **before** it runs — with
its bound parameters, source route, read/write/transaction type, and duration.
The viewer's own polling is excluded so it never floods the buffer.

Three places to watch it:

1. **Terminal** — each statement prints as `[sql] ...` while the server runs
   (disable with `SQL_LOG_STDOUT=0`).
2. **`sql.log`** — the same stream is appended to disk, rotating to `sql.log.1`
   at 2 MB:
   ```bash
   tail -f sql.log
   ```
3. **`/sql-log`** — a live table (2-second poll) with statement number, time,
   source route, duration, inline parameters, keyword highlighting, plus a text
   filter, pause, and clear controls. It also lists the six trigger definitions
   read from `sqlite_master`, each expandable to its full SQL.

Statements are tagged with the request that caused them (`GET /api/events`,
`POST /api/bookings`, `application` for startup work), and the in-memory buffer
keeps the newest 400 by default (`SQL_LOG_BUFFER`). Pause the page before a
demo, make a booking, then resume to replay exactly what that request executed —
including `BEGIN IMMEDIATE`, both inserts, and `COMMIT`.

Typical trace for one booking (two seats):

```text
POST /api/bookings | read  | SELECT ... FROM Seats WHERE seat_id IN (?, ?) | (31, 32)
POST /api/bookings | tx    | BEGIN IMMEDIATE
POST /api/bookings | write | INSERT INTO Bookings (user_id, event_id, total_amount) VALUES (?, ?, ?) | (2, 2, 1798.0)
POST /api/bookings | write | INSERT INTO Booking_Details (booking_id, seat_id) VALUES (?, ?) | (2, 31)
POST /api/bookings | write | INSERT INTO Booking_Details (booking_id, seat_id) VALUES (?, ?) | (2, 32)
POST /api/bookings | tx    | COMMIT
```

Trigger bodies run inside SQLite's engine rather than through Python, so the
wrapper records the statement that *set them off*, while the page lists their
definitions and `/audit` shows what they changed (seat statuses, event
availability, audit rows). To prove a trigger fired, book a seat and check that
`Seats.status` became `booked` and `Audit_Log` gained a row — both happened
without a second application-level `UPDATE`.

SQL run by the standalone `sqlite3` CLI is **not** visible here (it is a separate
process), but the API queries that read the changed data are — pair the CLI
edits above with this page to show both halves of the “database is the source of
truth” story.

---

## Test matrix

`smoke_test.py` creates a throwaway database, boots the real Flask app, and
walks the full matrix (no running server needed):

```bash
python smoke_test.py
```

| ID | Check | Where |
| -- | ----- | ----- |
| UT-01 | Registration inserts a user and returns 201 | `smoke_test.py` → Auth |
| UT-02 | Duplicate email is rejected with 409 and the exact message | `smoke_test.py` → Auth |
| UT-03 | Valid login creates a session and returns the role | `smoke_test.py` → Auth |
| UT-04 | Wrong password returns 401 | `smoke_test.py` → Auth |
| ST-01 | Admin creates an event; seats are generated with it | `smoke_test.py` → Admin CRUD |
| ST-02 | Admin edits an event; change persists in SQLite | `smoke_test.py` → Admin CRUD |
| ST-03 | Deleting a referenced event returns 409; no orphans | `smoke_test.py` → Admin CRUD |
| ST-04 | Booking sets seats to `booked`; cancel releases them; event flips Sold Out/Available; audit rows written | `smoke_test.py` → Booking + triggers |
| ST-05 | Search returns only matching events | `smoke_test.py` → Search |
| ST-06 | Logout clears the session; protected pages redirect | `smoke_test.py` → Session |

The same flows were exercised in a real headless Firefox session (login,
search, auto-allocate, book, cancel, admin create/edit/delete, FK-blocked
delete, mobile viewport) to validate the UI and polling behaviour.

### Manual trigger checks

```bash
# Inspect the triggers
sqlite3 database.db "SELECT name FROM sqlite_master WHERE type = 'trigger';"

# Row counts after a booking
sqlite3 database.db "SELECT seat_number, status FROM Seats WHERE event_id = 1 ORDER BY seat_id LIMIT 6;"
sqlite3 database.db "SELECT action, table_name, record_id, details FROM Audit_Log ORDER BY log_id DESC LIMIT 5;"
```

---

## Environment variables

| Variable | Default | Purpose |
| -------- | ------- | ------- |
| `CCA_DB` | `./database.db` | Database path (used by `app.py`, `init_db.py`, tests) |
| `SECRET_KEY` | dev placeholder | Flask session signing key — set this in production |
| `PORT` | `5000` (`app.py`), `8000` (`start.sh`) | Server port |
| `FLASK_DEBUG` | `1` | Set `0` to disable the reloader/debugger |
| `SQL_LOG` | `1` | `0` disables statement logging entirely |
| `SQL_LOG_FILE` | `./sql.log` | Where the SQL trace is appended (2 MB rotation → `sql.log.1`) |
| `SQL_LOG_STDOUT` | `1` | `0` stops echoing statements to the terminal |
| `SQL_LOG_BUFFER` | `400` | Statements kept in memory for the `/sql-log` page |

Example isolated run:

```bash
CCA_DB=/tmp/seatsync-demo.db python init_db.py --reset
CCA_DB=/tmp/seatsync-demo.db FLASK_DEBUG=0 python app.py
```

---

## Design notes and assumptions

- **Seat numbering** is `A1…A6`, `B1…B6`, etc. The admin chooses rows and
  seats-per-row at creation (max 26 × 60, bounded by venue capacity). The
  layout is locked afterward to avoid invalidating existing booking references.
- **Smart allocation** picks the earliest row (A is front-most) that contains a
  contiguous run of the requested length; if no row has one, it returns a 409
  asking for manual selection or a smaller count. The selected block is still
  only a proposal until the booking transaction commits.
- **Reserved seats** are part of the schema (`status = 'reserved'`) and render
  in the UI, but no seeded row or booking flow uses that state. It is available
  for an external hold workflow.
- **Bookings are never deleted**, only cancelled, so history and audit records
  remain complete. `Booking_Details` rows are kept to preserve which seats the
  booking held.
- **Dates** are stored as local `YYYY-MM-DD HH:MM:SS` strings; the UI formats
  them for display and leaves them timezone-naive to match the seed data.
- **Money** is stored as `REAL` and formatted as INR in the browser; totals are
  always recomputed server-side from the event price at booking time.
- **Auth** is session-cookie based; passwords are Werkzeug PBKDF2 hashes and
  are never returned by the API.
