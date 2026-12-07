# CRM staging environment (Coolify)

A copy of the CRM for testing before production. It runs from `docker-compose.coolify-staging.yml` as the Coolify app `aadi-crm-staging`.

| | Production | Staging |
|---|---|---|
| Compose file | `docker-compose.coolify.yml` | `docker-compose.coolify-staging.yml` |
| Database | Postgres inside the app (`crm_pgdata`) | database `crm_staging` on the shared `aadi-platform-postgres` |
| Email | `EMAIL_BACKEND` from Coolify (smtp) | always `file`, never sent |
| Secrets | own `JWT_SECRET` | its own `JWT_SECRET`, so production sessions do not work |
| Deploy | manual (Redeploy) | manual (Redeploy) |

Staging holds a **copy of real data**. Limit who gets staging logins.

## First-time setup
1. DNS: an A record for the staging host pointing at the Coolify server.
2. Coolify terminal (Servers > localhost), create the login and database. Use your own password; keep it out of Git:
   ```bash
   docker exec -i cmxmth6k91dspo6qan1xzeg5 psql -U aadi_admin -d postgres -v ON_ERROR_STOP=1 \
     -c "CREATE ROLE crm_staging LOGIN PASSWORD '<STAGING_DB_PASSWORD>';" \
     -c "CREATE DATABASE crm_staging OWNER crm_staging;"
   ```
3. Copy production data (read-only on production):
   ```bash
   PG=$(docker ps --format '{{.Names}}' | grep '^postgres-<production app uuid>' | head -1)
   docker exec "$PG" pg_dump -U crm -d crm --no-owner --no-privileges \
     | docker exec -i cmxmth6k91dspo6qan1xzeg5 psql -U crm_staging -d crm_staging -v ON_ERROR_STOP=1 -q
   ```
4. Coolify: new app from this repo, build pack Docker Compose, file `/docker-compose.coolify-staging.yml`, give service `crmstg-web` the staging domain on port 8080, set the variables in `.env.coolify-staging.example`, Deploy.
5. Check `https://<staging host>/api/v1/health` returns `{"status":"ok"}`.

## Refreshing staging data
Stop staging, drop and recreate `crm_staging` (same `CREATE DATABASE`, after `DROP DATABASE crm_staging`), repeat step 3, then Redeploy.

## Release flow
Push to `main`, Redeploy `aadi-crm-staging`, test, then Redeploy `aadi-crm`. Database migrations run when each app starts, so staging shows them first. Back up the production database before a release that adds a migration.

## Notes
- The staging API joins the external `coolify` Docker network only to reach the shared database. Its service is named `crmstg-api` so it cannot clash with another stack's `api`.
- Never put tables in the `postgres` database of the shared server: one database and one login per product.
