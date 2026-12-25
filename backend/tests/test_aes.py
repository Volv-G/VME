"""Reading AES's public schedule data (library/aes.py), on pages saved
from the real event (tests/fixtures/aes) - never AES itself."""

import json
from pathlib import Path

import pytest

from app.library import aes

FIX = Path(__file__).parent / "fixtures" / "aes"
KEY = "PTAwMDAwNDgwMTM90"
GREY = 72455  # NW Jrs. 16 Premier Grey


class FakeClient:
    """Answers from the saved pages; counts what was asked."""

    def __init__(self):
        self.paths = []

    def get(self, path):
        self.paths.append(path)
        name = {
            f"/api/event/{KEY}": "event",
            f"/api/event/{KEY}/division/232921/playdays": "playdays",
            f"/api/event/{KEY}/division/232921/plays/2027-01-03": "plays-2027-01-03",
            f"/api/event/{KEY}/poolsheet/-50117": "poolsheet--50117",
        }[path]
        return json.loads((FIX / f"{name}.json").read_text(encoding="utf-8"))


def test_parse_url():
    assert aes.parse_url(f"https://results.advancedeventsystems.com/event/{KEY}/divisions/232921/overview") == (KEY, 232921)
    assert aes.parse_url(f"https://results.advancedeventsystems.com/event/{KEY}") == (KEY, None)
    with pytest.raises(aes.AesError):
        aes.parse_url("https://example.com/whatever")


def test_event_and_divisions():
    ev, divisions = aes.read_event(FakeClient(), KEY)
    assert ev.key == KEY
    assert ev.name == "PSR 2027 Girls Power League (U16's Division)"
    assert divisions == [(232921, "16 Girls")]


def test_teams_with_their_clubs():
    teams = aes.read_teams(FakeClient(), KEY, 232921)
    grey = next(t for t in teams if t.id == GREY)
    assert (grey.name, grey.club) == ("NW Jrs. 16 Premier Grey", "Northwest Juniors VBC")


def test_the_teams_matches_with_time_court_and_opponent_club():
    c = FakeClient()
    ms = aes.read_matches(c, KEY, 232921, GREY)
    assert [(m.time, m.opponent, m.opponent_club) for m in ms] == [
        ("10:00", "NW Jrs. 16 Premier Black", "Northwest Juniors VBC"),
        ("11:00", "SEATTLE JRS 16", "SEATTLE JRS"),
        ("13:00", "Rainier U16 Cascade OMS", "Rainier Volleyball Club"),
    ]
    assert {m.date for m in ms} == {"2027-01-03"} and {m.court for m in ms} == {"Sammamish 3"}
    assert all(m.id and m.pool for m in ms)
    # Polite: the playdays, one day, and only the pool the team is in.
    assert len(c.paths) == 3


def test_brackets_without_teams_are_not_pools():
    plays = json.loads((FIX / "plays-2027-01-03.json").read_text(encoding="utf-8"))
    assert len(aes.pools(plays)) == len(plays) - 1


def test_the_client_stops_at_its_request_budget(monkeypatch):
    c = aes.Client()
    c.calls = aes.MAX_REQUESTS
    with pytest.raises(aes.AesError):
        c.get("/api/event/x")


def test_a_pool_listed_on_two_days_is_read_once_and_matches_are_not_doubled():
    day = json.loads((FIX / "plays-2027-01-03.json").read_text(encoding="utf-8"))

    class TwoDays(FakeClient):
        def get(self, path):
            if path.endswith("/playdays"):
                return [{"DateTime": "2027-01-03T00:00:00"}, {"DateTime": "2027-01-04T00:00:00"}]
            if path.endswith("/plays/2027-01-04"):
                return day
            return super().get(path)

    c = TwoDays()
    got = aes.read_matches(c, KEY, 232921, GREY)
    assert len({m.id for m in got}) == len(got) == 3
    assert sum("poolsheet" in p for p in c.paths) == 1


def test_a_match_without_a_start_is_left_out():
    sheet = json.loads((FIX / "poolsheet--50117.json").read_text(encoding="utf-8"))
    assert len(aes.team_matches(sheet, GREY)) == 3
    for m in sheet["Matches"]:
        m["ScheduledStartDateTime"] = None
    assert aes.team_matches(sheet, GREY) == []
