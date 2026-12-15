"""Grant Business Owners permission to delete company leads.

Revision ID: 0021_business_owner_leads_delete
Revises: 0020_business_owner_leads_update
Create Date: 2026-12-15

Business Owners can soft-delete leads in their company, same as salespeople.
"""

from alembic import op

revision = "0021_business_owner_leads_delete"
down_revision = "0020_business_owner_leads_update"
branch_labels = None
depends_on = None

ROLE_BUSINESS_OWNER = "b0000000-0000-4000-8000-000000000002"
PERM_LEADS_DELETE = "a0000000-0000-4000-8000-000000000012"


def upgrade() -> None:
    op.execute(
        f"""
        INSERT INTO role_permissions (role_id, permission_id)
        SELECT '{ROLE_BUSINESS_OWNER}'::uuid, '{PERM_LEADS_DELETE}'::uuid
        WHERE NOT EXISTS (
          SELECT 1 FROM role_permissions
          WHERE role_id = '{ROLE_BUSINESS_OWNER}'::uuid
            AND permission_id = '{PERM_LEADS_DELETE}'::uuid
        )
        """
    )


def downgrade() -> None:
    op.execute(
        f"""
        DELETE FROM role_permissions
        WHERE role_id = '{ROLE_BUSINESS_OWNER}'::uuid
          AND permission_id = '{PERM_LEADS_DELETE}'::uuid
        """
    )
