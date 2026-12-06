# Project Brief: Event Booking & Smart Seat Allocation System (DBMS Mini Project)

Build a full-stack **Event Booking and Smart Seat Allocation System** prototype designed to demonstrate live DBMS concepts (relational schema, constraints, SQLite triggers, transactions, and bidirectional DB-to-UI sync).

> **Core Rule:** Zero mock data. Every UI view must read from and write to a single persistent SQLite database (`database.db`) via a Python Flask REST API. Direct SQL edits made via the SQLite CLI must appear in the UI upon refresh or polling.

---

## 1. Tech Stack & Architecture

- **Database:** SQLite3 (`database.db`) with `PRAGMA foreign_keys = ON;` enabled on every connection.
- **Backend:** Python Flask (`app.py`) + `sqlite3` + Flask sessions (or token auth) + `werkzeug.security` for password hashing.
- **Frontend:** Responsive HTML5, CSS3 (Tailwind CSS via CDN), and Vanilla JavaScript (`templates/` & `static/`). No complex build step required.
- **Architecture Flow:** `Frontend (HTML/JS)` $\leftrightarrow$ `Flask REST API` $\leftrightarrow$ `SQLite3 DB (Tables, Constraints, Triggers, Transactions)`

---

## 2. Database Schema (`schema.sql`)

Create normalized tables with `PRIMARY KEY`, `FOREIGN KEY`, `UNIQUE`, `NOT NULL`, and `CHECK` constraints:

1. **`Users`**: `user_id` (PK), `name` (NOT NULL), `email` (UNIQUE, NOT NULL), `password_hash` (NOT NULL), `role` (`CHECK(role IN ('user', 'admin'))`, default `'user'`), `created_at`.
2. **`Venues`**: `venue_id` (PK), `name` (NOT NULL), `location` (NOT NULL), `total_capacity` (`CHECK(total_capacity > 0)`).
3. **`Events`**: `event_id` (PK), `venue_id` (FK $\rightarrow$ `Venues`, `ON DELETE RESTRICT`), `title` (NOT NULL), `category` (NOT NULL), `event_date` (NOT NULL), `ticket_price` (`CHECK(ticket_price >= 0)`), `status` (`CHECK(status IN ('Available', 'Sold Out', 'Cancelled'))`, default `'Available'`).
4. **`Seats`**: `seat_id` (PK), `event_id` (FK $\rightarrow$ `Events`, `ON DELETE CASCADE`), `seat_number` (NOT NULL, e.g., `A1`, `A2`), `row_label` (NOT NULL), `status` (`CHECK(status IN ('available', 'booked', 'reserved'))`, default `'available'`), `UNIQUE(event_id, seat_number)`.
5. **`Bookings`**: `booking_id` (PK), `user_id` (FK $\rightarrow$ `Users`, `ON DELETE RESTRICT`), `event_id` (FK $\rightarrow$ `Events`, `ON DELETE RESTRICT`), `total_amount` (`CHECK(total_amount >= 0)`), `status` (`CHECK(status IN ('confirmed', 'cancelled'))`, default `'confirmed'`), `booking_time` (DEFAULT CURRENT_TIMESTAMP).
6. **`Booking_Details`**: `detail_id` (PK), `booking_id` (FK $\rightarrow$ `Bookings`, `ON DELETE CASCADE`), `seat_id` (FK $\rightarrow$ `Seats`, `ON DELETE RESTRICT`), `UNIQUE(booking_id, seat_id)`.
7. **`Audit_Log`**: `log_id` (PK), `table_name`, `action`, `record_id`, `details`, `timestamp` (DEFAULT CURRENT_TIMESTAMP).

*Include a seed script (`init_db.py`) that initializes the schema, creates 1 default admin (`admin@example.com` / `admin123`), 1 sample user (`user@example.com` / `user123`), 2 venues, 3–4 sample events, and auto-generates seats (e.g., 20–30 seats per event).*

---

## 3. Mandatory SQLite Triggers (5 Triggers)

Implement these directly in SQLite (not in Python application logic):

1. **`trg_prevent_double_booking` (`BEFORE INSERT ON Booking_Details`)**:
   - Checks if the target `seat_id` in `Seats` already has `status != 'available'`. If so, execute `SELECT RAISE(ABORT, 'Seat is already occupied');`.
2. **`trg_mark_seat_booked` (`AFTER INSERT ON Booking_Details`)**:
   - Automatically updates `Seats.status = 'booked'` for the newly inserted `seat_id`.
3. **`trg_release_seats_on_cancel` (`AFTER UPDATE OF status ON Bookings WHEN NEW.status = 'cancelled'`)**:
   - Automatically updates `Seats.status = 'available'` for all seats linked to `NEW.booking_id` in `Booking_Details`.
4. **`trg_update_event_availability` (`AFTER UPDATE OF status ON Seats`)**:
   - If `COUNT(*)` of available seats for `NEW.event_id` is `0`, set `Events.status = 'Sold Out'`. If `> 0` and currently `'Sold Out'`, set `Events.status = 'Available'`.
5. **`trg_booking_audit_insert` & `trg_booking_audit_update` (`AFTER INSERT` / `AFTER UPDATE ON Bookings`)**:
   - Automatically inserts a descriptive row into `Audit_Log` whenever a booking is created or cancelled.

---

## 4. Backend API Endpoints (`app.py`)

Use explicit SQLite transactions (`BEGIN` / `COMMIT` / `ROLLBACK`) for multi-step operations like booking creation, and demonstrate `JOIN`, `COUNT/SUM` aggregates, and subqueries.

- **Auth:**
  - `POST /api/register`: Validates unique email; returns `"Email already registered"` (HTTP 409) on duplicate.
  - `POST /api/login`: Verifies credentials; starts Flask session; returns user role & redirect target.
  - `POST /api/logout`: Clears session.
  - `GET /api/me`: Returns current logged-in user.
- **Events (CRUD + Search):**
  - `GET /api/events?q=<keyword>`: Lists events with venue info, available seat count (via `JOIN` + `COUNT`), and supports keyword search by title/category/venue.
  - `POST /api/events` (Admin): Creates event and auto-generates its seats in a single transaction.
  - `PUT /api/events/<id>` (Admin): Updates event details.
  - `DELETE /api/events/<id>` (Admin): Deletes event; catches `sqlite3.IntegrityError` if referenced by existing bookings and returns a clear FK-constraint error message (no orphan records).
- **Seats & Smart Allocation:**
  - `GET /api/events/<id>/seats`: Returns live seat map from SQLite.
  - `POST /api/events/<id>/auto-allocate`: Accepts `count`; queries best contiguous available seats and returns them.
- **Bookings:**
  - `POST /api/bookings`: Creates `Bookings` + `Booking_Details` in a transaction. Relies on DB triggers to mark seats booked, update event status, and log to `Audit_Log`. Rolls back and returns DB error if a seat is already booked.
  - `GET /api/bookings/my`: Returns logged-in user's booking history with seat numbers (`JOIN`).
  - `POST /api/bookings/<id>/cancel`: Updates `Bookings.status = 'cancelled'`, firing the seat-release and audit triggers.
- **Live DB / Trigger Activity:**
  - `GET /api/audit-logs`: Returns latest rows from `Audit_Log` + aggregate DB stats (total bookings, revenue, occupancy %).

---

## 5. Frontend Pages & UI Requirements

Build a clean, modern, responsive UI with:
1. **Login & Registration Pages**: Email/password forms with clear inline error/success messages.
2. **Main Dashboard / Event Listing**: Search bar (`ST-05`), event cards showing live seat availability and status (`Available` / `Sold Out`), and a **"Refresh from DB"** button (plus optional 5-second auto-polling) to reflect direct SQLite CLI changes.
3. **Event Details & Interactive Seat Map**: Visual grid color-coded by `available` (green), `booked` (red), `selected` (blue). Includes both **Manual Selection** and a **"Smart Auto-Allocate N Seats"** button.
4. **Booking Confirmation & User Booking History**: Displays Booking ID, allocated seats, and a **Cancel Booking** button.
5. **Admin Dashboard**: Forms to Add, Edit, and Delete events (demonstrating CRUD and FK constraint protection).
6. **Live Trigger & Audit Log Panel**: Displays the `Audit_Log` table in real time so evaluators can watch triggers fire immediately after booking or cancelling.

---

## 6. Mandatory Test Cases to Pass

Ensure the prototype passes all of the following tests out of the box:

| Test ID | Feature / Module | Action / Input | Expected Result |
| :--- | :--- | :--- | :--- |
| **UT-01** | Registration | Enter valid details and click Register | Account created in `Users`; redirected to login page |
| **UT-02** | Registration | Register with an already existing email | Error message `"Email already registered"` displayed |
| **UT-03** | Login | Enter valid email and password | User authenticated and redirected to dashboard |
| **UT-04** | Login | Enter wrong password | Access denied with clear error message |
| **ST-01** | Add Record | Fill Add Event / Booking form and submit | Record stored in SQLite; success message shown |
| **ST-02** | Update Record | Edit an event field and click Update | Changes reflected in SQLite and immediately on screen |
| **ST-03** | Delete Record | Delete a record referenced by another table (e.g., event with bookings) | Handled via FK rule (`ON DELETE RESTRICT`); error shown, no orphan records |
| **ST-04** | Trigger | Create or cancel a booking | `Audit_Log` updated & seat status toggled automatically by SQLite trigger |
| **ST-05** | Search | Enter a keyword in the search box | Matching event records displayed from SQLite |
| **ST-06** | Logout | Click Logout | Session ends; redirected to login page |

---

## 7. Deliverables

1. `schema.sql` — All table definitions, constraints, and triggers.
2. `init_db.py` — Database initializer and seed data script.
3. `app.py` — Complete Flask backend API.
4. `templates/` & `static/` — Complete responsive frontend.
5. `requirements.txt` — Python dependencies (`flask`).
6. `README.md` — Exact commands to initialize the DB, run the server, and run a live demo (including sample `sqlite3 database.db` CLI commands to prove direct-SQL-to-UI sync).