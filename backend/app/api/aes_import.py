"""Importing a team's schedule from an AES event (library/aes.py reads
it, library/aes_import.py puts it in VME).

    POST /teams/{team}/aes/look      {url} -> the event, its divisions and,
                                     with a division, its teams (and which
                                     looks like ours)
    POST /teams/{team}/aes/preview   {url, division, aes_team} -> the plan:
                                     matches new / changed / same / played,
                                     clubs matched or not. Writes nothing.
    POST /teams/{team}/aes/import    {url, division, aes_team, clubs, skip}
                                     -> what was added, updated, created

What AES says for a team is kept ten minutes so import uses what the
preview showed; a preview itself always asks AES afresh.
"""

from __future__ import annotations

import time
from dataclasses import asdict
from difflib import SequenceMatcher
from typing import Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from ..library import aes, aes_import, paths, scanner
from ..publish import site

router = APIRouter(prefix="/teams/{team}/aes", tags=["schedule"])

_CACHE_S = 600
_cache: dict[tuple[str, int, int], tuple[float, aes_import.Event, list[aes_import.EventMatch]]] = {}


def _team_or_404(team: str) -> None:
    if not paths.team_dir(team).is_dir():
        raise HTTPException(404, "No such team")


def _key(url: str) -> tuple[str, Optional[int]]:
    try:
        return aes.parse_url(url)
    except aes.AesError as exc:
        raise HTTPException(400, str(exc)) from exc


def _read(url: str, division: int, aes_team: int, *, fresh: bool = False):
    """`fresh`: ask AES again even if we have it (a preview: the person
    is looking at the schedule now, and AES moves times and courts)."""
    key, _ = _key(url)
    now = time.monotonic()
    for k in [k for k, v in _cache.items() if now - v[0] >= _CACHE_S]:
        del _cache[k]      # don't grow without end
    hit = _cache.get((key, division, aes_team))
    if hit and not fresh:
        return hit[1], hit[2]
    c = aes.Client()
    try:
        event, _divs = aes.read_event(c, key)
        matches = aes.read_matches(c, key, division, aes_team)
    except aes.AesError as exc:
        raise HTTPException(502, str(exc)) from exc
    _cache[(key, division, aes_team)] = (time.monotonic(), event, matches)
    return event, matches


class LookIn(BaseModel):
    url: str
    division: Optional[int] = None


@router.post("/look")
def look(team: str, body: LookIn) -> dict:
    _team_or_404(team)
    key, div = _key(body.url)
    div = body.division or div
    c = aes.Client()
    try:
        event, divisions = aes.read_event(c, key)
        if div is None and len(divisions) == 1:
            div = divisions[0][0]
        teams = aes.read_teams(c, key, div) if div is not None else []
    except aes.AesError as exc:
        raise HTTPException(502, str(exc)) from exc
    ours = scanner.load_team_roster(team).team_name or team.replace("_", " ")
    suggested = max(teams, key=lambda t: SequenceMatcher(None, t.name.casefold(), ours.casefold()).ratio(), default=None)
    return {
        "event": asdict(event),
        "divisions": [{"id": i, "name": n} for i, n in divisions],
        "division": div,
        "teams": [asdict(t) for t in teams],
        "suggested_team": suggested.id if suggested else None,
    }


class PlanIn(BaseModel):
    url: str
    division: int
    aes_team: int


@router.post("/preview")
def preview(team: str, body: PlanIn) -> dict:
    _team_or_404(team)
    event, matches = _read(body.url, body.division, body.aes_team, fresh=True)
    return asdict(aes_import.plan(team, event, matches))


class ImportIn(PlanIn):
    # Event club name -> a VME club id, "new", or null (no club). Left
    # out: the preview's proposal.
    clubs: dict[str, Optional[str]] = {}
    # Event match ids not to import.
    skip: list[str] = []


@router.post("/import")
def do_import(team: str, body: ImportIn) -> dict:
    _team_or_404(team)
    event, matches = _read(body.url, body.division, body.aes_team)
    p = aes_import.plan(team, event, matches)
    try:
        out = aes_import.apply(p, club_choice=body.clubs, skip=set(body.skip))
    except (ValueError, LookupError) as exc:
        raise HTTPException(400, str(exc)) from exc
    # The new matches, on the site and the phone.
    site.publish_soon(5.0)
    return asdict(out)
