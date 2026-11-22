-- Template: creates the k3s datastore role and database on the node's local PostgreSQL 17.
-- Replace CHANGE_ME in a copy that is NOT committed, then run as the postgres user:
--   sudo -u postgres psql -v ON_ERROR_STOP=1 -f k3sadmin.sql
-- Generate the password with: openssl rand -hex 24
-- The same password goes into /etc/systemd/system/k3s.service.env (see k3s-datastore.example.env).
-- Safe to re-run: the role and database are created only if they do not exist.

-- Role used by k3s (kine) to read and write the cluster datastore.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'k3sadmin') THEN
    CREATE ROLE k3sadmin LOGIN PASSWORD 'CHANGE_ME';
  ELSE
    ALTER ROLE k3sadmin WITH LOGIN PASSWORD 'CHANGE_ME';
  END IF;
END
$$;

-- Database owned by that role. CREATE DATABASE cannot run inside a DO block, so use \gexec.
SELECT 'CREATE DATABASE k3s OWNER k3sadmin'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'k3s')
\gexec

-- Make sure the owner is k3sadmin even if the database already existed.
ALTER DATABASE k3s OWNER TO k3sadmin;

-- Keep other roles out of the datastore database.
REVOKE CONNECT ON DATABASE k3s FROM PUBLIC;
GRANT CONNECT ON DATABASE k3s TO k3sadmin;
