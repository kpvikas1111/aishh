"""SQL query logging for SeatSync.

Every statement issued by the Flask application is recorded before it runs,
with its bound parameters, source route, kind, and duration. The stream is:

  * kept in a small in-memory ring buffer for the live ``/sql-log`` page,
  * appended to ``sql.log`` (with basic size-based rotation),
  * echoed to the terminal.

SQLite executes trigger bodies inside the engine, so they do not pass through
Python's connection wrapper. Each trigger records its firing in the
``Trigger_Log`` table (and ``app.py`` records ``RAISE(ABORT)`` refusals after
rollback). ``sync_trigger_events`` mirrors new ``Trigger_Log`` rows to
``sql.log`` and the terminal, and ``/api/sql-log`` merges them into the live
timeline alongside application statements.

Environment variables:
    SQL_LOG=0            disable logging (default: enabled)
    SQL_LOG_FILE=path    log file location (default: ./sql.log)
    SQL_LOG_STDOUT=0     do not echo statements to the terminal
    SQL_LOG_BUFFER=400   number of statements kept in memory for the UI
"""

import os
import sqlite3
import threading
import time
from collections import deque
from datetime import datetime

from flask import has_request_context, request

BASE_DIR = os.path.dirname(os.path.abspath(__file__))

TRUE_VALUES = {"1", "true", "yes", "on"}

# The viewer's own polling would otherwise fill the buffer with its session
# lookup on every refresh.
IGNORED_PATHS = {"/api/sql-log", "/sql-log"}


def _env_flag(name, default=True):
    value = os.environ.get(name)
    if value is None:
        return default
    return value.strip().lower() in TRUE_VALUES


_enabled = _env_flag("SQL_LOG", True)
_echo = _env_flag("SQL_LOG_STDOUT", True)
_log_path = os.environ.get("SQL_LOG_FILE", os.path.join(BASE_DIR, "sql.log"))
_max_entries = max(50, int(os.environ.get("SQL_LOG_BUFFER", "400")))
_max_file_bytes = 2 * 1024 * 1024
_max_statement_chars = 4000
_max_param_chars = 700

_lock = threading.Lock()
_entries = deque(maxlen=_max_entries)
_sequence = 0

# Trigger executions live in the database (Trigger_Log), not in this process.
# The cursor makes sure each new row is echoed to the terminal and sql.log
# exactly once, even when several requests discover it.
_trigger_lock = threading.Lock()
_trigger_cursor = 0
_trigger_cursor_ready = False


def enabled():
    return _enabled


def log_path():
    return _log_path


def total():
    with _lock:
        return _sequence


def buffer_size():
    with _lock:
        return len(_entries)


def entries_since(since_id=0):
    """Return captured statements newer than ``since_id`` (oldest first)."""
    with _lock:
        return [dict(entry) for entry in _entries if entry["id"] > since_id]


def trigger_cursor():
    """Highest Trigger_Log id already echoed to stdout/file."""
    with _trigger_lock:
        return _trigger_cursor


def init_trigger_cursor(database_path):
    """Start streaming after rows that already existed when the app booted."""
    global _trigger_cursor, _trigger_cursor_ready
    if not _enabled:
        return
    if not os.path.exists(database_path):
        # Do not let sqlite3.connect() create an empty file before init_db runs.
        with _trigger_lock:
            _trigger_cursor = 0
            _trigger_cursor_ready = True
        return
    try:
        conn = sqlite3.connect(database_path, timeout=5)
        try:
            row = conn.execute(
                "SELECT COALESCE(MAX(trigger_log_id), 0) FROM Trigger_Log"
            ).fetchone()
        finally:
            conn.close()
    except sqlite3.Error:
        return
    with _trigger_lock:
        _trigger_cursor = row[0] if row else 0
        _trigger_cursor_ready = True


def record_trigger_event(trigger_name, table_name, operation, record_id, details, timestamp):
    """Append one trigger execution to sql.log and the terminal (not the buffer)."""
    if not _enabled:
        return
    line = (
        f"[{timestamp}] TRIGGER {trigger_name} ON {table_name} ({operation})"
        + (f" | record {record_id}" if record_id is not None else "")
        + (f" | {details}" if details else "")
        + "\n"
    )
    try:
        _rotate_if_needed()
        with open(_log_path, "a", encoding="utf-8") as handle:
            handle.write(line)
    except OSError:
        pass
    if _echo:
        print("[trigger] " + line, end="", flush=True)


def sync_trigger_events(database_path):
    """Echo new Trigger_Log rows (including CLI-triggered ones) to stdout/file."""
    global _trigger_cursor, _trigger_cursor_ready

    if not _enabled:
        return
    try:
        conn = sqlite3.connect(database_path, timeout=5)
        conn.row_factory = sqlite3.Row
        try:
            max_row = conn.execute(
                "SELECT COALESCE(MAX(trigger_log_id), 0) FROM Trigger_Log"
            ).fetchone()
            max_id = max_row[0] if max_row else 0

            with _trigger_lock:
                if not _trigger_cursor_ready:
                    _trigger_cursor = max_id
                    _trigger_cursor_ready = True
                    return
                if max_id < _trigger_cursor:
                    # The database was reset/recreated while the server ran.
                    _trigger_cursor = 0
                since = _trigger_cursor

            rows = conn.execute(
                """SELECT trigger_log_id, trigger_name, table_name, operation,
                          record_id, details, timestamp
                     FROM Trigger_Log
                    WHERE trigger_log_id > ?
                    ORDER BY trigger_log_id
                    LIMIT 200""",
                (since,),
            ).fetchall()
        finally:
            conn.close()
    except sqlite3.Error:
        return

    for row in rows:
        with _trigger_lock:
            if row["trigger_log_id"] <= _trigger_cursor:
                continue
            _trigger_cursor = row["trigger_log_id"]
        record_trigger_event(
            row["trigger_name"],
            row["table_name"],
            row["operation"],
            row["record_id"],
            row["details"],
            row["timestamp"],
        )


def wrap(connection):
    """Return a connection proxy that logs every statement it executes."""
    if not _enabled:
        return connection
    return LoggedConnection(connection)


def _source():
    if has_request_context():
        return f"{request.method} {request.path}"
    return "application"


def _statement_kind(statement):
    head = statement.lstrip().split(None, 1)[0].upper() if statement.strip() else ""
    if head in {"SELECT", "WITH", "PRAGMA", "EXPLAIN"}:
        return "read"
    if head in {"INSERT", "UPDATE", "DELETE", "REPLACE", "CREATE", "DROP", "ALTER"}:
        return "write"
    if head in {"BEGIN", "COMMIT", "ROLLBACK", "SAVEPOINT", "RELEASE"}:
        return "tx"
    return "other"


def _rotate_if_needed():
    try:
        if os.path.getsize(_log_path) <= _max_file_bytes:
            return
        backup = _log_path + ".1"
        if os.path.exists(backup):
            os.remove(backup)
        os.replace(_log_path, backup)
    except OSError:
        pass


def _short_value(value):
    if value is None:
        return "NULL"
    if isinstance(value, bytes):
        return f"<{len(value)} bytes>"
    text = repr(value)
    if len(text) > 180:
        text = text[:177] + "…"
    return text


def _format_parameters(parameters):
    if parameters is None:
        return None
    if not parameters and not isinstance(parameters, dict):
        return None
    if isinstance(parameters, dict):
        text = "{" + ", ".join(
            f"{key}={_short_value(value)}" for key, value in parameters.items()
        ) + "}"
    elif isinstance(parameters, (list, tuple)):
        text = "(" + ", ".join(_short_value(value) for value in parameters) + ")"
    else:
        text = _short_value(parameters)
    if len(text) > _max_param_chars:
        text = text[:_max_param_chars] + " …"
    return text


def record(statement, parameters=None):
    """Capture one statement. Returns the entry, or None when skipped."""
    global _sequence

    if not _enabled:
        return None
    if has_request_context() and request.path in IGNORED_PATHS:
        return None

    statement = " ".join(str(statement).split())
    if not statement:
        return None
    if len(statement) > _max_statement_chars:
        statement = statement[:_max_statement_chars] + " …"

    now = datetime.now()
    entry = {
        "id": 0,
        "time": now.strftime("%H:%M:%S.%f")[:-3],
        "timestamp": now.strftime("%Y-%m-%d %H:%M:%S"),
        "source": _source(),
        "kind": _statement_kind(statement),
        "statement": statement,
        "parameters": _format_parameters(parameters),
        "duration_ms": None,
        "error": None,
    }

    with _lock:
        _sequence += 1
        entry["id"] = _sequence
        _entries.append(entry)

    line = f"[{entry['timestamp']}] {entry['source']} | {statement}"
    if entry["parameters"]:
        line += f" | {entry['parameters']}"
    line += "\n"
    try:
        _rotate_if_needed()
        with open(_log_path, "a", encoding="utf-8") as handle:
            handle.write(line)
    except OSError:
        pass

    if _echo:
        print("[sql] " + line, end="", flush=True)

    return entry


def _finish(entry, started, error=None):
    if entry is None:
        return
    elapsed = (time.perf_counter() - started) * 1000
    with _lock:
        entry["duration_ms"] = round(elapsed, 2)
        if error is not None:
            entry["error"] = error


def _run(method, statement, parameters):
    entry = record(statement, parameters)
    started = time.perf_counter()
    try:
        result = method(statement, parameters)
    except Exception as exc:  # noqa: BLE001 - log then re-raise unchanged
        _finish(entry, started, f"{type(exc).__name__}: {exc}")
        raise
    _finish(entry, started)
    return result


class LoggedConnection:
    """Thin proxy that logs ``execute``/``executemany``/``executescript``.

    Everything else (``row_factory``, ``commit``, ``rollback``, ``close``,
    ``in_transaction``, …) is forwarded to the real connection.
    """

    __slots__ = ("_connection",)

    def __init__(self, connection):
        object.__setattr__(self, "_connection", connection)

    def __getattr__(self, name):
        return getattr(object.__getattribute__(self, "_connection"), name)

    def __setattr__(self, name, value):
        setattr(object.__getattribute__(self, "_connection"), name, value)

    def execute(self, statement, parameters=()):
        return _run(self._connection.execute, statement, parameters)

    def executemany(self, statement, parameters):
        return _run(self._connection.executemany, statement, parameters)

    def executescript(self, script):
        entry = record(script)
        started = time.perf_counter()
        try:
            result = self._connection.executescript(script)
        except Exception as exc:  # noqa: BLE001 - log then re-raise unchanged
            _finish(entry, started, f"{type(exc).__name__}: {exc}")
            raise
        _finish(entry, started)
        return result


# Backwards-compatible name used by earlier revisions of app.py.
install = wrap
