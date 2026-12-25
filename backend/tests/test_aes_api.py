"""The AES import endpoints, with AES replaced by the saved pages."""

import pytest
from fastapi.testclient import TestClient

from app.api import aes_import as aes_api
from app.library import aes, clubs, paths
from app.main import app
from tests.test_aes import FakeClient, KEY, GREY

URL = f"https://results.advancedeventsystems.com/event/{KEY}/divisions/232921/overview"
TEAM = "NW_Jrs._16_Grey"


@pytest.fixture
def api(monkeypatch):
    monkeypatch.setattr(aes, "Client", FakeClient)
    aes_api._cache.clear()
    paths.team_dir(TEAM).mkdir(parents=True, exist_ok=True)
    (paths.team_dir(TEAM) / "roster.json").write_text('{"team_name": "NW Jrs. 16 Grey", "players": []}')
    if not clubs.find("NW Jrs."):
        clubs.create("NW Jrs.", colors=["#04a8fa"])
    monkeypatch.setattr(aes_api.site, "publish_soon", lambda *a, **k: None)
    return TestClient(app)


def test_look_suggests_our_team(api):
    r = api.post(f"/api/teams/{TEAM}/aes/look", json={"url": URL})
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["division"] == 232921 and d["suggested_team"] == GREY
    assert d["event"]["name"].startswith("PSR 2027")


def test_preview_then_import_then_nothing_new(api):
    body = {"url": URL, "division": 232921, "aes_team": GREY}
    p = api.post(f"/api/teams/{TEAM}/aes/preview", json=body).json()
    assert [m["action"] for m in p["matches"]] == ["new", "new", "new"]
    nw = next(c for c in p["clubs"] if c["name"] == "Northwest Juniors VBC")
    assert nw["club_name"] == "NW Jrs."
    out = api.post(f"/api/teams/{TEAM}/aes/import", json={**body, "skip": []}).json()
    assert len(out["added"]) == 3
    again = api.post(f"/api/teams/{TEAM}/aes/preview", json=body).json()
    assert {m["action"] for m in again["matches"]} == {"same"}


def test_a_bad_address_is_a_400(api):
    assert api.post(f"/api/teams/{TEAM}/aes/look", json={"url": "https://example.com"}).status_code == 400
