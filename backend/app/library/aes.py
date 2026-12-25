"""Reading an event's schedule from AES (SportsEngine's Advanced Event
Systems) public results site, for library/aes_import.py.

Only what the public results page itself shows, read only when someone
clicks Import, for one event and one team:

    GET /api/event/<key>                         the event and its divisions
    GET /api/event/<key>/division/<id>/playdays  the days with play
    GET /api/event/<key>/division/<id>/plays/<day>   that day's pools (with teams)
    GET /api/event/<key>/poolsheet/<pool>        a pool's matches

A handful of requests per import, one at a time with a pause between
them, an honest User-Agent, no login and nothing stored but the result.
The site's robots.txt allows this (`User-agent: *`, `Allow: /`); it
asks only that content not be used to train AI, which this isn't.

Parsing is kept apart from fetching (`Client`), so tests run on saved
pages (tests/fixtures/aes) and never reach AES.
"""

from __future__ import annotations

import os
import re
import time
from dataclasses import dataclass
from typing import Any, Optional

import requests

from .aes_import import Event, EventMatch

BASE = "https://results.advancedeventsystems.com"
UA = (f"VME-schedule-import/1.0 ({os.environ.get('VME_LOOKUP_CONTACT', '').strip() or 'self-hosted volleyball video tool'})"
      f" python-requests/{requests.__version__}")
TIMEOUT = 15
PAUSE = 0.5          # seconds between requests
MAX_REQUESTS = 25    # per import; an event with more days than this is cut short

_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}")
_URL = re.compile(r"/event/([A-Za-z0-9=_-]+)(?:/divisions?/(\d+))?")


class AesError(Exception):
    """AES could not be read, said in words for the person importing."""


def parse_url(url: str) -> tuple[str, Optional[int]]:
    """(event key, division id or None) from a results page address."""
    m = _URL.search(url or "")
    if not m:
        raise AesError("That isn't an AES results address (…/event/<key>/divisions/<id>/…).")
    return m.group(1), int(m.group(2)) if m.group(2) else None


class Client:
    """GETs AES's public results data, politely."""

    def __init__(self, session: Optional[requests.Session] = None):
        self.s = session or requests.Session()
        self.s.headers["User-Agent"] = UA
        self.s.headers["Accept"] = "application/json"
        self.calls = 0
        self._last = 0.0

    def get(self, path: str) -> Any:
        if self.calls >= MAX_REQUESTS:
            raise AesError("This event needs more requests than an import is allowed; try a narrower division.")
        wait = PAUSE - (time.monotonic() - self._last)
        if wait > 0:
            time.sleep(wait)
        self.calls += 1
        try:
            r = self.s.get(BASE + path, timeout=TIMEOUT)
        except requests.RequestException as exc:
            raise AesError(f"Couldn't reach AES: {exc}") from exc
        finally:
            self._last = time.monotonic()
        if r.status_code == 404:
            raise AesError("AES doesn't know that event or division.")
        if r.status_code != 200:
            raise AesError(f"AES answered {r.status_code}.")
        try:
            return r.json()
        except ValueError as exc:
            raise AesError("AES sent something that isn't schedule data.") from exc


# ---- parsing ---------------------------------------------------------


@dataclass
class Team:
    id: int
    name: str
    club: Optional[str]


def event_info(data: dict) -> tuple[Event, list[tuple[int, str]]]:
    """The event (name with doubled spaces closed up) and its divisions."""
    name = " ".join(str(data.get("Name") or "").split())
    ev = Event(key=str(data.get("Key") or ""), name=name)
    divisions = [(int(d["DivisionId"]), str(d.get("Name") or "")) for d in data.get("Divisions") or []]
    return ev, divisions


def days(playdays: list) -> list[str]:
    """The days with play, YYYY-MM-DD, in order."""
    return sorted({str(d.get("DateTime") or "")[:10] for d in playdays or [] if d.get("DateTime")})


def pools(plays: list) -> list[dict]:
    """A day's pools - entries with teams; brackets (no teams yet) are left."""
    return [p for p in plays or [] if p.get("Teams")]


def teams(plays_by_day: list[list]) -> list[Team]:
    """Every team in the division, once, by name."""
    out: dict[int, Team] = {}
    for plays in plays_by_day:
        for p in pools(plays):
            for t in p["Teams"]:
                club = (t.get("Club") or {}).get("Name")
                out.setdefault(int(t["TeamId"]), Team(int(t["TeamId"]), str(t.get("TeamName") or ""), club))
    return sorted(out.values(), key=lambda t: t.name.casefold())


def team_matches(sheet: dict, team_id: int) -> list[EventMatch]:
    """`team_id`'s matches in one pool sheet, as aes_import wants them."""
    pool = sheet.get("Pool") or {}
    clubs = {int(t["TeamId"]): (t.get("Club") or {}).get("Name") for t in pool.get("Teams") or []}
    pool_name = pool.get("CompleteFullName") or pool.get("FullName")
    out = []
    for m in sheet.get("Matches") or []:
        first, second = m.get("FirstTeamId"), m.get("SecondTeamId")
        if team_id not in (first, second):
            continue
        opp_id = second if first == team_id else first
        opp_name = m.get("SecondTeamName") if first == team_id else m.get("FirstTeamName")
        start = str(m.get("ScheduledStartDateTime") or "")
        if not _DATE.match(start):
            continue    # not scheduled yet; nothing to put on a calendar
        out.append(EventMatch(
            id=str(m.get("MatchId")),
            date=start[:10],
            time=start[11:16] or None,
            court=((m.get("Court") or {}).get("Name") or None),
            opponent=" ".join(str(opp_name or "").split()),
            opponent_club=clubs.get(opp_id),
            pool=pool_name,
        ))
    return out


# ---- reading ---------------------------------------------------------


def read_event(client: Client, key: str) -> tuple[Event, list[tuple[int, str]]]:
    return event_info(client.get(f"/api/event/{key}"))


def read_teams(client: Client, key: str, division: int) -> list[Team]:
    by_day = [client.get(f"/api/event/{key}/division/{division}/plays/{d}")
              for d in days(client.get(f"/api/event/{key}/division/{division}/playdays"))]
    return teams(by_day)


def read_matches(client: Client, key: str, division: int, team_id: int) -> list[EventMatch]:
    """The team's pool matches on every day. Bracket matches aren't known
    until pools finish; importing again then picks them up."""
    out: dict[str, EventMatch] = {}
    sheets: set[int] = set()
    for d in days(client.get(f"/api/event/{key}/division/{division}/playdays")):
        for p in pools(client.get(f"/api/event/{key}/division/{division}/plays/{d}")):
            # A pool played over several days can be listed on each of
            # them: read its sheet once, and never list a match twice
            # (it would be added twice).
            if p["PlayId"] in sheets or not any(int(t["TeamId"]) == team_id for t in p["Teams"]):
                continue
            sheets.add(p["PlayId"])
            for m in team_matches(client.get(f"/api/event/{key}/poolsheet/{p['PlayId']}"), team_id):
                out.setdefault(m.id, m)
    return list(out.values())
