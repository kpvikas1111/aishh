# SeatSync — Project Handoff, Architecture & Demo Q&A Guide

This document is a complete handoff for the project owner: what **SeatSync** is built with, how every layer works under the hood, how to present the live demo, and how to answer technical or DBMS evaluator questions.

---

## 1. What It Is Made Of (Tech Stack)

| Layer | Technology | Purpose |
| --- | --- | --- |
| **Backend** | Python 3 + **Flask** (`app.py`) | REST JSON APIs, HTML page routes, session auth, transaction management |
| **Database** | **SQLite** (`database.db`, `schema.sql`) | Relational storage, `FOREIGN KEY` constraints, `CHECK`/`UNIQUE` rules, 6 triggers |
| **DB Access** | Standard-library `sqlite3` (no ORM) | Direct parameterized SQL queries so every statement is transparent and traceable |
| **SQL & Trigger Tracing** | `sql_log.py` | Wraps DB connections to stream SQL to `/sql-log`, `sql.log`, and terminal stdout |
| **Frontend** | Jinja2 templates + **Tailwind CSS** + vanilla JS | Responsive UI (`templates/`, `static/js/`), live polling, interactive seat map |
| **Production Server** | **Gunicorn** (`start.sh`, `Dockerfile`) | 1 worker + 4 threads (keeps SQLite writes serialized and in-memory SQL log coherent) |
| **Automated Tests** | `smoke_test.py` | 50 end-to-end checks covering auth, booking, triggers, admin CRUD, and SQL/trigger logs |

**Dependencies** (`requirements.txt`): only `Flask` (which includes `Werkzeug` for PBKDF2 password hashing) and `gunicorn`.

---

## 2. How It Works

### A. Database Schema (`schema.sql`)
The database has **8 tables** with `PRAGMA foreign_keys = ON` enforced on every connection:

1. **`Users`** — `user_id`, `name`, `email` (`UNIQUE`), `password_hash`, `role` (`'user'` or `'admin'`), `created_at`.
2. **`Venues`** — `venue_id`, `name`, `location`, `total_capacity` (`CHECK > 0`).
3. **`Events`** — `event_id`, `venue_id` (`ON DELETE RESTRICT`), `title`, `category`, `event_date`, `ticket_price` (`CHECK >= 0`), `status` (`'Available'`, `'Sold Out'`, `'Cancelled'`).
4. **`Seats`** — `seat_id`, `event_id` (`ON DELETE CASCADE`), `seat_number` (e.g. `A1`, `B3`), `row_label`, `status` (`'available'`, `'booked'`, `'reserved'`), `UNIQUE (event_id, seat_number)`.
5. **`Bookings`** — `booking_id`, `user_id` (`ON DELETE RESTRICT`), `event_id` (`ON DELETE RESTRICT`), `total_amount`, `status` (`'confirmed'`, `'cancelled'`), `booking_time`.
6. **`Booking_Details`** — `detail_id`, `booking_id` (`ON DELETE CASCADE`), `seat_id` (`ON DELETE RESTRICT`), `UNIQUE (booking_id, seat_id)`.
7. **`Audit_Log`** — Human-readable audit trail written automatically by triggers when bookings are created or cancelled.
8. **`Trigger_Log`** — Execution log written by triggers (with millisecond local timestamps) so `/sql-log` can display trigger firings alongside SQL statements.

### B. The 6 SQLite Triggers (`schema.sql`)
Core business rules are enforced **inside SQLite**, so they hold even if someone edits `database.db` directly from the `sqlite3` CLI:

1. **`trg_prevent_double_booking`** (`BEFORE INSERT ON Booking_Details`):
   Checks `Seats.status`. If it is not `'available'`, it executes `RAISE(ABORT, 'Seat is already occupied')` and rolls back the transaction.
2. **`trg_mark_seat_booked`** (`AFTER INSERT ON Booking_Details`):
   Automatically updates `Seats.status = 'booked'` and logs to `Trigger_Log`.
3. **`trg_release_seats_on_cancel`** (`AFTER UPDATE OF status ON Bookings` when `NEW.status = 'cancelled'`):
   Automatically resets all booked seats for that booking back to `'available'` and logs to `Trigger_Log`.
4. **`trg_update_event_availability`** (`AFTER UPDATE OF status ON Seats` when event is not `'Cancelled'`):
   Counts remaining `'available'` seats for that event. If `0`, flips `Events.status` to `'Sold Out'`; if seats become available again, flips `'Sold Out'` back to `'Available'`. Logs to `Trigger_Log`.
5. **`trg_booking_audit_insert`** (`AFTER INSERT ON Bookings`):
   Writes a human-readable summary row into `Audit_Log` and logs to `Trigger_Log`.
6. **`trg_booking_audit_update`** (`AFTER UPDATE OF status ON Bookings` when status changes):
   Writes the status transition and released seat count into `Audit_Log` and logs to `Trigger_Log`.

### C. Smart Seat Allocation & Concurrency
- **Smart Auto-Allocate (`/api/events/<id>/allocate`)**:
  Fetches all `'available'` seats for the event, sorts rows alphabetically (`A`, `B`, `C`…) and seat numbers numerically (`1`, `2`, `3`…), and scans for the **first contiguous block** of `N` seats in the front-most row. If no single row has `N` contiguous seats, it falls back to the first `N` available seats.
- **Double-Booking Prevention**:
  Every booking runs inside `write_transaction(db)` (`BEGIN IMMEDIATE`), which acquires a SQLite write lock up front (`PRAGMA busy_timeout = 15000`), verifies seat availability, inserts into `Bookings` and `Booking_Details`, and commits atomically. Even if a race condition bypassed the Python check, `trg_prevent_double_booking` aborts the `INSERT` at the storage layer.

### D. Live SQL & Trigger Log (`sql_log.py`, `/sql-log`)
- Every Flask DB connection is wrapped by `sql_log.wrap(conn)` (`LoggedConnection` proxy), which records every `execute`, `executemany`, and `executescript` call (statement, bound parameters, route source, kind, duration in ms, and any error) into an in-memory ring buffer (default `400` entries), `sql.log`, and terminal stdout.
- Because SQLite executes triggers inside the C engine (bypassing Python's connection wrapper), each trigger writes a row to `Trigger_Log`. On every API response, `sql_log.sync_trigger_events()` checks for new `Trigger_Log` rows (including ones caused by external `sqlite3` CLI commands) and echoes them to `sql.log` + stdout, while `/api/sql-log` merges them chronologically into the `/sql-log` timeline.

---

## 3. How to Run & Give the Demo

### Quick Start (Local)
```bash
.venv/bin/python init_db.py --reset   # clean seed state: 2 users, 2 venues, 4 events, 104 seats
.venv/bin/python app.py               # starts on http://127.0.0.1:5000
```
**Demo Accounts** (also available as one-click fill buttons on `/login`):
- **User:** `user@example.com` / `user123`
- **Admin:** `admin@example.com` / `admin123`

### 5-Minute Presenter Script
Open `http://127.0.0.1:5000` in Tab 1 and `http://127.0.0.1:5000/sql-log` in Tab 2.

1. **Login & Live Dashboard**: Sign in with `user@example.com`. Show the event cards, live seat counts, and instant search (e.g., `comedy` or `mumbai`).
2. **Prove It's a Real Database (`/database`)**: Open **Database** in the nav. Click `Bookings` and `Trigger_Log` to show they start with `0` rows.
3. **Smart Allocation & Booking**: Open an event, set quantity to `3`, click **Smart auto-allocate**, and click **Confirm booking**.
4. **Show SQL & Trigger Execution (`/sql-log` & `/audit`)**:
   - Switch to **SQL log**: show `BEGIN IMMEDIATE` → `INSERT INTO Bookings` → `INSERT INTO Booking_Details` → `COMMIT`, interleaved with purple **`trigger`** rows (`trg_booking_audit_insert`, `trg_mark_seat_booked`, `trg_update_event_availability`).
   - Click **"view trigger SQL"** on a trigger row to show the SQLite trigger definition.
   - Open **Live activity** (`/audit`) to show the audit trail written by the trigger.
5. **CLI Trigger Proof *(optional local wow moment)***:
   Run in your terminal while `/sql-log` is open:
   ```bash
   sqlite3 database.db "UPDATE Seats SET status='reserved' WHERE seat_id=1;"
   ```
   Within 2 seconds, `trg_update_event_availability` appears in `/sql-log` even though Flask didn't run the `UPDATE`.
6. **Cancellation Flow**: Go to **My bookings**, cancel the booking, and show that seats return to `available` and `trg_release_seats_on_cancel` + `trg_booking_audit_update` fired.
7. **Admin & FK Protection (`/admin`)**: Log in as `admin@example.com`. Create a new event (seats are auto-generated in the same transaction). Try deleting an event that has a booking — SQLite `ON DELETE RESTRICT` blocks it with a clean `409` error.
8. **Run Automated Tests**:
   ```bash
   .venv/bin/python smoke_test.py
   ```
   Shows **50 passed, 0 failed**.

---

## 4. How to Answer Questions (Q&A Cheat Sheet)

### Q1: Why did you use raw SQLite instead of SQLAlchemy or an ORM?
> **Answer:** The goal of this project is database transparency and DBMS-level correctness. Using raw parameterized `sqlite3` queries lets us demonstrate exact SQL (`JOIN`s, `COALESCE`, `BEGIN IMMEDIATE`, `ON DELETE RESTRICT`, and 6 triggers) without ORM abstraction, and lets `/sql-log` show the exact SQL statement and bound parameters for every single action.

### Q2: How do you prevent two users from booking the same seat at the same time?
> **Answer:** At two levels:
> 1. **Transaction locking:** Every booking runs inside `BEGIN IMMEDIATE` (`write_transaction`), which acquires SQLite's write lock before reading/updating seat availability, with a `15000 ms` `busy_timeout`.
> 2. **Storage-layer trigger:** `trg_prevent_double_booking` (`BEFORE INSERT ON Booking_Details`) checks if `Seats.status != 'available'` and calls `RAISE(ABORT, 'Seat is already occupied')`, rolling back the entire transaction if a seat is already taken.

### Q3: Why does `app.py` have `record_blocked_trigger()` for `trg_prevent_double_booking`?
> **Answer:** When a SQLite trigger executes `RAISE(ABORT, ...)`, SQLite rolls back the entire transaction—including any `INSERT INTO Trigger_Log` made inside that failed transaction. So when `app.py` catches that specific `IntegrityError` (`"Seat is already occupied"`), `record_blocked_trigger()` opens a fresh connection after the rollback to record the blocked attempt in `Trigger_Log`.

### Q4: How does Smart Seat Allocation work?
> **Answer:** `/api/events/<id>/allocate` fetches all `'available'` seats for the event, groups them by `row_label` in front-to-back order (`A`, `B`, `C`...), sorts seat numbers numerically within each row, and finds the first contiguous run of `N` seats (e.g., `A1, A2, A3`). If no single row has `N` adjacent seats left, it falls back to the best available seats across rows.

### Q5: What happens if an admin tries to delete an event or venue that has bookings?
> **Answer:** It is blocked at the database level. `Bookings.event_id` and `Booking_Details.seat_id` use `ON DELETE RESTRICT`, and `Events.venue_id` uses `ON DELETE RESTRICT`. SQLite raises an `IntegrityError`, which the API catches and returns as an HTTP `409` with a clear message explaining why the deletion was prevented. (An event *without* bookings deletes cleanly, and `ON DELETE CASCADE` removes its seats.)

### Q6: Can `/database` or `/api/database/query` be used to modify or leak data?
> **Answer:** No. The Database Explorer is read-only:
> - `password_hash` is explicitly stripped/blocked in both table browsing and custom queries.
> - `/api/database/query` only allows `SELECT` or `WITH` statements, opens a separate connection with `PRAGMA query_only = ON`, enforces a 3-second progress-handler timeout, and caps output at 200 rows.

### Q7: Why does `start.sh` run Gunicorn with `--workers 1 --threads 4`?
> **Answer:** Two reasons:
> 1. `sql_log.py` keeps the live SQL statement ring buffer in memory; a single worker ensures every request logs to the same buffer seen by `/sql-log`.
> 2. SQLite allows one writer at a time; a single worker with 4 threads avoids multi-process lock contention while still handling concurrent HTTP requests smoothly.

### Q8: Why can't this be hosted on Vercel?
> **Answer:** Vercel runs serverless functions with a read-only bundle and ephemeral `/tmp` storage. Because SeatSync writes bookings, audit rows, and triggers directly to `database.db`, it needs a persistent filesystem (such as PythonAnywhere, a Docker volume, Render with a persistent disk, or running locally via Cloudflare Tunnel for a demo).
