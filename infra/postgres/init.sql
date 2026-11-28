-- Runs once, when the PostgreSQL container first creates its data directory.
-- Creates a least-privilege application role. The owner role (POSTGRES_USER) runs migrations.
-- Passwords are read from environment variables passed to the container, not stored in this file.

\set app_password `echo "$APP_DB_PASSWORD"`

CREATE ROLE rayneops_app LOGIN PASSWORD :'app_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
GRANT CONNECT ON DATABASE rayneops_gateway TO rayneops_app;
GRANT USAGE ON SCHEMA public TO rayneops_app;

-- Tables created later by the owner role automatically grant data access (no DDL) to the app role.
ALTER DEFAULT PRIVILEGES FOR ROLE rayneops_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO rayneops_app;
ALTER DEFAULT PRIVILEGES FOR ROLE rayneops_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO rayneops_app;
