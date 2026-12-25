"""Deleting a tournament from the team page: only one with no video and
no renders; footage is never deleted by a button."""

import json

import pytest
from fastapi.testclient import TestClient

from app.api import tournaments as tournaments_api
from app.library import paths, scanner
from app.main import app

TEAM = "Del_Team"


@pytest.fixture
def api(monkeypatch):
    paths.team_dir(TEAM).mkdir(parents=True, exist_ok=True)
    (paths.team_dir(TEAM) / "roster.json").write_text('{"team_name": "Del Team", "players": []}')
    published = []
    monkeypatch.setattr(tournaments_api.site, "publish_soon", lambda *a, **k: published.append(1))
    client = TestClient(app)
    client.published = published
    return client


def _url(t):
    return f"/api/teams/{TEAM}/tournaments/{t}"


def _tournament(name, matches=()):
    scanner.create_tournament(TEAM, name)
    folders = []
    for opponent in matches:
        mname, m = scanner.create_match(TEAM, name, "2026-12-20", opponent)
        m.save(paths.match_json_path(TEAM, name, "2026-12-20", mname))
        folders.append(paths.match_dir(TEAM, name, "2026-12-20", mname))
    return folders


def test_an_empty_tournament_is_deleted_and_the_site_told(api):
    _tournament("Empty_One")
    r = api.delete(_url("Empty_One"))
    assert r.status_code == 200 and r.json() == {"deleted": True}
    assert not paths.tournament_dir(TEAM, "Empty_One").exists()
    assert api.published


def test_a_tournament_of_scheduled_matches_is_deleted(api):
    _tournament("Scheduled_One", ["Rain City", "Seattle"])
    assert api.delete(_url("Scheduled_One")).status_code == 200
    assert not paths.tournament_dir(TEAM, "Scheduled_One").exists()


def test_a_clip_file_refuses_the_delete_and_names_the_match(api):
    folder, = _tournament("Footage_One", ["Rain City"])
    (folder / "clip1.mp4").write_bytes(b"x")
    r = api.delete(_url("Footage_One"))
    assert r.status_code == 409 and "Rain_City" in r.json()["detail"]
    assert (folder / "clip1.mp4").exists()
    assert not api.published


def test_clips_only_in_match_json_refuse_the_delete(api):
    folder, = _tournament("Recorded_One", ["Rain City"])
    path = folder / "match.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    data["clips"] = [{"filename": "gone.mp4"}]
    path.write_text(json.dumps(data), encoding="utf-8")
    r = api.delete(_url("Recorded_One"))
    assert r.status_code == 409 and "Rain_City" in r.json()["detail"]
    assert paths.tournament_dir(TEAM, "Recorded_One").exists()


def test_renders_refuse_the_delete(api):
    folder, = _tournament("Renders_One", ["Rain City"])
    (folder / "renders").mkdir()
    (folder / "renders" / "reel.mp4").write_bytes(b"x")
    assert api.delete(_url("Renders_One")).status_code == 409
    assert (folder / "renders" / "reel.mp4").exists()


def test_unknown_tournament_is_404(api):
    assert api.delete(_url("Nope")).status_code == 404


def test_an_unreadable_match_file_refuses_the_delete(api):
    folder, = _tournament("Broken_One", ["Rain City"])
    (folder / "match.json").write_text("{ not json", encoding="utf-8")
    r = api.delete(_url("Broken_One"))
    assert r.status_code == 409 and "unreadable" in r.json()["detail"]
    assert folder.exists()


def test_video_outside_the_match_folders_refuses_the_delete(api):
    _tournament("Stray_One", ["Rain City"])
    stray = paths.tournament_dir(TEAM, "Stray_One") / "2026-12-20" / "stray.mp4"
    stray.write_bytes(b"x")
    r = api.delete(_url("Stray_One"))
    assert r.status_code == 409 and "stray.mp4" in r.json()["detail"]
    assert stray.exists()
