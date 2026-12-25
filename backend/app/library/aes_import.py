"""Putting an event's schedule into VME: plan (a preview, writes nothing),
then apply what the user confirmed.

The event comes in as plain data - `Event` and `EventMatch`, whatever
read it (AES's public results, a pasted schedule) - so this part knows
nothing about AES's format. It does the VME side:

  - the tournament: the folder already holding this event's matches,
    else an existing one with the event's name, else a new one;
  - each match: new, changed (time, day, court, opponent) or the same,
    found by the id it was imported with (`Match.source`), so importing
    again updates rather than duplicates; a match already played is
    left alone;
  - each opponent's club: the most similar of VME's clubs
    (library/club_match.py), or a new club if the user ticks it, or none.

Matches go in through library/schedule.py, the same way as "Add a match"
on the site, so the site and the phone see them after the next publish.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Optional

from ..domain.match import Match
from . import club_match, clubs, paths, scanner, schedule

logger = logging.getLogger(__name__)

SOURCE = "aes"


@dataclass
class Event:
    key: str            # the event's id where it came from
    name: str


@dataclass
class EventMatch:
    id: str             # the match's id where it came from
    date: str           # YYYY-MM-DD
    time: Optional[str]  # HH:MM local, or None
    court: Optional[str]
    opponent: str       # the opposing team, as the event names it
    opponent_club: Optional[str] = None  # its club, when the event says
    pool: Optional[str] = None


@dataclass
class PlannedClub:
    name: str                      # as the event names the club
    club_id: Optional[str]         # VME's most similar club, or None
    club_name: Optional[str]
    score: float


@dataclass
class PlannedMatch:
    match: EventMatch
    action: str                    # new | update | same | played
    key: Optional[str] = None      # the VME match it updates
    changes: list[str] = field(default_factory=list)
    club: Optional[str] = None     # PlannedClub.name for its opponent


@dataclass
class Plan:
    team: str
    event: Event
    tournament: str                # folder, or the name a new one gets
    tournament_exists: bool
    matches: list[PlannedMatch]
    clubs: list[PlannedClub]


def _club_name(m: EventMatch) -> str:
    """The name to find the opponent's club by: the club the event
    gives, else the team's own name (club_match drops the team part)."""
    return (m.opponent_club or m.opponent).strip()


def _imported(team: str, event_key: str) -> dict[str, tuple[str, Match]]:
    """This event's matches already in VME: event match id -> (key, Match)."""
    out: dict[str, tuple[str, Match]] = {}
    for d in paths.iter_tournament_dirs(team):
        for s in scanner.list_matches(team, d.name):
            if not s.has_match_json:
                continue
            try:
                m = Match.load(paths.match_json_path(team, d.name, s.date, s.name))
            except Exception:
                continue
            src = (m.source or {}).get(SOURCE) or {}
            if src.get("event") == event_key and src.get("match"):
                out[str(src["match"])] = (f"{d.name}/{s.date}/{s.name}", m)
    return out


def plan(team: str, event: Event, matches: list[EventMatch]) -> Plan:
    """What importing would do. Writes nothing."""
    already = _imported(team, event.key)
    tournament = next((k.split("/")[0] for k, _ in already.values()), None)
    tournament = tournament or schedule.find_tournament(team, event.name)
    exists = tournament is not None

    known = clubs.list_clubs()
    planned_clubs: dict[str, PlannedClub] = {}
    planned: list[PlannedMatch] = []
    for m in sorted(matches, key=lambda m: (m.date, m.time or "99:99")):
        cname = _club_name(m)
        if cname and cname not in planned_clubs:
            club, s = club_match.best(cname, known)
            planned_clubs[cname] = PlannedClub(cname, club.id if club else None, club.name if club else None, s)
        if m.id in already:
            key, vm = already[m.id]
            where = tuple(key.split("/"))
            if schedule._played(team, where, vm):
                planned.append(PlannedMatch(m, "played", key, club=cname))
                continue
            changes = []
            if where[1] != m.date:
                changes.append("day")
            if (vm.start_time or None) != (m.time or None):
                changes.append("time")
            if (vm.court or None) != (m.court or None):
                changes.append("court")
            if vm.opponent != m.opponent:
                changes.append("opponent")
            planned.append(PlannedMatch(m, "update" if changes else "same", key, changes, club=cname))
        else:
            planned.append(PlannedMatch(m, "new", club=cname))
    return Plan(team, event, tournament or event.name, exists, planned, list(planned_clubs.values()))


@dataclass
class Applied:
    added: list[str] = field(default_factory=list)
    updated: list[str] = field(default_factory=list)
    clubs_created: list[str] = field(default_factory=list)


def apply(p: Plan, *, club_choice: Optional[dict[str, Optional[str]]] = None,
          skip: Optional[set[str]] = None) -> Applied:
    """Do what `p` says, as confirmed. `club_choice`: event club name ->
    a VME club id, "new" (create it), or None (no club); a name left out
    takes the plan's proposal. `skip`: event match ids not to import."""
    club_choice = club_choice or {}
    skip = skip or set()
    out = Applied()

    # Clubs first, so new matches can be dressed with them.
    # A club is only created for a match that is really being added: not
    # for one skipped, unchanged, played or only updated.
    wanted = {pm.club for pm in p.matches if pm.action == "new" and pm.match.id not in skip}
    club_ids: dict[str, Optional[str]] = {}
    for c in p.clubs:
        choice = club_choice.get(c.name, c.club_id)
        if choice == "new" and c.name not in wanted:
            choice = None
        if choice == "new":
            existing = clubs.find(c.name)
            # "volleyball" in its hints, as for a club added in VME, so
            # the badge search finds the right one.
            created = existing or clubs.create(c.name, hint="volleyball")
            if not existing:
                out.clubs_created.append(created.id)
            choice = created.id
        club_ids[c.name] = choice

    for pm in p.matches:
        m = pm.match
        if m.id in skip or pm.action in ("same", "played"):
            continue
        src = {SOURCE: {"event": p.event.key, "match": m.id}}
        if pm.action == "new":
            key = schedule.add(p.team, p.tournament, m.date, m.opponent, m.time, club=club_ids.get(pm.club or ""))
            out.added.append(key)
        else:
            key = schedule.update(p.team, pm.key or "", date=m.date, time=m.time, opponent=m.opponent)
            out.updated.append(key)
        where, vm = schedule._load(p.team, key)
        vm.court = m.court or None
        vm.source = src
        vm.save(paths.match_json_path(p.team, *where))
    logger.info("import %s/%s: %d added, %d updated, %d clubs created", p.team, p.event.key,
                len(out.added), len(out.updated), len(out.clubs_created))
    return out
