"""Permanently remove three leftover businesses from LIVE only (not staging).

Targets (exact names):
  - Aadi CRM Development
  - Aadi Technology Business
  - Spice Route Foods

Safety:
  - Refuses staging DB (database name crm_staging)
  - Refuses non-production APP_ENV
  - Requires --confirm-live

Run on the live Coolify api container (from /app):

    python -m app.cli.clean_live_businesses --confirm-live
"""

from __future__ import annotations

import argparse
import sys
from urllib.parse import urlparse

from sqlalchemy import bindparam, text

from app.core.config import get_settings
from app.core.database import SessionLocal

TARGET_NAMES = (
    "Aadi CRM Development",
    "Aadi Technology Business",
    "Spice Route Foods",
)


def _database_name(database_url: str) -> str:
    parsed = urlparse(database_url)
    return (parsed.path or "").lstrip("/").split("?")[0].lower()


def _assert_live_only() -> None:
    settings = get_settings()
    if settings.app_env != "production":
        raise SystemExit(
            f"Refusing: APP_ENV={settings.app_env!r}. This cleanup is for live production only."
        )
    db_name = _database_name(settings.database_url)
    if db_name == "crm_staging" or "staging" in db_name:
        raise SystemExit(
            f"Refusing: database {db_name!r} looks like staging. Run this on live only."
        )
    if db_name != "crm":
        raise SystemExit(
            f"Refusing: expected live database name 'crm', got {db_name!r}."
        )


def _cleanup_company(db, company_id, name: str) -> None:
    counts = db.execute(
        text(
            """
            SELECT
              (SELECT COUNT(*) FROM leads WHERE company_id = :cid) AS leads,
              (SELECT COUNT(*) FROM projects WHERE company_id = :cid) AS projects,
              (SELECT COUNT(*) FROM teams WHERE company_id = :cid) AS teams,
              (SELECT COUNT(*) FROM users WHERE company_id = :cid) AS users
            """
        ),
        {"cid": company_id},
    ).one()
    print(
        f"  {name}: {counts.leads} leads, {counts.projects} projects, "
        f"{counts.teams} teams, {counts.users} users"
    )

    # Calls → leads (calls also CASCADE, but explicit is clearer)
    db.execute(
        text(
            """
            DELETE FROM lead_calls
            WHERE lead_id IN (SELECT id FROM leads WHERE company_id = :cid)
            """
        ),
        {"cid": company_id},
    )
    db.execute(text("DELETE FROM leads WHERE company_id = :cid"), {"cid": company_id})

    # Projects cascade: project_members, pipeline_stages, lead_fields
    db.execute(text("DELETE FROM projects WHERE company_id = :cid"), {"cid": company_id})

    # Detach users from teams before dropping teams
    db.execute(
        text("UPDATE users SET team_id = NULL WHERE company_id = :cid"),
        {"cid": company_id},
    )
    db.execute(text("DELETE FROM teams WHERE company_id = :cid"), {"cid": company_id})

    # Templates cascade on company delete; remove early anyway
    db.execute(
        text("DELETE FROM message_templates WHERE company_id = :cid"),
        {"cid": company_id},
    )

    # Never hard-delete Super Admins; unlink them from the company
    db.execute(
        text(
            """
            UPDATE users
            SET company_id = NULL, team_id = NULL, manager_id = NULL, updated_at = NOW()
            WHERE company_id = :cid
              AND id IN (
                SELECT ur.user_id
                FROM user_roles ur
                JOIN roles r ON r.id = ur.role_id
                WHERE r.name = 'SUPER_ADMIN'
              )
            """
        ),
        {"cid": company_id},
    )

    # Remaining company users: clear self-refs, then delete (tokens/roles CASCADE)
    db.execute(
        text(
            """
            UPDATE users
            SET manager_id = NULL
            WHERE company_id = :cid
               OR manager_id IN (SELECT id FROM users WHERE company_id = :cid)
            """
        ),
        {"cid": company_id},
    )
    db.execute(
        text(
            """
            DELETE FROM users
            WHERE company_id = :cid
              AND id NOT IN (
                SELECT ur.user_id
                FROM user_roles ur
                JOIN roles r ON r.id = ur.role_id
                WHERE r.name = 'SUPER_ADMIN'
              )
            """
        ),
        {"cid": company_id},
    )

    db.execute(text("DELETE FROM companies WHERE id = :cid"), {"cid": company_id})
    print(f"  Deleted company: {name}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Delete three leftover businesses on LIVE only (never staging)."
    )
    parser.add_argument(
        "--confirm-live",
        action="store_true",
        help="Required. Confirms you are intentionally cleaning the live database.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Print what would be deleted; do not commit.",
    )
    args = parser.parse_args(argv)

    if not args.confirm_live:
        print(
            "Refusing: pass --confirm-live after you are sure this is the live api container.",
            file=sys.stderr,
        )
        return 1

    _assert_live_only()
    settings = get_settings()
    print(f"APP_ENV={settings.app_env} database={_database_name(settings.database_url)}")
    print("Targets:", ", ".join(TARGET_NAMES))

    db = SessionLocal()
    try:
        rows = db.execute(
            text(
                """
                SELECT id, name
                FROM companies
                WHERE name IN :names
                ORDER BY name
                """
            ).bindparams(bindparam("names", expanding=True)),
            {"names": list(TARGET_NAMES)},
        ).all()

        found = {row.name for row in rows}
        missing = [n for n in TARGET_NAMES if n not in found]
        if missing:
            print("Not found (skip):", ", ".join(missing))
        if not rows:
            print("Nothing to delete.")
            return 0

        for row in rows:
            print(f"Cleaning: {row.name} ({row.id})")
            _cleanup_company(db, row.id, row.name)

        if args.dry_run:
            db.rollback()
            print("Dry run — rolled back. No changes written.")
        else:
            db.commit()
            print("Done. Refresh Businesses page on live.")
        return 0
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


if __name__ == "__main__":
    raise SystemExit(main())
