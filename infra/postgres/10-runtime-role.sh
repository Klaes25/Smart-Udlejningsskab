#!/usr/bin/env bash
set -euo pipefail

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
\getenv runtime_password SKAB_DB_PASSWORD
CREATE ROLE skab_app LOGIN PASSWORD :'runtime_password';
REVOKE ALL ON DATABASE skab FROM PUBLIC;
GRANT CONNECT ON DATABASE skab TO skab_app;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO skab_app;
SQL
