-- ============================================================================
-- SeatSync — Event Booking & Smart Seat Allocation System
-- SQLite schema: tables, constraints, indexes, and triggers
-- ============================================================================

PRAGMA foreign_keys = ON;

-- ----------------------------------------------------------------------------
-- Core tables
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS Users (
    user_id       INTEGER PRIMARY KEY AUTOINCREMENT,
    name          TEXT    NOT NULL,
    email         TEXT    NOT NULL UNIQUE,
    password_hash TEXT    NOT NULL,
    role          TEXT    NOT NULL DEFAULT 'user'
                          CHECK (role IN ('user', 'admin')),
    created_at    TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS Venues (
    venue_id       INTEGER PRIMARY KEY AUTOINCREMENT,
    name           TEXT    NOT NULL,
    location       TEXT    NOT NULL,
    total_capacity INTEGER NOT NULL CHECK (total_capacity > 0)
);

CREATE TABLE IF NOT EXISTS Events (
    event_id     INTEGER PRIMARY KEY AUTOINCREMENT,
    venue_id     INTEGER NOT NULL,
    title        TEXT    NOT NULL,
    category     TEXT    NOT NULL,
    event_date   TEXT    NOT NULL,
    ticket_price REAL    NOT NULL CHECK (ticket_price >= 0),
    status       TEXT    NOT NULL DEFAULT 'Available'
                         CHECK (status IN ('Available', 'Sold Out', 'Cancelled')),
    FOREIGN KEY (venue_id) REFERENCES Venues(venue_id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS Seats (
    seat_id     INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id    INTEGER NOT NULL,
    seat_number TEXT    NOT NULL,
    row_label   TEXT    NOT NULL,
    status      TEXT    NOT NULL DEFAULT 'available'
                        CHECK (status IN ('available', 'booked', 'reserved')),
    UNIQUE (event_id, seat_number),
    FOREIGN KEY (event_id) REFERENCES Events(event_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS Bookings (
    booking_id   INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id      INTEGER NOT NULL,
    event_id     INTEGER NOT NULL,
    total_amount REAL    NOT NULL CHECK (total_amount >= 0),
    status       TEXT    NOT NULL DEFAULT 'confirmed'
                         CHECK (status IN ('confirmed', 'cancelled')),
    booking_time TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id)  REFERENCES Users(user_id)   ON DELETE RESTRICT,
    FOREIGN KEY (event_id) REFERENCES Events(event_id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS Booking_Details (
    detail_id  INTEGER PRIMARY KEY AUTOINCREMENT,
    booking_id INTEGER NOT NULL,
    seat_id    INTEGER NOT NULL,
    UNIQUE (booking_id, seat_id),
    FOREIGN KEY (booking_id) REFERENCES Bookings(booking_id) ON DELETE CASCADE,
    FOREIGN KEY (seat_id)    REFERENCES Seats(seat_id)       ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS Audit_Log (
    log_id     INTEGER PRIMARY KEY AUTOINCREMENT,
    table_name TEXT    NOT NULL,
    action     TEXT    NOT NULL,
    record_id  INTEGER,
    details    TEXT,
    timestamp  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Every trigger execution writes one row here. The application's SQL-log page
-- merges these with the statements it sends, so trigger activity is visible
-- even when the change came from the sqlite3 CLI.
CREATE TABLE IF NOT EXISTS Trigger_Log (
    trigger_log_id INTEGER PRIMARY KEY AUTOINCREMENT,
    trigger_name   TEXT    NOT NULL,
    table_name     TEXT    NOT NULL,
    operation      TEXT    NOT NULL,
    record_id      INTEGER,
    details        TEXT,
    timestamp      TEXT    NOT NULL
                           DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now', 'localtime'))
);

-- ----------------------------------------------------------------------------
-- Indexes (FK child columns are not auto-indexed by SQLite)
-- ----------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_seats_event_status  ON Seats(event_id, status);
CREATE INDEX IF NOT EXISTS idx_bookings_user       ON Bookings(user_id);
CREATE INDEX IF NOT EXISTS idx_bookings_event      ON Bookings(event_id);
CREATE INDEX IF NOT EXISTS idx_details_seat        ON Booking_Details(seat_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_timestamp ON Audit_Log(timestamp);
CREATE INDEX IF NOT EXISTS idx_trigger_log_time     ON Trigger_Log(timestamp);

-- ============================================================================
-- MANDATORY TRIGGERS
-- ============================================================================

-- 1. Block double booking at the storage layer. Any seat that is not
--    'available' (booked/reserved) aborts the whole INSERT.
CREATE TRIGGER IF NOT EXISTS trg_prevent_double_booking
BEFORE INSERT ON Booking_Details
FOR EACH ROW
WHEN COALESCE(
        (SELECT status FROM Seats WHERE seat_id = NEW.seat_id),
        'available'
     ) <> 'available'
BEGIN
    SELECT RAISE(ABORT, 'Seat is already occupied');
END;

-- 2. Mark the seat as booked automatically after the detail row lands.
CREATE TRIGGER IF NOT EXISTS trg_mark_seat_booked
AFTER INSERT ON Booking_Details
FOR EACH ROW
BEGIN
    INSERT INTO Trigger_Log (trigger_name, table_name, operation, record_id, details)
    VALUES (
        'trg_mark_seat_booked',
        'Seats',
        'UPDATE',
        NEW.seat_id,
        'Booking #' || NEW.booking_id || ' → seat ' ||
        COALESCE((SELECT seat_number FROM Seats WHERE seat_id = NEW.seat_id),
                 '#' || NEW.seat_id) ||
        ' marked booked'
    );

    UPDATE Seats
       SET status = 'booked'
     WHERE seat_id = NEW.seat_id;
END;

-- 3. Release every seat of a booking when it is cancelled.
CREATE TRIGGER IF NOT EXISTS trg_release_seats_on_cancel
AFTER UPDATE OF status ON Bookings
FOR EACH ROW
WHEN NEW.status = 'cancelled' AND OLD.status <> 'cancelled'
BEGIN
    INSERT INTO Trigger_Log (trigger_name, table_name, operation, record_id, details)
    VALUES (
        'trg_release_seats_on_cancel',
        'Bookings',
        'UPDATE',
        NEW.booking_id,
        'Booking #' || NEW.booking_id || ' cancelled → ' ||
        (SELECT COUNT(*) FROM Booking_Details WHERE booking_id = NEW.booking_id) ||
        ' seat(s) released'
    );

    UPDATE Seats
       SET status = 'available'
     WHERE status = 'booked'
       AND seat_id IN (
           SELECT seat_id FROM Booking_Details WHERE booking_id = NEW.booking_id
       );
END;

-- 4. Keep Events.status in sync with live seat availability.
--    Never resurrect a cancelled event.
CREATE TRIGGER IF NOT EXISTS trg_update_event_availability
AFTER UPDATE OF status ON Seats
FOR EACH ROW
WHEN (SELECT status FROM Events WHERE event_id = NEW.event_id) <> 'Cancelled'
BEGIN
    UPDATE Events
       SET status = CASE
               WHEN (SELECT COUNT(*) FROM Seats
                      WHERE event_id = NEW.event_id AND status = 'available') = 0
                   THEN 'Sold Out'
               WHEN status = 'Sold Out'
                   THEN 'Available'
               ELSE status
           END
     WHERE event_id = NEW.event_id;

    INSERT INTO Trigger_Log (trigger_name, table_name, operation, record_id, details)
    SELECT
        'trg_update_event_availability',
        'Events',
        'UPDATE',
        event_id,
        'Seat ' || NEW.seat_number || ' → ' || NEW.status ||
        '; event "' || title || '" is now ' || status
    FROM Events
    WHERE event_id = NEW.event_id;
END;

-- 5a. Audit every new booking.
CREATE TRIGGER IF NOT EXISTS trg_booking_audit_insert
AFTER INSERT ON Bookings
FOR EACH ROW
BEGIN
    INSERT INTO Audit_Log (table_name, action, record_id, details)
    VALUES (
        'Bookings',
        'INSERT',
        NEW.booking_id,
        'Booking #' || NEW.booking_id || ' created by ' ||
        COALESCE((SELECT name FROM Users WHERE user_id = NEW.user_id),
                 'user #' || NEW.user_id) ||
        ' for "' ||
        COALESCE((SELECT title FROM Events WHERE event_id = NEW.event_id),
                 'event #' || NEW.event_id) ||
        '" — amount ' || printf('%.2f', NEW.total_amount)
    );

    INSERT INTO Trigger_Log (trigger_name, table_name, operation, record_id, details)
    VALUES (
        'trg_booking_audit_insert',
        'Bookings',
        'INSERT',
        NEW.booking_id,
        'Audit row written for new booking #' || NEW.booking_id
    );
END;

-- 5b. Audit every booking status change (cancellation flow).
CREATE TRIGGER IF NOT EXISTS trg_booking_audit_update
AFTER UPDATE OF status ON Bookings
FOR EACH ROW
WHEN NEW.status <> OLD.status
BEGIN
    INSERT INTO Audit_Log (table_name, action, record_id, details)
    VALUES (
        'Bookings',
        'UPDATE',
        NEW.booking_id,
        'Booking #' || NEW.booking_id || ': ' || OLD.status || ' -> ' || NEW.status ||
        ' — ' ||
        (SELECT COUNT(*) FROM Booking_Details WHERE booking_id = NEW.booking_id) ||
        ' seat(s) released'
    );

    INSERT INTO Trigger_Log (trigger_name, table_name, operation, record_id, details)
    VALUES (
        'trg_booking_audit_update',
        'Bookings',
        'UPDATE',
        NEW.booking_id,
        'Audit row written: booking #' || NEW.booking_id || ' ' ||
        OLD.status || ' → ' || NEW.status
    );
END;
