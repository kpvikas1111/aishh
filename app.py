#!/usr/bin/env python3
"""SeatSync — Flask REST API + server-rendered page shells.

Every data view is powered by SQLite through this API. No mock data lives in
the templates or JavaScript.

Run:
    python init_db.py
    python app.py
"""

import math
import os
import re
import sqlite3
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from functools import wraps

from flask import (
    Flask,
    g,
    jsonify,
    redirect,
    render_template,
    request,
    session,
    url_for,
)
from werkzeug.security import check_password_hash, generate_password_hash

import sql_log

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATABASE = os.environ.get("CCA_DB", os.path.join(BASE_DIR, "database.db"))
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
SEAT_RE = re.compile(r"^([A-Za-z]+)(\d+)$")
MAX_SEATS_PER_BOOKING = 10
MAX_ROWS = 26
MAX_SEATS_PER_ROW = 60

app = Flask(__name__)
app.config["SECRET_KEY"] = os.environ.get("SECRET_KEY", "seatsync-dev-secret-change-me")
app.config["SESSION_COOKIE_HTTPONLY"] = True
app.config["SESSION_COOKIE_SAMESITE"] = "Lax"
app.json.sort_keys = False

# Start the trigger stream after any rows already in the database.
sql_log.init_trigger_cursor(DATABASE)


class ApiError(Exception):
    """An error that should be returned to the client as JSON."""

    def __init__(self, message, status=400):
        super().__init__(message)
        self.message = message
        self.status = status


# ---------------------------------------------------------------------------
# Database helpers
# ---------------------------------------------------------------------------


def get_db():
    if "db" not in g:
        g.db = sqlite3.connect(DATABASE, timeout=15, isolation_level=None)
        g.db.row_factory = sqlite3.Row
        g.db.execute("PRAGMA foreign_keys = ON")
        g.db.execute("PRAGMA busy_timeout = 15000")
        g.db = sql_log.wrap(g.db)
    return g.db


@app.teardown_appcontext
def close_db(_exc):
    db = g.pop("db", None)
    if db is not None:
        db.close()


@contextmanager
def write_transaction(db):
    """Explicit BEGIN IMMEDIATE / COMMIT / ROLLBACK for multi-step writes."""
    db.execute("BEGIN IMMEDIATE")
    try:
        yield
    except Exception:
        db.execute("ROLLBACK")
        raise
    else:
        db.execute("COMMIT")


def row_to_dict(row):
    return dict(row) if row is not None else None


def record_blocked_trigger(trigger_name, table_name, operation, details):
    """Persist a trigger refusal after its transaction has rolled back.

    ``RAISE(ABORT)`` rolls the trigger's own writes back, so this is recorded on
    a fresh connection once the failed transaction is gone.
    """
    try:
        conn = sqlite3.connect(DATABASE, timeout=5)
        try:
            conn.execute(
                """INSERT INTO Trigger_Log
                       (trigger_name, table_name, operation, record_id, details)
                   VALUES (?, ?, ?, NULL, ?)""",
                (trigger_name, table_name, operation, details),
            )
            conn.commit()
        finally:
            conn.close()
    except sqlite3.Error:
        pass


def parse_int(value, field):
    try:
        return int(value)
    except (TypeError, ValueError):
        raise ApiError(f"{field} must be an integer", 400)


def parse_price(value):
    try:
        price = float(value)
    except (TypeError, ValueError):
        raise ApiError("ticket_price must be a number", 400)
    if not math.isfinite(price) or price < 0:
        raise ApiError("ticket_price must be zero or greater", 400)
    return round(price, 2)


def normalize_event_date(value):
    if not isinstance(value, str) or not value.strip():
        raise ApiError("event_date is required", 400)
    raw = value.strip().replace("T", " ")
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M"):
        try:
            parsed = datetime.strptime(raw, fmt)
            return parsed.strftime("%Y-%m-%d %H:%M")
        except ValueError:
            continue
    raise ApiError("event_date must look like YYYY-MM-DDTHH:MM", 400)


def seat_sort_key(seat_number):
    match = SEAT_RE.match(seat_number or "")
    if not match:
        return (seat_number or "", 0)
    return (match.group(1).upper(), int(match.group(2)))


def parse_seat_number(seat):
    match = SEAT_RE.match(seat.get("seat_number", ""))
    return int(match.group(2)) if match else 0


def get_session_user():
    """Return the logged-in user (cached per request), or None."""
    if "session_user" in g:
        return g.session_user

    user = None
    user_id = session.get("user_id")
    if user_id is not None:
        row = get_db().execute(
            "SELECT user_id, name, email, role, created_at FROM Users WHERE user_id = ?",
            (user_id,),
        ).fetchone()
        if row is None:
            session.clear()
        else:
            user = row_to_dict(row)

    g.session_user = user
    return user


@app.context_processor
def inject_current_user():
    return {"current_user": get_session_user()}


def login_required_api(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        if get_session_user() is None:
            return jsonify(error="Authentication required"), 401
        return view(*args, **kwargs)

    return wrapped


def admin_required_api(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        user = get_session_user()
        if user is None:
            return jsonify(error="Authentication required"), 401
        if user["role"] != "admin":
            return jsonify(error="Administrator access required"), 403
        return view(*args, **kwargs)

    return wrapped


def page_login_required(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        if get_session_user() is None:
            return redirect(url_for("login_page", next=request.path))
        return view(*args, **kwargs)

    return wrapped


def page_admin_required(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        user = get_session_user()
        if user is None:
            return redirect(url_for("login_page", next=request.path))
        if user["role"] != "admin":
            return redirect(url_for("dashboard_page"))
        return view(*args, **kwargs)

    return wrapped


# ---------------------------------------------------------------------------
# Event query helpers
# ---------------------------------------------------------------------------

EVENT_SELECT = """
    SELECT e.event_id,
           e.title,
           e.category,
           e.event_date,
           e.ticket_price,
           e.status,
           v.venue_id,
           v.name            AS venue_name,
           v.location        AS venue_location,
           v.total_capacity,
           COUNT(s.seat_id)  AS total_seats,
           COALESCE(SUM(CASE WHEN s.status = 'available' THEN 1 ELSE 0 END), 0) AS available_seats,
           COALESCE(SUM(CASE WHEN s.status = 'booked'    THEN 1 ELSE 0 END), 0) AS booked_seats,
           COALESCE(SUM(CASE WHEN s.status = 'reserved'  THEN 1 ELSE 0 END), 0) AS reserved_seats
      FROM Events e
      JOIN Venues v ON v.venue_id = e.venue_id
      LEFT JOIN Seats s ON s.event_id = e.event_id
"""


def query_events(where="", params=(), order=""):
    sql = f"{EVENT_SELECT} {where} GROUP BY e.event_id {order}"
    rows = get_db().execute(sql, params).fetchall()
    return [row_to_dict(row) for row in rows]


def get_event(event_id):
    rows = query_events("WHERE e.event_id = ?", (event_id,))
    return rows[0] if rows else None


# ---------------------------------------------------------------------------
# Error handling
# ---------------------------------------------------------------------------


@app.errorhandler(ApiError)
def handle_api_error(error):
    return jsonify(error=error.message), error.status


@app.errorhandler(404)
def handle_not_found(_error):
    if request.path.startswith("/api/"):
        return jsonify(error="Not found"), 404
    return render_template("404.html", page_title="Page not found"), 404


@app.errorhandler(500)
def handle_server_error(error):
    if request.path.startswith("/api/"):
        return jsonify(error="Internal server error"), 500
    return render_template("500.html", page_title="Something went wrong"), 500


@app.after_request
def prevent_api_caching(response):
    if request.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store, max-age=0"
        # Trigger_Log rows are written inside SQLite, so pick up anything new
        # (including changes made from the sqlite3 CLI) for stdout/sql.log.
        sql_log.sync_trigger_events(DATABASE)
    return response


# ---------------------------------------------------------------------------
# Page routes
# ---------------------------------------------------------------------------


@app.get("/")
@page_login_required
def dashboard_page():
    return render_template("dashboard.html", page_title="Dashboard")


@app.get("/login")
def login_page():
    if get_session_user() is not None:
        return redirect(url_for("dashboard_page"))
    next_url = request.args.get("next", "")
    if not next_url.startswith("/") or next_url.startswith("//"):
        next_url = ""
    return render_template("login.html", page_title="Sign in", next_url=next_url)


@app.get("/register")
def register_page():
    if get_session_user() is not None:
        return redirect(url_for("dashboard_page"))
    return render_template("register.html", page_title="Create account")


@app.get("/events/<int:event_id>")
@page_login_required
def event_page(event_id):
    exists = get_db().execute(
        "SELECT 1 FROM Events WHERE event_id = ?", (event_id,)
    ).fetchone()
    if exists is None:
        return render_template("404.html", page_title="Event not found"), 404
    return render_template("event.html", page_title="Seat map", event_id=event_id)


@app.get("/bookings")
@page_login_required
def bookings_page():
    return render_template("bookings.html", page_title="My bookings")


@app.get("/audit")
@page_login_required
def audit_page():
    return render_template("audit.html", page_title="Live activity")


@app.get("/sql-log")
@page_login_required
def sql_log_page():
    return render_template("sql_log.html", page_title="SQL query log")


@app.get("/database")
@page_login_required
def database_page():
    return render_template("database.html", page_title="Database explorer")


@app.get("/admin")
@page_admin_required
def admin_page():
    return render_template("admin.html", page_title="Admin console")


# ---------------------------------------------------------------------------
# Auth API
# ---------------------------------------------------------------------------


@app.post("/api/register")
def api_register():
    data = request.get_json(silent=True) or {}
    name = str(data.get("name", "")).strip()
    email = str(data.get("email", "")).strip().lower()
    password = str(data.get("password", ""))

    if not name or not email or not password:
        raise ApiError("Name, email and password are required", 400)
    if len(name) > 80:
        raise ApiError("Name must be 80 characters or fewer", 400)
    if not EMAIL_RE.match(email):
        raise ApiError("Please enter a valid email address", 400)
    if len(password) < 6:
        raise ApiError("Password must be at least 6 characters", 400)

    db = get_db()
    if db.execute("SELECT 1 FROM Users WHERE email = ?", (email,)).fetchone():
        raise ApiError("Email already registered", 409)

    try:
        cursor = db.execute(
            "INSERT INTO Users (name, email, password_hash, role) VALUES (?, ?, ?, 'user')",
            (name, email, generate_password_hash(password)),
        )
    except sqlite3.IntegrityError:
        raise ApiError("Email already registered", 409)

    return (
        jsonify(
            message="Account created. Please sign in.",
            user_id=cursor.lastrowid,
        ),
        201,
    )


@app.post("/api/login")
def api_login():
    data = request.get_json(silent=True) or {}
    email = str(data.get("email", "")).strip().lower()
    password = str(data.get("password", ""))

    if not email or not password:
        raise ApiError("Email and password are required", 400)

    user = get_db().execute(
        "SELECT * FROM Users WHERE email = ?", (email,)
    ).fetchone()

    if user is None or not check_password_hash(user["password_hash"], password):
        raise ApiError("Invalid email or password", 401)

    session.clear()
    session["user_id"] = user["user_id"]
    session.permanent = True

    return jsonify(
        message="Signed in",
        user={
            "user_id": user["user_id"],
            "name": user["name"],
            "email": user["email"],
            "role": user["role"],
        },
        redirect="/admin" if user["role"] == "admin" else "/",
    )


@app.post("/api/logout")
def api_logout():
    session.clear()
    return jsonify(message="Signed out")


@app.get("/api/me")
@login_required_api
def api_me():
    return jsonify(user=get_session_user())


# ---------------------------------------------------------------------------
# Events API
# ---------------------------------------------------------------------------


@app.get("/api/events")
def api_events():
    q = (request.args.get("q") or "").strip()
    if q:
        like = f"%{q}%"
        rows = query_events(
            """WHERE e.title LIKE ? OR e.category LIKE ?
                    OR v.name LIKE ? OR v.location LIKE ?""",
            (like, like, like, like),
            "ORDER BY e.event_date ASC, e.event_id ASC",
        )
    else:
        rows = query_events(order="ORDER BY e.event_date ASC, e.event_id ASC")
    return jsonify(events=rows, count=len(rows), query=q)


@app.get("/api/events/<int:event_id>")
def api_event_detail(event_id):
    event = get_event(event_id)
    if event is None:
        raise ApiError("Event not found", 404)
    return jsonify(event=event)


@app.post("/api/events")
@admin_required_api
def api_create_event():
    data = request.get_json(silent=True) or {}
    title = str(data.get("title", "")).strip()
    category = str(data.get("category", "")).strip()
    if not title or not category:
        raise ApiError("Title and category are required", 400)
    if len(title) > 120 or len(category) > 40:
        raise ApiError("Title or category is too long", 400)

    event_date = normalize_event_date(data.get("event_date"))
    price = parse_price(data.get("ticket_price"))
    venue_id = parse_int(data.get("venue_id"), "venue_id")
    rows = parse_int(data.get("rows", 5), "rows")
    per_row = parse_int(data.get("seats_per_row", 6), "seats_per_row")

    if not 1 <= rows <= MAX_ROWS:
        raise ApiError(f"rows must be between 1 and {MAX_ROWS}", 400)
    if not 1 <= per_row <= MAX_SEATS_PER_ROW:
        raise ApiError(f"seats_per_row must be between 1 and {MAX_SEATS_PER_ROW}", 400)

    total_seats = rows * per_row
    db = get_db()

    with write_transaction(db):
        venue = db.execute(
            "SELECT venue_id, name, total_capacity FROM Venues WHERE venue_id = ?",
            (venue_id,),
        ).fetchone()
        if venue is None:
            raise ApiError("Venue not found", 404)
        if total_seats > venue["total_capacity"]:
            raise ApiError(
                f"Seat layout ({total_seats}) exceeds {venue['name']} capacity "
                f"({venue['total_capacity']})",
                400,
            )

        cursor = db.execute(
            """INSERT INTO Events
                   (venue_id, title, category, event_date, ticket_price, status)
               VALUES (?, ?, ?, ?, ?, 'Available')""",
            (venue_id, title, category, event_date, price),
        )
        event_id = cursor.lastrowid

        for row_index in range(rows):
            row_label = chr(ord("A") + row_index)
            for seat_index in range(1, per_row + 1):
                db.execute(
                    "INSERT INTO Seats (event_id, seat_number, row_label) VALUES (?, ?, ?)",
                    (event_id, f"{row_label}{seat_index}", row_label),
                )

    return (
        jsonify(
            message=f"Event created with {total_seats} seats.",
            event_id=event_id,
            seats_created=total_seats,
        ),
        201,
    )


@app.put("/api/events/<int:event_id>")
@admin_required_api
def api_update_event(event_id):
    data = request.get_json(silent=True) or {}
    db = get_db()

    with write_transaction(db):
        current = db.execute(
            "SELECT * FROM Events WHERE event_id = ?", (event_id,)
        ).fetchone()
        if current is None:
            raise ApiError("Event not found", 404)

        fields = []
        params = []

        if "title" in data:
            title = str(data.get("title", "")).strip()
            if not title or len(title) > 120:
                raise ApiError("Title is required (max 120 characters)", 400)
            fields.append("title = ?")
            params.append(title)

        if "category" in data:
            category = str(data.get("category", "")).strip()
            if not category or len(category) > 40:
                raise ApiError("Category is required (max 40 characters)", 400)
            fields.append("category = ?")
            params.append(category)

        if "event_date" in data:
            fields.append("event_date = ?")
            params.append(normalize_event_date(data.get("event_date")))

        if "ticket_price" in data:
            fields.append("ticket_price = ?")
            params.append(parse_price(data.get("ticket_price")))

        if "venue_id" in data:
            venue_id = parse_int(data.get("venue_id"), "venue_id")
            venue = db.execute(
                "SELECT venue_id, name, total_capacity FROM Venues WHERE venue_id = ?",
                (venue_id,),
            ).fetchone()
            if venue is None:
                raise ApiError("Venue not found", 404)
            seat_count = db.execute(
                "SELECT COUNT(*) FROM Seats WHERE event_id = ?", (event_id,)
            ).fetchone()[0]
            if seat_count > venue["total_capacity"]:
                raise ApiError(
                    f"That venue only holds {venue['total_capacity']} people "
                    f"({seat_count} seats already exist in this event)",
                    400,
                )
            fields.append("venue_id = ?")
            params.append(venue_id)

        if "status" in data:
            status = str(data.get("status", "")).strip()
            if status not in ("Available", "Cancelled"):
                raise ApiError(
                    "status must be 'Available' or 'Cancelled' (Sold Out is automatic)",
                    400,
                )
            if status == "Available":
                available = db.execute(
                    "SELECT COUNT(*) FROM Seats WHERE event_id = ? AND status = 'available'",
                    (event_id,),
                ).fetchone()[0]
                if available == 0:
                    raise ApiError(
                        "Cannot mark this event Available — it has no free seats",
                        409,
                    )
            fields.append("status = ?")
            params.append(status)

        if not fields:
            raise ApiError("No valid fields were supplied", 400)

        params.append(event_id)
        db.execute(f"UPDATE Events SET {', '.join(fields)} WHERE event_id = ?", params)

    return jsonify(message="Event updated.", event=get_event(event_id))


@app.delete("/api/events/<int:event_id>")
@admin_required_api
def api_delete_event(event_id):
    db = get_db()
    if db.execute("SELECT 1 FROM Events WHERE event_id = ?", (event_id,)).fetchone() is None:
        raise ApiError("Event not found", 404)

    try:
        db.execute("DELETE FROM Events WHERE event_id = ?", (event_id,))
    except sqlite3.IntegrityError:
        booking_count = db.execute(
            "SELECT COUNT(*) FROM Bookings WHERE event_id = ?", (event_id,)
        ).fetchone()[0]
        raise ApiError(
            f"Cannot delete this event: {booking_count} booking(s) reference it. "
            "The ON DELETE RESTRICT rule protected your data — cancel/remove the "
            "bookings first, or keep the event and mark it Cancelled.",
            409,
        )

    return jsonify(message="Event deleted.")


# ---------------------------------------------------------------------------
# Venues API
# ---------------------------------------------------------------------------


@app.get("/api/venues")
def api_venues():
    rows = get_db().execute(
        """SELECT v.venue_id, v.name, v.location, v.total_capacity,
                  COUNT(e.event_id) AS event_count
             FROM Venues v
             LEFT JOIN Events e ON e.venue_id = v.venue_id
            GROUP BY v.venue_id
            ORDER BY v.name ASC"""
    ).fetchall()
    return jsonify(venues=[row_to_dict(row) for row in rows])


# ---------------------------------------------------------------------------
# Seats + smart allocation API
# ---------------------------------------------------------------------------


@app.get("/api/events/<int:event_id>/seats")
def api_event_seats(event_id):
    event = get_event(event_id)
    if event is None:
        raise ApiError("Event not found", 404)

    rows = get_db().execute(
        """SELECT seat_id, seat_number, row_label, status
             FROM Seats
            WHERE event_id = ?
            ORDER BY row_label ASC, CAST(SUBSTR(seat_number, 2) AS INTEGER) ASC""",
        (event_id,),
    ).fetchall()
    seats = [row_to_dict(row) for row in rows]
    counts = {
        "total": len(seats),
        "available": sum(1 for seat in seats if seat["status"] == "available"),
        "booked": sum(1 for seat in seats if seat["status"] == "booked"),
        "reserved": sum(1 for seat in seats if seat["status"] == "reserved"),
    }
    return jsonify(event=event, seats=seats, counts=counts)


@app.post("/api/events/<int:event_id>/auto-allocate")
def api_auto_allocate(event_id):
    data = request.get_json(silent=True) or {}
    count = parse_int(data.get("count"), "count")
    if not 1 <= count <= MAX_SEATS_PER_BOOKING:
        raise ApiError(f"count must be between 1 and {MAX_SEATS_PER_BOOKING}", 400)

    event = get_event(event_id)
    if event is None:
        raise ApiError("Event not found", 404)
    if event["status"] == "Cancelled":
        raise ApiError("This event has been cancelled", 409)

    seats = [
        row_to_dict(row)
        for row in get_db()
        .execute(
            """SELECT seat_id, seat_number, row_label, status
                 FROM Seats
                WHERE event_id = ? AND status = 'available'
                ORDER BY row_label ASC,
                         CAST(SUBSTR(seat_number, 2) AS INTEGER) ASC""",
            (event_id,),
        )
        .fetchall()
    ]

    if len(seats) < count:
        raise ApiError(
            f"Only {len(seats)} seat(s) remain for this event — cannot allocate {count}.",
            409,
        )

    # Group by row and pick the first contiguous block. Rows are ordered from
    # the stage (A) backwards, so the earliest block is the "best" one.
    rows = {}
    for seat in seats:
        rows.setdefault(seat["row_label"], []).append(seat)

    for label in sorted(rows):
        row_seats = sorted(rows[label], key=parse_seat_number)
        numbers = [parse_seat_number(seat) for seat in row_seats]
        for start in range(0, len(row_seats) - count + 1):
            window = numbers[start : start + count]
            if window[-1] - window[0] == count - 1:
                chosen = row_seats[start : start + count]
                return jsonify(
                    seats=chosen,
                    contiguous=True,
                    message=(
                        "Best block found in row "
                        f"{label}: {chosen[0]['seat_number']}–{chosen[-1]['seat_number']}"
                    ),
                )

    raise ApiError(
        f"No block of {count} contiguous seats is available. "
        "Try a smaller count or select seats manually.",
        409,
    )


# ---------------------------------------------------------------------------
# Bookings API
# ---------------------------------------------------------------------------


@app.post("/api/bookings")
@login_required_api
def api_create_booking():
    user = get_session_user()
    data = request.get_json(silent=True) or {}
    event_id = parse_int(data.get("event_id"), "event_id")
    seat_ids_raw = data.get("seat_ids")

    if not isinstance(seat_ids_raw, list) or not seat_ids_raw:
        raise ApiError("seat_ids must be a non-empty list", 400)

    try:
        seat_ids = [int(value) for value in seat_ids_raw]
    except (TypeError, ValueError):
        raise ApiError("seat_ids must contain integers", 400)

    if len(seat_ids) != len(set(seat_ids)):
        raise ApiError("Duplicate seats are not allowed in one booking", 400)
    if len(seat_ids) > MAX_SEATS_PER_BOOKING:
        raise ApiError(f"A booking can hold at most {MAX_SEATS_PER_BOOKING} seats", 400)

    db = get_db()
    booking_id = None
    total_amount = 0.0
    seat_numbers = []

    try:
        with write_transaction(db):
            event = db.execute(
                "SELECT event_id, title, ticket_price, status FROM Events WHERE event_id = ?",
                (event_id,),
            ).fetchone()
            if event is None:
                raise ApiError("Event not found", 404)
            if event["status"] == "Cancelled":
                raise ApiError("This event has been cancelled — booking is closed", 409)

            placeholders = ",".join("?" for _ in seat_ids)
            seats = db.execute(
                f"""SELECT seat_id, seat_number, status, event_id
                      FROM Seats
                     WHERE seat_id IN ({placeholders})""",
                seat_ids,
            ).fetchall()

            if len(seats) != len(seat_ids):
                raise ApiError("One or more selected seats do not exist", 400)
            if any(seat["event_id"] != event_id for seat in seats):
                raise ApiError("Selected seats do not belong to this event", 400)

            unavailable = sorted(
                (seat["seat_number"] for seat in seats if seat["status"] != "available"),
                key=seat_sort_key,
            )
            if unavailable:
                raise ApiError(
                    "Seat(s) "
                    + ", ".join(unavailable)
                    + " are no longer available — refresh the seat map",
                    409,
                )

            total_amount = round(event["ticket_price"] * len(seats), 2)
            cursor = db.execute(
                "INSERT INTO Bookings (user_id, event_id, total_amount) VALUES (?, ?, ?)",
                (user["user_id"], event_id, total_amount),
            )
            booking_id = cursor.lastrowid

            for seat in seats:
                db.execute(
                    "INSERT INTO Booking_Details (booking_id, seat_id) VALUES (?, ?)",
                    (booking_id, seat["seat_id"]),
                )

            seat_numbers = sorted(
                (seat["seat_number"] for seat in seats), key=seat_sort_key
            )
    except sqlite3.IntegrityError as error:
        if "Seat is already occupied" in str(error):
            record_blocked_trigger(
                "trg_prevent_double_booking",
                "Booking_Details",
                "INSERT",
                "Blocked duplicate booking for seat id(s) "
                + ", ".join(str(seat) for seat in seat_ids)
                + f" by {user['name']}",
            )
        raise ApiError(f"Booking rejected by the database: {error}", 409)

    return (
        jsonify(
            message=f"Booking #{booking_id} confirmed for {len(seat_ids)} seat(s).",
            booking_id=booking_id,
            event_id=event_id,
            total_amount=total_amount,
            seats=seat_numbers,
            status="confirmed",
        ),
        201,
    )


@app.get("/api/bookings/my")
@login_required_api
def api_my_bookings():
    user = get_session_user()
    rows = get_db().execute(
        """SELECT b.booking_id,
                  b.event_id,
                  b.total_amount,
                  b.status,
                  b.booking_time,
                  e.title,
                  e.category,
                  e.event_date,
                  v.name     AS venue_name,
                  v.location AS venue_location,
                  COALESCE((
                      SELECT GROUP_CONCAT(s.seat_number, ',')
                        FROM Booking_Details bd
                        JOIN Seats s ON s.seat_id = bd.seat_id
                       WHERE bd.booking_id = b.booking_id
                  ), '') AS seat_list
             FROM Bookings b
             JOIN Events e ON e.event_id = b.event_id
             JOIN Venues v ON v.venue_id = e.venue_id
            WHERE b.user_id = ?
            ORDER BY b.booking_time DESC, b.booking_id DESC""",
        (user["user_id"],),
    ).fetchall()

    bookings = []
    for row in rows:
        booking = row_to_dict(row)
        booking["seats"] = sorted(
            [seat for seat in booking.pop("seat_list").split(",") if seat],
            key=seat_sort_key,
        )
        bookings.append(booking)

    confirmed = [b for b in bookings if b["status"] == "confirmed"]
    return jsonify(
        bookings=bookings,
        summary={
            "total": len(bookings),
            "confirmed": len(confirmed),
            "cancelled": len(bookings) - len(confirmed),
            "total_spent": round(sum(b["total_amount"] for b in confirmed), 2),
        },
    )


@app.post("/api/bookings/<int:booking_id>/cancel")
@login_required_api
def api_cancel_booking(booking_id):
    user = get_session_user()
    db = get_db()

    booking = db.execute(
        """SELECT b.*, e.title
             FROM Bookings b
             JOIN Events e ON e.event_id = b.event_id
            WHERE b.booking_id = ?""",
        (booking_id,),
    ).fetchone()

    if booking is None:
        raise ApiError("Booking not found", 404)
    if booking["user_id"] != user["user_id"] and user["role"] != "admin":
        raise ApiError("You can only cancel your own bookings", 403)
    if booking["status"] == "cancelled":
        raise ApiError("This booking is already cancelled", 409)

    seats = [
        row["seat_number"]
        for row in db.execute(
            """SELECT s.seat_number
                 FROM Booking_Details bd
                 JOIN Seats s ON s.seat_id = bd.seat_id
                WHERE bd.booking_id = ?""",
            (booking_id,),
        ).fetchall()
    ]

    with write_transaction(db):
        cursor = db.execute(
            "UPDATE Bookings SET status = 'cancelled' WHERE booking_id = ? AND status = 'confirmed'",
            (booking_id,),
        )
        if cursor.rowcount != 1:
            raise ApiError("Booking could not be cancelled", 409)

    return jsonify(
        message="Booking cancelled — the seat-release trigger fired.",
        booking_id=booking_id,
        status="cancelled",
        seats=sorted(seats, key=seat_sort_key),
        event_title=booking["title"],
    )


# ---------------------------------------------------------------------------
# Audit + aggregate statistics API
# ---------------------------------------------------------------------------


@app.get("/api/audit-logs")
@login_required_api
def api_audit_logs():
    limit = request.args.get("limit", default=30, type=int) or 30
    limit = max(1, min(limit, 100))

    db = get_db()
    logs = [
        row_to_dict(row)
        for row in db.execute(
            """SELECT log_id, table_name, action, record_id, details, timestamp
                 FROM Audit_Log
                ORDER BY log_id DESC
                LIMIT ?""",
            (limit,),
        ).fetchall()
    ]

    seats_total = db.execute("SELECT COUNT(*) FROM Seats").fetchone()[0]
    seats_booked = db.execute(
        "SELECT COUNT(*) FROM Seats WHERE status = 'booked'"
    ).fetchone()[0]

    top_event = db.execute(
        """SELECT e.title, v.name AS venue_name,
                  SUM(b.total_amount) AS revenue,
                  COUNT(*)            AS bookings
             FROM Bookings b
             JOIN Events e ON e.event_id = b.event_id
             JOIN Venues v ON v.venue_id = e.venue_id
            WHERE b.status = 'confirmed'
            GROUP BY e.event_id
            ORDER BY revenue DESC
            LIMIT 1"""
    ).fetchone()

    stats = {
        "confirmed_bookings": db.execute(
            "SELECT COUNT(*) FROM Bookings WHERE status = 'confirmed'"
        ).fetchone()[0],
        "cancelled_bookings": db.execute(
            "SELECT COUNT(*) FROM Bookings WHERE status = 'cancelled'"
        ).fetchone()[0],
        "revenue": round(
            db.execute(
                "SELECT COALESCE(SUM(total_amount), 0) FROM Bookings WHERE status = 'confirmed'"
            ).fetchone()[0],
            2,
        ),
        "seats_total": seats_total,
        "seats_booked": seats_booked,
        "seats_available": db.execute(
            "SELECT COUNT(*) FROM Seats WHERE status = 'available'"
        ).fetchone()[0],
        "occupancy": round(seats_booked / seats_total * 100, 1) if seats_total else 0.0,
        "users": db.execute("SELECT COUNT(*) FROM Users").fetchone()[0],
        "events": db.execute("SELECT COUNT(*) FROM Events").fetchone()[0],
        "audit_entries": db.execute("SELECT COUNT(*) FROM Audit_Log").fetchone()[0],
        "top_event": row_to_dict(top_event),
    }

    return jsonify(
        logs=logs,
        stats=stats,
        server_time=datetime.now(timezone.utc).isoformat(),
    )


# ---------------------------------------------------------------------------
# SQL trace log API
# ---------------------------------------------------------------------------


@app.get("/api/sql-log")
@login_required_api
def api_sql_log():
    since = request.args.get("since", default=0, type=int) or 0
    trigger_since = request.args.get("trigger_since", default=0, type=int) or 0
    db = get_db()
    entries = sql_log.entries_since(since)
    triggers = [
        {"name": row["name"], "table": row["tbl_name"], "sql": row["sql"]}
        for row in db.execute(
            """SELECT name, tbl_name, sql
                 FROM sqlite_master
                WHERE type = 'trigger'
                ORDER BY name"""
        )
    ]

    trigger_entries = []
    trigger_total = 0
    try:
        trigger_entries = [
            row_to_dict(row)
            for row in db.execute(
                """SELECT trigger_log_id, trigger_name, table_name, operation,
                          record_id, details, timestamp
                     FROM Trigger_Log
                    WHERE trigger_log_id > ?
                    ORDER BY trigger_log_id
                    LIMIT 200""",
                (trigger_since,),
            )
        ]
        trigger_total = db.execute(
            "SELECT COALESCE(MAX(trigger_log_id), 0) FROM Trigger_Log"
        ).fetchone()[0]
    except sqlite3.Error:
        # Older databases created before Trigger_Log existed.
        pass

    return jsonify(
        entries=entries,
        trigger_entries=trigger_entries,
        triggers=triggers,
        total=sql_log.total(),
        trigger_total=trigger_total,
        buffer_size=sql_log.buffer_size(),
        enabled=sql_log.enabled(),
        log_file=sql_log.log_path(),
        server_time=datetime.now(timezone.utc).isoformat(),
    )


# ---------------------------------------------------------------------------
# Database explorer API
# ---------------------------------------------------------------------------

DB_TABLES = {
    "Users": {"label": "Users", "order": "user_id", "hidden": ("password_hash",)},
    "Venues": {"label": "Venues", "order": "venue_id"},
    "Events": {"label": "Events", "order": "event_id"},
    "Seats": {
        "label": "Seats",
        "order": "event_id, row_label, CAST(SUBSTR(seat_number, 2) AS INTEGER)",
    },
    "Bookings": {"label": "Bookings", "order": "booking_id DESC"},
    "Booking_Details": {"label": "Booking details", "order": "detail_id"},
    "Audit_Log": {"label": "Audit log", "order": "log_id DESC"},
    "Trigger_Log": {
        "label": "Trigger executions",
        "order": "trigger_log_id DESC",
    },
}


def _json_value(value):
    if isinstance(value, bytes):
        return f"<{len(value)} bytes>"
    return value


def _trigger_rows(db):
    return [
        {"name": row["name"], "table": row["tbl_name"], "sql": row["sql"]}
        for row in db.execute(
            """SELECT name, tbl_name, sql
                 FROM sqlite_master
                WHERE type = 'trigger'
                ORDER BY name"""
        )
    ]


@app.get("/api/database/overview")
@login_required_api
def api_database_overview():
    db = get_db()
    tables = []
    total_rows = 0
    for name, meta in DB_TABLES.items():
        count = db.execute(f'SELECT COUNT(*) FROM "{name}"').fetchone()[0]
        total_rows += count
        tables.append({"name": name, "label": meta["label"], "rows": count})

    size = os.path.getsize(DATABASE) if os.path.exists(DATABASE) else 0
    return jsonify(
        database=os.path.basename(DATABASE),
        size_bytes=size,
        tables=tables,
        total_rows=total_rows,
        triggers=_trigger_rows(db),
        sqlite_version=sqlite3.sqlite_version,
        server_time=datetime.now(timezone.utc).isoformat(),
    )


@app.get("/api/database/table/<table>")
@login_required_api
def api_database_table(table):
    meta = DB_TABLES.get(table)
    if meta is None:
        raise ApiError("Unknown table", 404)

    db = get_db()
    hidden = set(meta.get("hidden", ()))
    column_rows = db.execute(f'PRAGMA table_info("{table}")').fetchall()
    columns = [
        {
            "name": row["name"],
            "type": row["type"] or "TEXT",
            "primary_key": bool(row["pk"]),
        }
        for row in column_rows
        if row["name"] not in hidden
    ]
    if not columns:
        raise ApiError("Table has no readable columns", 400)

    limit = request.args.get("limit", default=50, type=int) or 50
    limit = min(max(limit, 10), 200)
    offset = request.args.get("offset", default=0, type=int) or 0
    offset = max(offset, 0)

    total = db.execute(f'SELECT COUNT(*) FROM "{table}"').fetchone()[0]
    column_sql = ", ".join(f'"{column["name"]}"' for column in columns)
    rows = db.execute(
        f'SELECT {column_sql} FROM "{table}" ORDER BY {meta["order"]} LIMIT ? OFFSET ?',
        (limit, offset),
    ).fetchall()

    return jsonify(
        table=table,
        label=meta["label"],
        columns=columns,
        rows=[
            [_json_value(row[column["name"]]) for column in columns] for row in rows
        ],
        total=total,
        limit=limit,
        offset=offset,
    )


@app.post("/api/database/query")
@login_required_api
def api_database_query():
    data = request.get_json(silent=True) or {}
    sql = str(data.get("sql", "")).strip()
    if not sql:
        raise ApiError("Enter a SELECT query to run", 400)
    if len(sql) > 5000:
        raise ApiError("Query is too long", 400)
    if not re.match(r"(?is)^(select|with)\b", sql):
        raise ApiError("Only read-only SELECT and WITH queries are allowed", 400)
    if re.search(r"(?i)\bpassword_hash\b", sql):
        raise ApiError("password_hash is not exposed by the explorer", 400)

    # A separate, read-only connection keeps the demo safe: even a crafted
    # query cannot modify the database, and a slow query is interrupted.
    connection = sqlite3.connect(DATABASE, timeout=5)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA query_only = ON")
    connection.execute("PRAGMA busy_timeout = 5000")
    deadline = time.monotonic() + 3.0
    connection.set_progress_handler(
        lambda: 1 if time.monotonic() > deadline else 0, 10000
    )
    connection = sql_log.wrap(connection)

    try:
        started = time.perf_counter()
        try:
            cursor = connection.execute(sql)
            columns = [item[0] for item in cursor.description or ()]
            fetched = cursor.fetchmany(201)
        except sqlite3.Error as error:
            raise ApiError(f"SQL error: {error}", 400)
        duration = round((time.perf_counter() - started) * 1000, 2)
    finally:
        connection.close()

    truncated = len(fetched) > 200
    rows = [[_json_value(value) for value in row] for row in fetched[:200]]
    return jsonify(
        columns=columns,
        rows=rows,
        row_count=len(rows),
        truncated=truncated,
        duration_ms=duration,
    )


# ---------------------------------------------------------------------------
# Entrypoint
# ---------------------------------------------------------------------------


if __name__ == "__main__":
    if not os.path.exists(DATABASE):
        print("✗ database.db not found. Run: python init_db.py")
        raise SystemExit(1)
    port = int(os.environ.get("PORT", "5000"))
    print(f"SeatSync running on http://127.0.0.1:{port} (db: {DATABASE})")
    app.run(host="127.0.0.1", port=port, debug=os.environ.get("FLASK_DEBUG", "1") == "1")
