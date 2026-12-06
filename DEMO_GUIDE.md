# SeatSync — App Overview, Demo Guide & Free Hosting

## 1. What the App Is

**SeatSync** is a full-stack **Event Ticket & Seat Booking** web application built with **Flask**, **SQLite**, and a responsive **HTML/Tailwind + vanilla JavaScript** frontend.

Instead of relying on an ORM or in-memory mock data, SeatSync puts core business rules directly inside the **SQLite relational database** using foreign keys, `CHECK`/`UNIQUE` constraints, explicit `BEGIN IMMEDIATE` transactions, and **6 SQLite triggers**, while giving presenters and evaluators live visibility into every SQL query and trigger execution through the web UI.

---

## 2. What It Does

### Core User Features
- **Authentication & Roles**: Session-based login and registration (`user` and `admin` roles, PBKDF2 password hashing). Includes one-click demo credential fill buttons on `/login`.
- **Live Event Dashboard (`/`)**: Browse and search events by title, category, venue, or city with live seat availability counts (`Available`, `Sold Out`, `Cancelled`). Polls every 5 seconds to reflect database changes live.
- **Interactive Seat Map & Smart Allocation (`/events/<id>`)**:
  - Visual row-by-row seat grid (`A1`, `A2`, …) with `available`, `reserved`, and `booked` states.
  - **Smart Auto-Allocate**: Picks the first contiguous block of `N` available seats in the front-most row (falling back to best available seats if no single row has `N` contiguous seats).
  - **Atomic Booking**: Reserves seats inside a `BEGIN IMMEDIATE` transaction; server computes the total amount.
- **My Bookings & Cancellation (`/bookings`)**: View booking history and cancel confirmed bookings, which automatically releases all associated seats back to `available`.

### Admin & Database Observability Features
- **Admin Console (`/admin`)**: Create events (auto-generating the seat grid in the same transaction), edit event details/status, and delete events (protected by `ON DELETE RESTRICT` when bookings exist).
- **Live Activity / Audit Trail (`/audit`)**: Displays chronological `Audit_Log` records written automatically by database triggers on bookings and cancellations.
- **Database Explorer (`/database`)**: Read-only browser for all 8 SQLite tables (`Users`, `Venues`, `Events`, `Seats`, `Bookings`, `Booking_Details`, `Audit_Log`, `Trigger_Log`), one-click preset queries, a safe read-only `SELECT`/`WITH` query runner, and installed trigger definitions.
- **Live SQL & Trigger Log (`/sql-log`)**:
  - Streams every SQL statement issued by the Flask app (`SELECT`, `INSERT`, `UPDATE`, `DELETE`, `BEGIN IMMEDIATE`, `COMMIT`, `ROLLBACK`) with parameters and execution duration.
  - Streams every **trigger execution** from `Trigger_Log` (including triggers fired by external `sqlite3` CLI commands), plus appends the same trace to `sql.log` on disk and terminal stdout.

---

## 3. What the Demo Is For

The demo is designed to prove **three things** to evaluators or an audience:
1. **Real Database-Driven Application**: Nothing is hardcoded or mocked—every screen reads from and writes to `database.db` in real time.
2. **Database-Layer Integrity & Automation**: Critical rules (preventing double-booking, marking seats booked, releasing seats on cancellation, flipping event status to `Sold Out` / `Available`, and writing audit logs) are enforced **inside SQLite triggers**, not just in Python code.
3. **Full Observability**: Using the **Database**, **Live activity**, and **SQL log** pages, you can show *both* non-technical and technical audiences the exact SQL queries, transactions, and triggers firing live.

---

## 4. How to Give the Demo (Step-by-Step)

### Before You Start
Reset the database so counts start clean (`2` users, `2` venues, `4` events, `104` available seats, `0` bookings):

```bash
.venv/bin/python init_db.py --reset
.venv/bin/python app.py
```

Open `http://127.0.0.1:5000` in your browser. Keep a second tab open to **`/sql-log`** (and optionally a terminal running `tail -f sql.log`).

### Demo Walkthrough (~5 Minutes)
1. **Log in as a User**
   - On `/login`, click the **`user@example.com`** one-click fill button and sign in.
   - Show the Dashboard: point out the live seat counts and search bar (try typing `comedy` or `mumbai`).
2. **Show the Real Database First (`/database`)**
   - Open **Database** in the top nav.
   - Click `Bookings` (0 rows) and `Trigger_Log` (0 rows) to show it starts empty.
3. **Book Seats with Smart Auto-Allocate**
   - Open an event, set quantity to `3`, and click **Smart auto-allocate** (selects 3 contiguous seats in the front-most row).
   - Click **Confirm booking**. Note the booking ID and server-calculated total.
4. **Show What Happened in SQLite (`/sql-log` & `/audit`)**
   - Switch to the **SQL log** tab: point out the transaction sequence (`BEGIN IMMEDIATE` → `INSERT INTO Bookings` → `INSERT INTO Booking_Details` → `COMMIT`) interleaved with the purple **`trigger`** rows (`trg_booking_audit_insert`, `trg_mark_seat_booked`, `trg_update_event_availability`).
   - Expand **"view trigger SQL"** on a trigger row to show the actual SQLite trigger code.
   - Open **Live activity** (`/audit`) to show the human-readable audit entry created by the trigger.
5. **Prove External CLI Changes Fire Triggers Too (Optional Local Step)**
   - In your terminal, run:
     ```bash
     sqlite3 database.db "UPDATE Seats SET status='reserved' WHERE seat_id=1;"
     ```
   - Watch **SQL log**: within 2 seconds, `trg_update_event_availability` appears as a **`trigger`** row even though Flask didn't run the `UPDATE`.
6. **Cancel a Booking**
   - Go to **My bookings** (`/bookings`) and cancel the booking.
   - Show that the seats are released back to `available` and `trg_release_seats_on_cancel` + `trg_booking_audit_update` appear in **SQL log** and **Live activity**.
7. **Admin Console & Foreign-Key Protection (`/admin`)**
   - Log out and sign in with the **`admin@example.com`** fill button.
   - Create a new event (notice seats are auto-generated immediately).
   - Try deleting an event that has a booking: it is blocked with a clear `409` message because of `ON DELETE RESTRICT`.
8. **Finish with Automated Verification**
   - Run the smoke test suite in your terminal to show all 50 checks passing:
     ```bash
     .venv/bin/python smoke_test.py
     ```

---

## 5. How to Host / Deploy It for Free

> **Important Note on Vercel / Serverless Platforms:**
> SeatSync writes to a local SQLite file (`database.db`). Serverless platforms like **Vercel** have a read-only deployment bundle and ephemeral `/tmp` storage, so bookings and triggers will fail or vanish between requests. Use a host with a **persistent filesystem** or a long-running container.

### Option 1: Your Laptop + Cloudflare Tunnel (Best & 100% Free for Live Demos)
If you just need a public HTTPS link to share during a presentation:
1. Run the app locally:
   ```bash
   .venv/bin/python init_db.py --reset
   .venv/bin/python app.py
   ```
2. Expose port `5000` using **Cloudflare Tunnel** (no account required for quick tunnels):
   ```bash
   cloudflared tunnel --url http://127.0.0.1:5000
   ```
   *(Or use `ngrok http 5000`.)*
3. Share the generated `https://....trycloudflare.com` URL. Everything stays persistent on your machine and you can still run `sqlite3` CLI commands live.

### Option 2: PythonAnywhere (Free Tier with Persistent Disk)
PythonAnywhere provides a persistent filesystem on its free tier, which works well with SQLite:
1. Create a free account at [pythonanywhere.com](https://www.pythonanywhere.com).
2. Open a **Bash console** and clone your GitHub repo:
   ```bash
   git clone https://github.com/sharvesh1406/cca.git
   cd cca
   python3 -m venv .venv
   source .venv/bin/activate
   pip install -r requirements.txt
   python init_db.py --ensure
   ```
3. Go to the **Web** tab → **Add a new web app** → **Manual configuration** → Python 3.12.
4. Set the **Virtualenv** path to `/home/<username>/cca/.venv`.
5. Edit the **WSGI configuration file** to point to your project:
   ```python
   import os, sys
   path = "/home/<username>/cca"
   if path not in sys.path:
       sys.path.insert(0, path)
   os.environ["SECRET_KEY"] = "change-this-to-a-random-secret"
   from app import app as application
   ```
6. Click **Reload** and open `https://<username>.pythonanywhere.com`.

### Option 3: Render Free Tier (Ephemeral Demo) or Starter ($7/mo Persistent)
- **Free Web Service on Render**: You can deploy this repo using `pip install -r requirements.txt` and `bash start.sh`, and `init_db.py --ensure` will seed `database.db` on boot. However, Render's free tier has an **ephemeral filesystem** (data resets whenever the service spins down or redeploys).
- **Render Blueprint (Persistent Disk)**: [render.yaml](render.yaml) is already configured with a 1 GB persistent disk at `/var/data` (requires Render's Starter plan).
