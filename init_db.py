#!/usr/bin/env python3
"""Initialise and seed the SeatSync SQLite database.

Usage:
    python init_db.py            # create database.db (fails if it exists)
    python init_db.py --reset    # delete + recreate database.db
    python init_db.py --ensure   # create only if missing (safe on every boot)
    CCA_DB=/tmp/test.db python init_db.py --reset
"""

import argparse
import os
import sqlite3
import sys

from werkzeug.security import generate_password_hash

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DEFAULT_DB = os.environ.get("CCA_DB", os.path.join(BASE_DIR, "database.db"))
SCHEMA_PATH = os.path.join(BASE_DIR, "schema.sql")

SEED_USERS = [
    ("Alex Morgan", "admin@example.com", "admin123", "admin"),
    ("Priya Sharma", "user@example.com", "user123", "user"),
]

SEED_VENUES = [
    ("Aurora Arena", "Indiranagar, Bengaluru", 180),
    ("The Grand Hall", "Bandra West, Mumbai", 120),
]

SEED_EVENTS = [
    ("Aurora Live: Synthwave Nights", "Music", "2027-01-16 19:30", 1499.0, 1, 5, 6),
    ("DevCon 2027: Build Beyond", "Technology", "2027-02-06 10:00", 899.0, 2, 5, 6),
    ("Unfiltered: Stand-up Special", "Comedy", "2027-02-20 20:00", 699.0, 1, 4, 6),
    ("The Last Train — A Play", "Theatre", "2027-03-12 18:30", 599.0, 2, 4, 5),
]


def generate_seats(db, event_id, rows=5, seats_per_row=6):
    """Create row-labelled seats (A1, A2, ... B1, ...) for one event."""
    created = 0
    for row_index in range(rows):
        row_label = chr(ord("A") + row_index)
        for seat_index in range(1, seats_per_row + 1):
            db.execute(
                "INSERT INTO Seats (event_id, seat_number, row_label) VALUES (?, ?, ?)",
                (event_id, f"{row_label}{seat_index}", row_label),
            )
            created += 1
    return created


REQUIRED_TABLES = (
    "Users",
    "Venues",
    "Events",
    "Seats",
    "Bookings",
    "Booking_Details",
    "Audit_Log",
    "Trigger_Log",
)


def database_is_ready(path):
    """True when ``path`` exists and contains every table SeatSync needs."""
    if not os.path.exists(path):
        return False
    try:
        db = sqlite3.connect(path)
        try:
            names = {
                row[0]
                for row in db.execute(
                    "SELECT name FROM sqlite_master WHERE type = 'table'"
                )
            }
        finally:
            db.close()
    except sqlite3.Error:
        return False
    return all(table in names for table in REQUIRED_TABLES)


def init_database(path=DEFAULT_DB, reset=False):
    """Create the schema and seed data. Returns a summary dict."""
    if reset and os.path.exists(path):
        os.remove(path)

    if os.path.exists(path):
        raise FileExistsError(path)

    parent = os.path.dirname(os.path.abspath(path))
    os.makedirs(parent, exist_ok=True)

    db = sqlite3.connect(path, isolation_level=None)
    db.row_factory = sqlite3.Row
    try:
        db.execute("PRAGMA foreign_keys = ON")
        with open(SCHEMA_PATH, encoding="utf-8") as fh:
            db.executescript(fh.read())

        db.execute("BEGIN IMMEDIATE")
        try:
            for name, email, password, role in SEED_USERS:
                db.execute(
                    "INSERT INTO Users (name, email, password_hash, role) VALUES (?, ?, ?, ?)",
                    (name, email, generate_password_hash(password), role),
                )

            for name, location, capacity in SEED_VENUES:
                db.execute(
                    "INSERT INTO Venues (name, location, total_capacity) VALUES (?, ?, ?)",
                    (name, location, capacity),
                )

            seats_created = 0
            for title, category, event_date, price, venue_id, rows, per_row in SEED_EVENTS:
                cur = db.execute(
                    """INSERT INTO Events
                           (venue_id, title, category, event_date, ticket_price, status)
                       VALUES (?, ?, ?, ?, ?, 'Available')""",
                    (venue_id, title, category, event_date, price),
                )
                seats_created += generate_seats(db, cur.lastrowid, rows, per_row)

            db.execute("COMMIT")
        except Exception:
            db.execute("ROLLBACK")
            raise

        summary = {
            "users": db.execute("SELECT COUNT(*) FROM Users").fetchone()[0],
            "venues": db.execute("SELECT COUNT(*) FROM Venues").fetchone()[0],
            "events": db.execute("SELECT COUNT(*) FROM Events").fetchone()[0],
            "seats": db.execute("SELECT COUNT(*) FROM Seats").fetchone()[0],
        }
        return summary
    finally:
        db.close()


def main():
    parser = argparse.ArgumentParser(description="Create and seed the SeatSync database.")
    parser.add_argument("--reset", action="store_true", help="Delete an existing database.db first")
    parser.add_argument(
        "--ensure",
        action="store_true",
        help="Create the database only when it is missing (safe to run on every boot)",
    )
    parser.add_argument("--db", default=DEFAULT_DB, help="Path to the SQLite database file")
    args = parser.parse_args()

    if args.ensure and database_is_ready(args.db):
        print("✓ Database already initialised:", os.path.abspath(args.db))
        return 0

    try:
        summary = init_database(args.db, reset=args.reset)
    except FileExistsError:
        print(f"✗ {args.db} already exists.")
        print("  Re-run with --reset to wipe it and recreate the seed data.")
        return 1

    print("✓ Database ready:", os.path.abspath(args.db))
    print(
        f"  {summary['users']} users · {summary['venues']} venues · "
        f"{summary['events']} events · {summary['seats']} seats"
    )
    print("  Demo logins:")
    print("    admin@example.com / admin123  (admin)")
    print("    user@example.com  / user123   (user)")
    print("\n  Next: python app.py → http://127.0.0.1:5000")
    return 0


if __name__ == "__main__":
    sys.exit(main())
