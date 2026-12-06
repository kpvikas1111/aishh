#!/usr/bin/env bash
# Production entrypoint: create the database once, then serve with Gunicorn.
# One worker keeps the in-memory SQL-log buffer coherent and serialises SQLite
# writes; threads still handle concurrent requests.
set -euo pipefail

python3 init_db.py --ensure

exec gunicorn app:app \
  --bind "0.0.0.0:${PORT:-8000}" \
  --workers 1 \
  --threads 4 \
  --timeout 120 \
  --access-logfile - \
  --error-logfile -
