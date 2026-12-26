#!/usr/bin/env bash
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [ "$(id -u)" -eq 0 ]; then
  echo "PostgreSQL refuses to run as root (UID 0). Use --mode local (SQLite) instead." >&2
  exit 1
fi
PGDATA="${PROJECT_ROOT}/.local_data/pgdata"
PGRUN="${PGRUN:-/tmp/ccar-pgrun-$(id -u)}"
PGLOG="${PROJECT_ROOT}/.local_data/postgres.log"
PGPORT="${PGPORT:-54320}"
PGHOST="127.0.0.1"
DB_USER="${CCAR_PG_USER:-ccar}"
DB_PASS="${CCAR_PG_PASSWORD:-ccar_pass}"
DB_NAME="${CCAR_PG_DB:-ccar_platform}"

mkdir -p "${PGRUN}" "${PROJECT_ROOT}/.local_data/warehouse"

init_cluster() {
  if [ -f "${PGDATA}/PG_VERSION" ]; then
    echo "PostgreSQL cluster already initialized at ${PGDATA}"
  else
    echo "Initializing PostgreSQL cluster at ${PGDATA}..."
    initdb -D "${PGDATA}" --username=postgres --auth=trust --encoding=UTF8 --no-locale
    # Ensure localhost TCP connections use scram-sha-256 / trust cleanly for local dev
    echo "listen_addresses = '127.0.0.1'" >> "${PGDATA}/postgresql.conf"
    echo "port = ${PGPORT}" >> "${PGDATA}/postgresql.conf"
    echo "unix_socket_directories = '${PGRUN}'" >> "${PGDATA}/postgresql.conf"
  fi

  if ! pg_ctl -D "${PGDATA}" status >/dev/null 2>&1; then
    start_cluster
    STARTED_TEMP=1
  else
    STARTED_TEMP=0
  fi

  echo "Ensuring role '${DB_USER}' and database '${DB_NAME}' exist..."
  psql -h "${PGRUN}" -p "${PGPORT}" -U postgres -d postgres -v ON_ERROR_STOP=1 <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = '${DB_USER}') THEN
    CREATE ROLE ${DB_USER} WITH LOGIN PASSWORD '${DB_PASS}' CREATEDB;
  ELSE
    ALTER ROLE ${DB_USER} WITH PASSWORD '${DB_PASS}';
  END IF;
END
\$\$;
SQL

  if ! psql -h "${PGRUN}" -p "${PGPORT}" -U postgres -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='${DB_NAME}'" | grep -q 1; then
    createdb -h "${PGRUN}" -p "${PGPORT}" -U postgres -O "${DB_USER}" "${DB_NAME}"
  fi

  echo "PostgreSQL local setup complete (postgresql+psycopg2://${DB_USER}:${DB_PASS}@${PGHOST}:${PGPORT}/${DB_NAME})"
  if [ "${STARTED_TEMP}" -eq 1 ]; then
    stop_cluster
  fi
}

start_cluster() {
  if pg_ctl -D "${PGDATA}" status >/dev/null 2>&1; then
    echo "PostgreSQL is already running on port ${PGPORT}"
    return 0
  fi
  pg_ctl -D "${PGDATA}" -l "${PGLOG}" -o "-k ${PGRUN} -h ${PGHOST} -p ${PGPORT}" start
  for _ in $(seq 1 30); do
    if pg_isready -h "${PGHOST}" -p "${PGPORT}" >/dev/null 2>&1; then
      echo "PostgreSQL is ready at ${PGHOST}:${PGPORT}"
      return 0
    fi
    sleep 0.5
  done
  echo "PostgreSQL failed to become ready; check ${PGLOG}" >&2
  exit 1
}

stop_cluster() {
  if pg_ctl -D "${PGDATA}" status >/dev/null 2>&1; then
    pg_ctl -D "${PGDATA}" -m fast stop
  else
    echo "PostgreSQL is not running"
  fi
}

status_cluster() {
  pg_ctl -D "${PGDATA}" status
}

case "${1:-status}" in
  init) init_cluster ;;
  start) start_cluster ;;
  stop) stop_cluster ;;
  status) status_cluster ;;
  *)
    echo "Usage: $0 {init|start|stop|status}" >&2
    exit 1
    ;;
esac
