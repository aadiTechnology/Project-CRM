"""Authentication request and response schemas."""

from typing import Literal

from email_validator import EmailNotValidError, validate_email
from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator

SUPPORTED_LANGUAGES = ("en", "mr", "hi")


def normalize_email(value: str) -> str:
    return value.strip().lower()


def validated_login_email(value: object) -> str:
    """Accept a normal address, including the reserved .test domains used by demo accounts."""
    if not isinstance(value, str):
        raise ValueError("Enter a valid email address.")
    normalized = normalize_email(value)
    try:
        parsed = validate_email(
            normalized,
            check_deliverability=False,
            test_environment=normalized.endswith(".test"),
        )
    except EmailNotValidError as exc:
        raise ValueError("Enter a valid email address.") from exc
    return parsed.normalized.lower()


class RegisterRequest(BaseModel):
    """Public registration. Any role field sent by the client is ignored."""

    model_config = ConfigDict(extra="ignore")

    full_name: str = Field(min_length=1, max_length=200, description="Person's full name.")
    email: EmailStr = Field(description="Email address. Stored lowercase and trimmed.")
    password: str = Field(min_length=1, max_length=128, description="Password checked against the server policy.")
    confirm_password: str = Field(min_length=1, max_length=128)
    preferred_language: Literal["en", "mr", "hi"] = "en"

    @field_validator("full_name")
    @classmethod
    def clean_full_name(cls, value: str) -> str:
        cleaned = " ".join(value.split())
        if len(cleaned) < 2:
            raise ValueError("Full name must be at least 2 characters.")
        return cleaned

    @field_validator("email", mode="before")
    @classmethod
    def lowercase_email(cls, value: object) -> object:
        if isinstance(value, str):
            return normalize_email(value)
        return value


class LoginRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    email: str = Field(min_length=3, max_length=320)
    password: str = Field(min_length=1, max_length=128)
    remember_me: bool = False

    @field_validator("email", mode="before")
    @classmethod
    def lowercase_email(cls, value: object) -> str:
        return validated_login_email(value)


class ForgotPasswordRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    email: EmailStr

    @field_validator("email", mode="before")
    @classmethod
    def lowercase_email(cls, value: object) -> object:
        if isinstance(value, str):
            return normalize_email(value)
        return value


class ResetPasswordRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    token: str = Field(min_length=20, max_length=512)
    new_password: str = Field(min_length=1, max_length=128)
    confirm_password: str = Field(min_length=1, max_length=128)


class RegisteredUser(BaseModel):
    id: str
    full_name: str
    email: str
    preferred_language: str
    roles: list[str]


class ImpersonatorPublic(BaseModel):
    id: str
    full_name: str
    email: str


class ImpersonateRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    user_id: str = Field(min_length=36, max_length=36)


class UserProfile(BaseModel):
    id: str
    full_name: str
    email: str
    preferred_language: str
    is_active: bool
    email_verified: bool
    company_id: str | None
    team_id: str | None
    manager_id: str | None
    mobile: str | None
    roles: list[str]
    permissions: list[str]
    impersonated_by: ImpersonatorPublic | None = None
