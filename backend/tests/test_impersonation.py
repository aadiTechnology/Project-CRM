"""Super Admin can sign in as another user without their password."""

from tests.helpers import assign_role, csrf_headers, login, register_student


async def _admin(client) -> str:
    assert (await register_student(client, email="sa@example.com", full_name="Super Admin")).status_code == 201
    assign_role("sa@example.com", "SUPER_ADMIN")
    assert (await login(client, email="sa@example.com")).status_code == 200
    me = await client.get("/api/v1/auth/me")
    assert me.status_code == 200
    return me.json()["data"]["id"]


async def test_super_admin_can_impersonate_and_stop(client):
    target = await register_student(client, email="bo@example.com", full_name="Biz Owner")
    assert target.status_code == 201
    assign_role("bo@example.com", "BUSINESS_OWNER")
    target_id = target.json()["data"]["id"]

    await _admin(client)

    switched = await client.post(
        "/api/v1/auth/impersonate",
        json={"user_id": target_id},
        headers=await csrf_headers(client),
    )
    assert switched.status_code == 200, switched.text
    body = switched.json()["data"]
    assert body["email"] == "bo@example.com"
    assert body["roles"] == ["BUSINESS_OWNER"]
    assert body["impersonated_by"]["email"] == "sa@example.com"

    me = await client.get("/api/v1/auth/me")
    assert me.status_code == 200
    assert me.json()["data"]["email"] == "bo@example.com"
    assert me.json()["data"]["impersonated_by"]["email"] == "sa@example.com"

    stopped = await client.post(
        "/api/v1/auth/stop-impersonation",
        headers=await csrf_headers(client),
    )
    assert stopped.status_code == 200, stopped.text
    assert stopped.json()["data"]["email"] == "sa@example.com"
    assert stopped.json()["data"]["impersonated_by"] is None


async def test_non_admin_cannot_impersonate(client):
    target = await register_student(client, email="other@example.com", full_name="Other")
    assert target.status_code == 201
    target_id = target.json()["data"]["id"]

    assert (await register_student(client, email="sales@example.com", full_name="Sales")).status_code == 201
    assert (await login(client, email="sales@example.com")).status_code == 200

    response = await client.post(
        "/api/v1/auth/impersonate",
        json={"user_id": target_id},
        headers=await csrf_headers(client),
    )
    assert response.status_code == 403
