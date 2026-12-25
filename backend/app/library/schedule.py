"""Matches on the schedule: added before they are played, with a start time.

A scheduled match is an ordinary match folder - `<Tournament>/<date>/<NN>_<opponent>/`
with a match.json - that has no footage and no events yet, plus
`Match.start_time`. Nothing else is needed: once the camera files land in
it, it is simply a match.

Three places can put a match on the schedule, and VME stays the one
that keeps it:

- VME itself (the new-match form takes a time).

Wherever it is added, a match can name a club (library/clubs.py): the
opponent then gets the club's colour - or the one picked - and badge.
- The site, by a coach or the admin, and the phone at the gym. Neither
  can reach this PC, so they leave a change with the site and VME
  fetches it on its next sync (publish/site_sync.py) and applies it
  here - `apply_edit` - then republishes, which is when everyone sees it.

Only a match that hasn't been played can be moved or taken off the
schedule from outside: one with footage or events is history, and a
stray tap on a phone must not touch it.
"""

from __future__ import annotations

import base64
import binascii

import datetime as dt
import logging
import re
from typing import Any, Optional

from ..domain.match import Match
from ..domain.tournament import Tournament
from . import clubs, paths, scanner

logger = logging.getLogger(__name__)

_TIME = re.compile(r"^(\d{1,2}):(\d{2})$")


def normalize_time(value: Optional[str]) -> Optional[str]:
    """"6:30" -> "06:30"; "" / None -> None; anything else is refused."""
    value = (value or "").strip()
    if not value:
        return None
    m = _TIME.match(value)
    if not m or int(m.group(1)) > 23 or int(m.group(2)) > 59:
        raise ValueError(f"Not a time of day (HH:MM): {value!r}")
    return f"{int(m.group(1)):02d}:{m.group(2)}"


def normalize_date(value: Optional[str]) -> str:
    value = (value or "").strip()
    try:
        return dt.date.fromisoformat(value).isoformat()
    except ValueError:
        raise ValueError(f"Not a date (YYYY-MM-DD): {value!r}") from None


def upcoming(team: str, *, today: Optional[dt.date] = None) -> list[dict[str, Any]]:
    """Matches not played yet, from today on, soonest first."""
    today = today or dt.date.today()
    out = []
    for d in paths.iter_tournament_dirs(team):
        info = scanner.load_tournament_info(team, d.name)
        name = info.resolve_full_name(d.name.replace("_", " "))
        for s in scanner.list_matches(team, d.name):
            if s.played or s.date < today.isoformat():
                continue
            out.append({
                "key": f"{d.name}/{s.date}/{s.name}",
                "tournament": d.name,
                "tournament_name": name,
                "date": s.date,
                "time": s.start_time,
                "index": s.match_index or None,
                "opponent": s.opponent or paths.parse_match_folder(s.name)[1].replace("_", " "),
            })
    out.sort(key=lambda m: (m["date"], m["time"] or "99:99", m["index"] or 0))
    return out


def find_tournament(team: str, typed: str) -> Optional[str]:
    """The existing tournament folder a typed name means - by folder or
    display name, ignoring case and spacing - or None. Creates nothing."""
    def key(s: str) -> str:
        return " ".join(s.replace("_", " ").casefold().split())

    typed = (typed or "").strip()
    for d in paths.iter_tournament_dirs(team):
        info = scanner.load_tournament_info(team, d.name)
        if key(typed) in {key(d.name), key(info.full_name or ""), key(info.abbreviation or "")}:
            return d.name
    return None


def _tournament(team: str, typed: str) -> str:
    """The tournament folder for a name typed on the site or the phone:
    an existing one when it matches by folder or display name (ignoring
    case and spacing), else a new folder that remembers the typed name."""
    typed = (typed or "").strip()
    if not typed:
        raise ValueError("Tournament is required")
    found = find_tournament(team, typed)
    if found:
        return found
    folder = paths.safe_segment(typed)
    scanner.create_tournament(team, folder)
    if folder != typed:
        Tournament(full_name=typed).save(paths.tournament_json_path(team, folder))
    return folder


def _load(team: str, key: str) -> tuple[tuple[str, str, str], Match]:
    parts = (key or "").split("/")
    if len(parts) != 3 or not all(parts):
        raise ValueError(f"Not a match key: {key!r}")
    path = paths.match_json_path(team, *parts)
    if not path.is_file():
        raise LookupError(f"No match {key}")
    return (parts[0], parts[1], parts[2]), Match.load(path)


def _played(team: str, where: tuple[str, str, str], m: Match) -> bool:
    return bool(m.events or m.clips or scanner.match_video(paths.match_dir(team, *where)))


def _club(typed: Optional[str]) -> Optional[clubs.Club]:
    """The club a change names, if VME has it. One deleted meanwhile
    costs the colour and badge, not the match."""
    club = clubs.find(typed)
    if typed and club is None:
        logger.warning("schedule: no club %r; the match goes on without it", typed)
    return club


def _dress(team: str, where: tuple[str, str, str], m: Match, club: Optional[clubs.Club], color: Optional[str]) -> None:
    if club is not None:
        clubs.dress(paths.match_dir(team, *where), m, club, color)
    elif color:
        m.opponent_roster.team_name = m.opponent_roster.team_name or m.opponent
        m.opponent_roster.team_color = clubs.normalize_color(color)


def _upload(logo: Optional[str], logo_data: Optional[str]) -> Optional[bytes]:
    """The uploaded badge as PNG bytes, checked before anything changes.
    One VME can't read is left out (logged), not the whole change: the
    day, time and opponent edited with it still go in."""
    if logo != "upload" or not logo_data:
        return None
    from . import logo_tools

    try:
        return logo_tools.png(logo_tools.load(base64.b64decode(logo_data, validate=True)))
    except (ValueError, binascii.Error, OSError) as exc:
        logger.warning("schedule: uploaded badge left out, not an image VME can read: %s", exc)
        return None


def _badge(team: str, where: tuple[str, str, str], m: Match, logo: Optional[str], upload: Optional[bytes]) -> None:
    """The opponent's badge on its own, after any club: `logo` is
    "club:<id>" (that club's badge, not its name or colour) or "upload"
    (`upload`: the picture, from _upload). Anything else: unchanged."""
    if not logo:
        return
    folder = paths.match_dir(team, *where)
    if logo.startswith("club:"):
        club = _club(logo[len("club:"):])
        if club is not None:
            clubs.copy_badge(folder, m, club)
    elif logo == "upload" and upload:
        clubs.put_badge(folder, m, upload)


def add(team: str, tournament: str, date: str, opponent: str, time: Optional[str],
        club: Optional[str] = None, color: Optional[str] = None,
        logo: Optional[str] = None, logo_data: Optional[str] = None) -> str:
    """Put a match on the schedule; returns its key. With a `club`, the
    opponent gets its colour (or `color`) and badge, and its name when
    none is typed."""
    picked = _club(club)
    upload = _upload(logo, logo_data)
    opponent = (opponent or "").strip() or (picked.name if picked else "")
    if not opponent:
        raise ValueError("Opponent is required")
    date = normalize_date(date)
    time = normalize_time(time)
    color = clubs.normalize_color(color)
    folder = _tournament(team, tournament)
    name, m = scanner.create_match(team, folder, date, opponent)
    m.start_time = time
    _dress(team, (folder, date, name), m, picked, color)
    _badge(team, (folder, date, name), m, logo, upload)
    m.save(paths.match_json_path(team, folder, date, name))
    return f"{folder}/{date}/{name}"


def update(team: str, key: str, *, date: Optional[str], time: Optional[str], opponent: Optional[str],
           club: Optional[str] = None, color: Optional[str] = None,
           logo: Optional[str] = None, logo_data: Optional[str] = None) -> str:
    """Change an unplayed match's day, time or opponent - or its club or
    colour; returns its key (a new day or opponent means a new folder,
    so a new key)."""
    where, m = _load(team, key)
    if _played(team, where, m):
        raise ValueError(f"{key} has been played; change it in VME")
    picked = _club(club)
    upload = _upload(logo, logo_data)
    color = clubs.normalize_color(color)
    new_date = normalize_date(date) if date else where[1]
    new_opponent = (opponent or "").strip() or m.opponent
    if new_date != where[1] or new_opponent != m.opponent:
        # Recreate rather than rename: the folder name carries the date
        # and the opponent, and create_match picks a free match number
        # on the new day. The opponent's roster, colour and badge always
        # come along - renamed or not, it is the same match, and an edit
        # that only fixes the name ("NW Jrs." -> "NW Jrs. 15 Select Black")
        # must not blank them. A club picked with it re-dresses it below.
        new_name, fresh = scanner.create_match(
            team, where[0], new_date, new_opponent, opponent_from=where,
        )
        if new_opponent != m.opponent and fresh.opponent_roster.team_name in ("", None, m.opponent):
            fresh.opponent_roster.team_name = new_opponent
        fresh.start_time = normalize_time(time)
        new_where = (where[0], new_date, new_name)
        _dress(team, new_where, fresh, picked, color)
        _badge(team, new_where, fresh, logo, upload)
        fresh.save(paths.match_json_path(team, *new_where))
        scanner.delete_match(team, *where)
        return f"{where[0]}/{new_date}/{new_name}"
    m.start_time = normalize_time(time)
    _dress(team, where, m, picked, color)
    _badge(team, where, m, logo, upload)
    m.save(paths.match_json_path(team, *where))
    return key


def remove(team: str, key: str) -> None:
    """Take an unplayed match off the schedule."""
    where, m = _load(team, key)
    if _played(team, where, m):
        raise ValueError(f"{key} has been played; it can't be taken off the schedule")
    scanner.delete_match(team, *where)


def apply_edit(edit: dict) -> bool:
    """Apply one change left on the site. True = done, or never can be
    (the site may forget it); False = try again on the next sync."""
    team = str(edit.get("team") or "")
    if team not in {t.name for t in scanner.list_teams()}:
        logger.warning("schedule change for unknown team %r dropped", team)
        return True
    action = edit.get("action")
    try:
        if action == "add":
            key = add(team, edit.get("tournament") or "", edit.get("date") or "",
                      edit.get("opponent") or "", edit.get("time"),
                      club=edit.get("club"), color=edit.get("color"),
                      logo=edit.get("logo"), logo_data=edit.get("logo_data"))
        elif action == "update":
            key = update(team, edit.get("key") or "", date=edit.get("date"),
                         time=edit.get("time"), opponent=edit.get("opponent"),
                         club=edit.get("club"), color=edit.get("color"),
                         logo=edit.get("logo"), logo_data=edit.get("logo_data"))
        elif action == "delete":
            remove(team, edit.get("key") or "")
            key = edit.get("key")
        else:
            logger.warning("schedule change with unknown action %r dropped", action)
            return True
    except (ValueError, LookupError, scanner.MatchHasClips) as exc:
        logger.warning("schedule change %s for %s dropped: %s", action, team, exc)
        return True
    logger.info("schedule: %s %s/%s (by %s)", action, team, key, edit.get("submitted_by", "?"))
    return True
