"""Grant Business Owners permission to update company leads.

Revision ID: 0020_business_owner_leads_update
Revises: 0019_template_type
Create Date: 2026-12-15

Business Owners already had leads.read and leads.assign. This adds leads.update
so they can edit and reassign leads in their company from the Leads UI.
"""

from alembic import op

revision = "0020_business_owner_leads_update"
down_revision = "0019_template_type"
branch_labels = None
depends_on = None

ROLE_BUSINESS_OWNER = "b0000000-0000-4000-8000-000000000002"
PERM_LEADS_UPDATE = "a0000000-0000-4000-8000-000000000010"


def upgrade() -> None:
    op.execute(
        f"""
        INSERT INTO role_permissions (role_id, permission_id)
        SELECT '{ROLE_BUSINESS_OWNER}'::uuid, '{PERM_LEADS_UPDATE}'::uuid
        WHERE NOT EXISTS (
          SELECT 1 FROM role_permissions
          WHERE role_id = '{ROLE_BUSINESS_OWNER}'::uuid
            AND permission_id = '{PERM_LEADS_UPDATE}'::uuid
        )
        """
    )


def downgrade() -> None:
    op.execute(
        f"""
        DELETE FROM role_permissions
        WHERE role_id = '{ROLE_BUSINESS_OWNER}'::uuid
          AND permission_id = '{PERM_LEADS_UPDATE}'::uuid
        """
    )
