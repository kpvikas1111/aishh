"""SQL query logging for SeatSync.

Every statement issued by the Flask application is recorded before it runs,
with its bound parameters, source route, kind, and duration. The stream is:

  * kept in a small in-memory ring buffer for the live ``/sql-log`` page,
  * appended to ``sql.log`` (with basic size-based rotation),
  * echoed to the terminal.

SQLite executes trigger bodies inside the engine, so they do not pass through
Python's connection wrapper. The ``/sql-log`` page lists the installed trigger
definitions (read from ``sqlite_master``) and ``Audit_Log`` records what the
triggers actually did.

Environment variables:
    SQL_LOG=0            disable logging (default: enabled)
    SQL_LOG_FILE=path    log file location (default: ./sql.log)
    SQL_LOG_STDOUT=0     do not echo statements to the terminal
    SQL_LOG_BUFFER=400   number of statements kept in memory for the UI
"""

import os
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
