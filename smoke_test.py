#!/usr/bin/env python3
"""End-to-end smoke test for SeatSync (no running server required).

Creates a throwaway SQLite database, boots the Flask app with its test client
and walks the UT/ST matrix: auth, search, booking, triggers, cancellation,
admin CRUD and FK protection.

Run:
    .venv/bin/python smoke_test.py
"""

import os
import shutil
import sqlite3
import sys
import tempfile
import uuid

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
TMP_DIR = tempfile.mkdtemp(prefix="seatsync-smoke-")
DB_PATH = os.path.join(TMP_DIR, "smoke.db")

os.environ["CCA_DB"] = DB_PATH
os.environ["SECRET_KEY"] = "smoke-test-secret"
os.environ["FLASK_DEBUG"] = "0"
os.environ["SQL_LOG"] = "1"
os.environ["SQL_LOG_STDOUT"] = "0"
os.environ["SQL_LOG_FILE"] = os.path.join(TMP_DIR, "sql.log")

import init_db  # noqa: E402  (environment must be set first)
import app as app_module  # noqa: E402


passed = 0
failed = 0


def check(name, condition, detail=""):
    global passed, failed
    if condition:
        passed += 1
        print(f"  \033[32m✓\033[0m {name}")
    else:
        failed += 1
        print(f"  \033[31m✗\033[0m {name}" + (f" — {detail}" if detail else ""))


def db():
    conn = sqlite3.connect(DB_PATH, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def main():
    print("\nSeatSync smoke test")
    print("=" * 58)
    init_db.init_database(DB_PATH)
    flask_app = app_module.app
    flask_app.config.update(TESTING=True)

    user1 = flask_app.test_client()
    user2 = flask_app.test_client()
    admin = flask_app.test_client()

    email1 = f"smoke_{uuid.uuid4().hex[:8]}@example.com"
    email2 = f"smoke_{uuid.uuid4().hex[:8]}@example.com"

    # ------------------------------------------------------------------ auth
    print("\nAuth")
    response = user1.post(
        "/api/register", json={"name": "Smoke One", "email": email1, "password": "secret123"}
    )
    data = response.get_json() or {}
    check("UT-01 registration returns 201", response.status_code == 201, str(data))
    check("UT-01 user row exists in SQLite", db().execute(
        "SELECT COUNT(*) FROM Users WHERE email = ?", (email1,)
    ).fetchone()[0] == 1)

    response = user1.post(
        "/api/register", json={"name": "Smoke One", "email": email1, "password": "secret123"}
    )
    data = response.get_json() or {}
    check("UT-02 duplicate email returns 409", response.status_code == 409, str(data))
    check(
        "UT-02 exact message is 'Email already registered'",
        data.get("error") == "Email already registered",
        str(data),
    )

    response = user1.post("/api/login", json={"email": email1, "password": "wrong-password"})
    check("UT-04 wrong password returns 401", response.status_code == 401, response.get_json())

    response = user1.post("/api/login", json={"email": email1, "password": "secret123"})
    data = response.get_json() or {}
    check("UT-03 login returns 200", response.status_code == 200, str(data))
    check("UT-03 role is user", data.get("user", {}).get("role") == "user", str(data))

    response = user1.get("/api/me")
    check("GET /api/me returns the session user", response.status_code == 200)
    response = user1.get("/")
    check("Authenticated dashboard renders", response.status_code == 200)

    # ---------------------------------------------------------------- search
    print("\nSearch + events")
    response = user1.get("/api/events?q=aurora")
    data = response.get_json() or {}
    events = data.get("events", [])
    check("ST-05 search returns matching rows", response.status_code == 200 and len(events) >= 1, str(data))
    check(
        "ST-05 results really match the keyword",
        all(
            "aurora" in " ".join(
                [event["title"], event["category"], event["venue_name"], event["venue_location"]]
            ).lower()
            for event in events
        ),
    )

    response = user1.get("/api/events")
    all_events = (response.get_json() or {}).get("events", [])
    target = next(
        (
            event
            for event in all_events
            if event["status"] == "Available" and event["available_seats"] >= 4
        ),
        None,
    )
    check("Seeded catalogue is present", target is not None, f"{len(all_events)} events")
    if target is None:
        raise SystemExit(1)

    # ------------------------------------------------------- auto-allocation
    response = user1.post(
        f"/api/events/{target['event_id']}/auto-allocate", json={"count": 2}
    )
    allocation = response.get_json() or {}
    allocated = allocation.get("seats", [])
    check("Auto-allocation returns 2 seats", response.status_code == 200 and len(allocated) == 2, str(allocation))
    if allocated:
        numbers = sorted(int("".join(filter(str.isdigit, seat["seat_number"]))) for seat in allocated)
        check("Auto-allocated seats are contiguous", numbers[1] - numbers[0] == 1, str(numbers))
        check("Auto-allocated seats share a row", allocated[0]["row_label"] == allocated[1]["row_label"])

    # --------------------------------------------------------------- booking
    print("\nBooking + triggers")
    seat_ids = [seat["seat_id"] for seat in allocated]
    response = user1.post(
        "/api/bookings", json={"event_id": target["event_id"], "seat_ids": seat_ids}
    )
    booking = response.get_json() or {}
    booking_id = booking.get("booking_id")
    check("ST-01 booking returns 201", response.status_code == 201, str(booking))
    check("ST-01 booking id returned", bool(booking_id), str(booking))
    check(
        "ST-04 mark-seat-booked trigger fired",
        db().execute(
            "SELECT COUNT(*) FROM Seats WHERE seat_id IN (?, ?) AND status = 'booked'",
            seat_ids,
        ).fetchone()[0] == 2,
    )
    audit_rows = db().execute(
        "SELECT details FROM Audit_Log WHERE table_name = 'Bookings' AND record_id = ? AND action = 'INSERT'",
        (booking_id,),
    ).fetchall()
    check("ST-04 insert audit trigger fired", len(audit_rows) == 1, str(audit_rows))

    response = user1.get("/api/audit-logs?limit=10")
    audit_data = response.get_json() or {}
    check(
        "Audit endpoint returns stats + logs",
        response.status_code == 200
        and audit_data.get("stats", {}).get("confirmed_bookings", 0) >= 1
        and len(audit_data.get("logs", [])) >= 1,
        str(audit_data.get("stats")),
    )

    # ------------------------------------------------------------- SQL trace
    response = user1.get("/api/sql-log")
    sql_data = response.get_json() or {}
    check(
        "SQL log endpoint returns traced statements",
        response.status_code == 200
        and sql_data.get("enabled") is True
        and len(sql_data.get("entries", [])) > 0,
        f"enabled={sql_data.get('enabled')} entries={len(sql_data.get('entries', []))}",
    )
    trigger_names = {t.get("trigger_name") for t in sql_data.get("trigger_entries", [])}
    check(
        "SQL log endpoint returns trigger executions",
        sql_data.get("trigger_total", 0) >= 3
        and {"trg_mark_seat_booked", "trg_booking_audit_insert", "trg_update_event_availability"}.issubset(
            trigger_names
        ),
        f"trigger_total={sql_data.get('trigger_total')} names={sorted(trigger_names)}",
    )
    check(
        "SQL log file is written to disk",
        os.path.exists(os.environ["SQL_LOG_FILE"])
        and os.path.getsize(os.environ["SQL_LOG_FILE"]) > 0,
        os.environ["SQL_LOG_FILE"],
    )
    with open(os.environ["SQL_LOG_FILE"], encoding="utf-8") as log_fh:
        log_text = log_fh.read()
    check(
        "SQL log file includes trigger executions",
        "TRIGGER trg_mark_seat_booked" in log_text,
        "missing TRIGGER entry in sql.log",
    )
    check(
        "Trace captures the session SELECT",
        any(
            "FROM Users" in entry.get("statement", "")
            for entry in sql_data.get("entries", [])
        ),
        "no Users SELECT in the buffer",
    )

    # -------------------------------------------------- trigger-level block
    conn = db()
    try:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute(
            "INSERT INTO Bookings (user_id, event_id, total_amount) VALUES (1, ?, 1)",
            (target["event_id"],),
        )
        raw_booking_id = conn.execute("SELECT MAX(booking_id) FROM Bookings").fetchone()[0]
        try:
            conn.execute(
                "INSERT INTO Booking_Details (booking_id, seat_id) VALUES (?, ?)",
                (raw_booking_id, seat_ids[0]),
            )
            check("Raw duplicate insert is blocked by SQLite trigger", False, "insert succeeded")
        except sqlite3.IntegrityError as error:
            check(
                "Raw duplicate insert is blocked by SQLite trigger",
                "Seat is already occupied" in str(error),
                str(error),
            )
    finally:
        conn.execute("ROLLBACK")
        conn.close()

    # ------------------------------------------ second user double-booking
    response = user2.post(
        "/api/register", json={"name": "Smoke Two", "email": email2, "password": "secret123"}
    )
    check("Second user registration works", response.status_code == 201)
    user2.post("/api/login", json={"email": email2, "password": "secret123"})
    response = user2.post(
        "/api/bookings", json={"event_id": target["event_id"], "seat_ids": seat_ids}
    )
    check("Double-booking another user's seat returns 409", response.status_code == 409, response.get_json())

    # ------------------------------------------------------------ cancellation
    response = user1.post(f"/api/bookings/{booking_id}/cancel", json={})
    data = response.get_json() or {}
    check("ST-04 cancel returns 200", response.status_code == 200, str(data))
    check(
        "ST-04 release-seats trigger fired",
        db().execute(
            "SELECT COUNT(*) FROM Seats WHERE seat_id IN (?, ?) AND status = 'available'",
            seat_ids,
        ).fetchone()[0] == 2,
    )
    check(
        "ST-04 cancel audit trigger fired",
        db().execute(
            "SELECT COUNT(*) FROM Audit_Log WHERE record_id = ? AND action = 'UPDATE'",
            (booking_id,),
        ).fetchone()[0] == 1,
    )

    # ------------------------------------------------- admin CRUD + FK guard
    print("\nAdmin CRUD + FK protection")
    response = admin.post(
        "/api/login", json={"email": "admin@example.com", "password": "admin123"}
    )
    admin_login = response.get_json() or {}
    check("Admin login redirects to /admin", admin_login.get("redirect") == "/admin", str(admin_login))
    response = admin.get("/admin")
    check("Admin console page renders", response.status_code == 200)

    venue_id = (admin.get("/api/venues").get_json() or {}).get("venues", [{}])[0].get("venue_id")
    response = admin.post(
        "/api/events",
        json={
            "title": "Smoke Test: Tiny Stage",
            "category": "Workshop",
            "venue_id": venue_id,
            "event_date": "2027-06-01T18:00",
            "ticket_price": 100,
            "rows": 1,
            "seats_per_row": 2,
        },
    )
    created = response.get_json() or {}
    tiny_id = created.get("event_id")
    check("ST-01 admin creates an event", response.status_code == 201, str(created))
    check(
        "ST-01 seats auto-generated in the same transaction",
        db().execute("SELECT COUNT(*) FROM Seats WHERE event_id = ?", (tiny_id,)).fetchone()[0] == 2,
    )

    tiny_seats = (admin.get(f"/api/events/{tiny_id}/seats").get_json() or {}).get("seats", [])
    response = user1.post(
        "/api/bookings",
        json={"event_id": tiny_id, "seat_ids": [seat["seat_id"] for seat in tiny_seats]},
    )
    tiny_booking = response.get_json() or {}
    tiny_booking_id = tiny_booking.get("booking_id")
    check("Booking every seat succeeds", response.status_code == 201, str(tiny_booking))
    check(
        "ST-04 sold-out trigger flips event status",
        db().execute("SELECT status FROM Events WHERE event_id = ?", (tiny_id,)).fetchone()[0]
        == "Sold Out",
    )

    response = user1.post(f"/api/bookings/{tiny_booking_id}/cancel", json={})
    check("Cancelling sold-out booking works", response.status_code == 200, response.get_json())
    check(
        "ST-04 availability trigger restores event status",
        db().execute("SELECT status FROM Events WHERE event_id = ?", (tiny_id,)).fetchone()[0]
        == "Available",
    )

    response = admin.put(
        f"/api/events/{tiny_id}",
        json={"title": "Smoke Test: Renamed Stage", "ticket_price": 150},
    )
    check("ST-02 admin update returns 200", response.status_code == 200, response.get_json())
    check(
        "ST-02 change persisted in SQLite",
        db().execute(
            "SELECT title, ticket_price FROM Events WHERE event_id = ?", (tiny_id,)
        ).fetchone()["title"]
        == "Smoke Test: Renamed Stage",
    )

    response = admin.delete(f"/api/events/{tiny_id}")
    data = response.get_json() or {}
    check("ST-03 delete with bookings returns 409", response.status_code == 409, str(data))
    check("ST-03 no orphaned event row", db().execute(
        "SELECT COUNT(*) FROM Events WHERE event_id = ?", (tiny_id,)
    ).fetchone()[0] == 1)
    check("ST-03 error explains the FK protection", "reference" in data.get("error", "").lower(), str(data))

    response = admin.post(
        "/api/events",
        json={
            "title": "Smoke Test: Delete Me",
            "category": "Theatre",
            "venue_id": venue_id,
            "event_date": "2027-06-02T18:00",
            "ticket_price": 50,
            "rows": 1,
            "seats_per_row": 1,
        },
    )
    delete_me_id = (response.get_json() or {}).get("event_id")
    response = admin.delete(f"/api/events/{delete_me_id}")
    check("Unreferenced event deletes cleanly", response.status_code == 200, response.get_json())
    check(
        "Cascade removed its seats",
        db().execute("SELECT COUNT(*) FROM Seats WHERE event_id = ?", (delete_me_id,)).fetchone()[0] == 0,
    )

    # Non-admin cannot mutate events.
    response = user1.post(
        "/api/events",
        json={
            "title": "Nope",
            "category": "Music",
            "venue_id": venue_id,
            "event_date": "2027-06-03T18:00",
            "ticket_price": 10,
        },
    )
    check("Non-admin cannot create events (403)", response.status_code == 403, response.get_json())

    # ----------------------------------------------------------------- logout
    print("\nSession")
    response = user1.post("/api/logout", json={})
    check("ST-06 logout returns 200", response.status_code == 200)
    response = user1.get("/api/me")
    check("ST-06 session ended", response.status_code == 401)
    response = user1.get("/")
    check("ST-06 dashboard redirects to login", response.status_code in (301, 302), response.status_code)

    print("\n" + "=" * 58)
    print(f"{passed} passed, {failed} failed")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    finally:
        shutil.rmtree(TMP_DIR, ignore_errors=True)
