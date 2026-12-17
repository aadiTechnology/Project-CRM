"""Create, update, and list projects. A lead number starts from the project short code."""

import uuid
from datetime import UTC, datetime

from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.audit.service import record_audit
from app.common.exceptions import AppError, ErrorCode
from app.leads.models import Lead
from app.organization.models import ACTIVE, Company, Project
from app.projects.schemas import TEMPLATES, CreateProjectRequest, ProjectPublic, UpdateProjectRequest
from app.roles.service import RoleName
from app.team.service import ensure_project_owners, project_ids_for_member
from app.users.models import User

TEMPLATE_DESCRIPTION = {
    "GENERIC": "A simple project. Expected Value is the opportunity.",
    "HIRING": "Candidates. Recruitment Stage and Recruitment Outcome are tracked instead of a money value.",
    "PANEERWALA": "Paneer orders. Expected Value is the opportunity and Order Amount is the actual order.",
    "PRESCHOOL": "Admission enquiries. Expected Value is the opportunity amount.",
    "SPACE-VIEW": "Interior and space planning. Site is required, and Expected Value is the opportunity.",
}

_VIEW_ROLES = frozenset({RoleName.SUPER_ADMIN, RoleName.BUSINESS_OWNER, RoleName.SALESPERSON})


def _role_names(user: User) -> set[str]:
    return {link.role.name for link in user.user_roles}


def _forbidden() -> AppError:
    return AppError(ErrorCode.FORBIDDEN, "You do not have permission to perform this action.", 403)


def _validation(field: str, code: str, message: str) -> AppError:
    return AppError(
        ErrorCode.VALIDATION_ERROR,
        message,
        422,
        details=[{"field": field, "code": code, "message": message}],
    )


def can_create_projects(user: User) -> bool:
    return RoleName.SUPER_ADMIN in _role_names(user)


def _require_viewer(user: User) -> None:
    if not _role_names(user) & _VIEW_ROLES:
        raise _forbidden()


def _next_number(code: str, lead_count: int) -> str:
    return f"{code}-{lead_count + 1:04d}"


def _next_from_numbers(code: str, numbers: list[str]) -> str:
    prefix = f"{code}-"
    highest = 0
    for number in numbers:
        if not number.startswith(prefix):
            continue
        suffix = number[len(prefix) :]
        if suffix.isdigit():
            highest = max(highest, int(suffix))
    return f"{code}-{highest + 1:04d}"


def _next_numbers(db: Session, projects: list[Project]) -> dict[uuid.UUID, str]:
    if not projects:
        return {}
    grouped: dict[uuid.UUID, list[str]] = {project.id: [] for project in projects}
    rows = db.execute(
        select(Lead.project_id, Lead.lead_number).where(Lead.project_id.in_(grouped))
    ).all()
    for project_id, number in rows:
        if project_id in grouped and number:
            grouped[project_id].append(number)
    by_id = {project.id: project for project in projects}
    return {
        project_id: _next_from_numbers(by_id[project_id].code, numbers)
        for project_id, numbers in grouped.items()
    }


def _to_public(
    project: Project,
    company_name: str,
    lead_count: int,
    next_lead_number: str | None = None,
) -> ProjectPublic:
    return ProjectPublic(
        id=str(project.id),
        company_id=str(project.company_id),
        company_name=company_name,
        name=project.name,
        code=project.code,
        template=project.template,
        description=project.description,
        status=project.status,
        lead_count=lead_count,
        next_lead_number=next_lead_number or _next_number(project.code, lead_count),
    )


def list_projects(db: Session, actor: User) -> tuple[list[ProjectPublic], list[Company]]:
    _require_viewer(actor)
    roles = _role_names(actor)
    stmt = select(Project, Company.name).join(Company, Company.id == Project.company_id)
    # Super Admin keeps inactive projects so they can be edited back to active.
    if not can_create_projects(actor):
        stmt = stmt.where(Project.status == ACTIVE)

    if can_create_projects(actor):
        pass
    elif RoleName.BUSINESS_OWNER in roles or RoleName.SALESPERSON in roles:
        if actor.company_id is None:
            return [], []
        member_ids = project_ids_for_member(db, actor.id)
        if not member_ids:
            return [], []
        stmt = stmt.where(Project.company_id == actor.company_id, Project.id.in_(member_ids))
    else:
        return [], []

    rows = db.execute(stmt.order_by(Company.name, Project.name)).all()
    project_ids = [project.id for project, _name in rows]
    counts: dict[uuid.UUID, int] = {}
    if project_ids:
        count_rows = db.execute(
            select(Lead.project_id, func.count())
            .where(Lead.project_id.in_(project_ids), Lead.is_deleted.is_(False))
            .group_by(Lead.project_id)
        ).all()
        counts = {project_id: int(total) for project_id, total in count_rows if project_id is not None}
    next_numbers = _next_numbers(db, [project for project, _name in rows])
    projects = [
        _to_public(project, company_name, counts.get(project.id, 0), next_numbers.get(project.id))
        for project, company_name in rows
    ]
    if not can_create_projects(actor):
        return projects, []
    companies = list(
        db.scalars(select(Company).where(Company.status == ACTIVE).order_by(Company.name)).all()
    )
    return projects, companies


def create_project(
    db: Session,
    actor: User,
    payload: CreateProjectRequest,
    ip_address: str | None,
) -> ProjectPublic:
    if not can_create_projects(actor):
        raise _forbidden()
    if payload.template not in TEMPLATES:
        raise _validation("template", "INVALID", "Choose a template.")
    company = db.get(Company, payload.company_id)
    if company is None:
        raise _validation("company_id", "UNKNOWN_COMPANY", "Choose a business.")
    if company.status != ACTIVE:
        raise _validation("company_id", "INACTIVE_COMPANY", "This business is not active.")
    now = datetime.now(UTC)
    project = Project(
        company_id=company.id,
        name=payload.name,
        code=payload.code,
        template=payload.template,
        description=TEMPLATE_DESCRIPTION[payload.template],
        status=ACTIVE,
        created_at=now,
        updated_at=now,
    )
    db.add(project)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise _validation(
            "code",
            "DUPLICATE_CODE",
            "This business already has a project with that short code.",
        ) from exc
    ensure_project_owners(db, project, actor.id)
    record_audit(
        db,
        action="project_created",
        actor_id=actor.id,
        target_type="project",
        target_id=project.id,
        context={"code": project.code, "company_id": str(company.id)},
        ip_address=ip_address,
    )
    db.commit()
    db.refresh(project)
    return _to_public(project, company.name, 0)


def _move_project_company(db: Session, project: Project, company_id: uuid.UUID, actor_id: uuid.UUID) -> Company:
    """Point the project and its leads at another business. Memberships stay put."""

    if company_id == project.company_id:
        company = db.get(Company, project.company_id)
        if company is None:
            raise AppError(ErrorCode.NOT_FOUND, "Project not found.", 404)
        return company
    company = db.get(Company, company_id)
    if company is None:
        raise _validation("company_id", "UNKNOWN_COMPANY", "Choose a business.")
    if company.status != ACTIVE:
        raise _validation("company_id", "INACTIVE_COMPANY", "This business is not active.")
    taken = db.scalar(
        select(Project.id).where(
            Project.company_id == company.id,
            Project.code == project.code,
            Project.id != project.id,
        )
    )
    if taken is not None:
        raise _validation(
            "company_id",
            "DUPLICATE_CODE",
            "This business already has a project with that short code.",
        )
    numbers = list(db.scalars(select(Lead.lead_number).where(Lead.project_id == project.id)).all())
    if numbers:
        clash = db.scalar(
            select(Lead.id).where(Lead.company_id == company.id, Lead.lead_number.in_(numbers))
        )
        if clash is not None:
            raise _validation(
                "company_id",
                "DUPLICATE_LEAD_NUMBER",
                "This business already has a lead with the same lead number. Nothing was changed.",
            )
    now = datetime.now(UTC)
    project.company_id = company.id
    db.execute(
        update(Lead).where(Lead.project_id == project.id).values(company_id=company.id, updated_at=now)
    )
    ensure_project_owners(db, project, actor_id)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise _validation(
            "company_id",
            "DUPLICATE_CODE",
            "This business already has a project with that short code.",
        ) from exc
    return company


def update_project(
    db: Session,
    actor: User,
    project_id: uuid.UUID,
    payload: UpdateProjectRequest,
    ip_address: str | None,
) -> ProjectPublic:
    if not can_create_projects(actor):
        raise _forbidden()
    project = db.get(Project, project_id)
    if project is None:
        raise AppError(ErrorCode.NOT_FOUND, "Project not found.", 404)
    previous_company_id = project.company_id
    if "company_id" in payload.model_fields_set:
        if payload.company_id is None:
            raise _validation("company_id", "REQUIRED", "Choose a business.")
        company = _move_project_company(db, project, payload.company_id, actor.id)
    else:
        company = db.get(Company, project.company_id)
        if company is None:
            raise AppError(ErrorCode.NOT_FOUND, "Project not found.", 404)
    before = {
        "name": project.name,
        "description": project.description,
        "status": project.status,
        "company_id": str(previous_company_id),
    }
    project.name = payload.name
    project.description = payload.description
    project.status = payload.status
    project.updated_at = datetime.now(UTC)
    lead_count = db.scalar(
        select(func.count()).select_from(Lead).where(Lead.project_id == project.id, Lead.is_deleted.is_(False))
    ) or 0
    record_audit(
        db,
        action="project_updated",
        actor_id=actor.id,
        target_type="project",
        target_id=project.id,
        context={
            "before": before,
            "after": {
                "name": project.name,
                "description": project.description,
                "status": project.status,
                "company_id": str(project.company_id),
            },
        },
        ip_address=ip_address,
    )
    db.commit()
    db.refresh(project)
    return _to_public(project, company.name, int(lead_count), _next_numbers(db, [project]).get(project.id))


def delete_project(
    db: Session,
    actor: User,
    project_id: uuid.UUID,
    ip_address: str | None,
) -> str:
    if not can_create_projects(actor):
        raise _forbidden()
    project = db.get(Project, project_id)
    if project is None:
        raise AppError(ErrorCode.NOT_FOUND, "Project not found.", 404)
    # Card count is active-only; soft-deleted leftovers must not block UI delete.
    active_leads = (
        db.scalar(
            select(func.count())
            .select_from(Lead)
            .where(Lead.project_id == project.id, Lead.is_deleted.is_(False))
        )
        or 0
    )
    if int(active_leads) > 0:
        raise AppError(
            ErrorCode.CONFLICT,
            "This project still has leads. Mark it inactive instead of deleting it.",
            409,
        )
    # Purge soft-deleted leads (call rows CASCADE) so the project FK can clear.
    db.execute(delete(Lead).where(Lead.project_id == project.id, Lead.is_deleted.is_(True)))
    name = project.name
    record_audit(
        db,
        action="project_deleted",
        actor_id=actor.id,
        target_type="project",
        target_id=project.id,
        context={"name": name, "code": project.code},
        ip_address=ip_address,
    )
    db.delete(project)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise AppError(
            ErrorCode.CONFLICT,
            "This project still has leads. Mark it inactive instead of deleting it.",
            409,
        ) from exc
    return name
