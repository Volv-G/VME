"""Importing an event's schedule into VME (library/aes_import.py):
preview, then apply; importing again updates instead of duplicating."""

import itertools

from app.library import aes_import, clubs, paths, schedule
from app.library.aes_import import Event, EventMatch

_n = itertools.count()
EVENT = Event(key="PTAwMDAwNDgwMTM90", name="NWJRS Jamboree")


def _team():
    team = f"Imp{next(_n)}"
    paths.team_dir(team).mkdir(parents=True, exist_ok=True)
    return team


def _matches(**changes):
    base = [
        EventMatch("m1", "2026-12-20", "15:30", "Court 3", "NW Juniors 15 Select Black", "NW Juniors", "Pool A"),
        EventMatch("m2", "2026-12-20", "17:30", "Court 3", "Rain City 16 Red", "Rain City", "Pool A"),
    ]
    for m in base:
        for k, v in changes.get(m.id, {}).items():
            setattr(m, k, v)
    return base


def _club(name):
    return clubs.find(name) or clubs.create(name, colors=["#04a8fa"])


def test_preview_writes_nothing():
    team = _team()
    p = aes_import.plan(team, EVENT, _matches())
    assert [pm.action for pm in p.matches] == ["new", "new"]
    assert not p.tournament_exists and p.tournament == "NWJRS Jamboree"
    assert list(paths.iter_tournament_dirs(team)) == []


def test_clubs_are_matched_to_the_most_similar_one():
    _club("NW Jrs.")
    p = aes_import.plan(_team(), EVENT, _matches())
    by = {c.name: c for c in p.clubs}
    assert by["NW Juniors"].club_name == "NW Jrs."
    assert by["Rain City"].club_id is None


def test_apply_adds_matches_with_court_source_and_club():
    nw = _club("NW Jrs.")
    team = _team()
    out = aes_import.apply(aes_import.plan(team, EVENT, _matches()))
    assert len(out.added) == 2
    where, m = schedule._load(team, out.added[0])
    assert (m.opponent, m.start_time, m.court) == ("NW Juniors 15 Select Black", "15:30", "Court 3")
    assert m.source == {"aes": {"event": EVENT.key, "match": "m1"}}
    assert m.opponent_roster.team_color == nw.colors[0]


def test_importing_again_changes_nothing():
    team = _team()
    aes_import.apply(aes_import.plan(team, EVENT, _matches()))
    p = aes_import.plan(team, EVENT, _matches())
    assert [pm.action for pm in p.matches] == ["same", "same"]
    assert p.tournament_exists
    assert aes_import.apply(p).added == []


def test_a_moved_match_is_updated_in_place():
    team = _team()
    aes_import.apply(aes_import.plan(team, EVENT, _matches()))
    p = aes_import.plan(team, EVENT, _matches(m2={"time": "18:00", "court": "Court 5"}))
    m2 = next(pm for pm in p.matches if pm.match.id == "m2")
    assert (m2.action, m2.changes) == ("update", ["time", "court"])
    out = aes_import.apply(p)
    _, m = schedule._load(team, out.updated[0])
    assert (m.start_time, m.court) == ("18:00", "Court 5")
    # Still one match per event match.
    assert len(aes_import._imported(team, EVENT.key)) == 2


def test_a_played_match_is_left_alone(monkeypatch):
    team = _team()
    out = aes_import.apply(aes_import.plan(team, EVENT, _matches()))
    played = tuple(out.added[0].split("/"))
    monkeypatch.setattr(schedule, "_played", lambda t, where, m: tuple(where) == played)
    p = aes_import.plan(team, EVENT, _matches(m1={"time": "16:00"}))
    assert [pm.action for pm in p.matches] == ["played", "same"]
    assert aes_import.apply(p).updated == []


def test_ticked_new_club_is_created_and_skipped_matches_are_not_added():
    team = _team()
    p = aes_import.plan(team, EVENT, _matches())
    out = aes_import.apply(p, club_choice={"Rain City": "new"}, skip={"m1"})
    assert len(out.added) == 1 and len(out.clubs_created) == 1
    created = clubs.find("Rain City")
    assert created is not None and created.hint == "volleyball"


def test_a_new_club_nobody_imports_is_not_created():
    # Ticked "new", but its only match is skipped: no club for nothing.
    team = _team()
    p = aes_import.plan(team, EVENT, _matches())
    out = aes_import.apply(p, club_choice={"Rain City": "new"}, skip={"m2"})
    assert out.clubs_created == []
    assert len(out.added) == 1


def _again(team, **changes):
    """Import, then plan the event again with `changes` and apply it."""
    aes_import.apply(aes_import.plan(team, EVENT, _matches()))
    p = aes_import.plan(team, EVENT, _matches(**changes))
    m1 = next(pm for pm in p.matches if pm.match.id == "m1")
    return p, m1, aes_import.apply(p)


def test_a_moved_day_moves_the_folder_and_keeps_court_and_source():
    team = _team()
    p, m1, out = _again(team, m1={"date": "2026-12-21"})
    assert (m1.action, m1.changes) == ("update", ["day"])
    new = out.updated[0]
    assert new.split("/")[1] == "2026-12-21"
    assert not paths.match_json_path(team, *m1.key.split("/")).exists()
    _, m = schedule._load(team, new)
    assert m.court == "Court 3" and m.source == {"aes": {"event": EVENT.key, "match": "m1"}}
    assert [pm.action for pm in aes_import.plan(team, EVENT, _matches(m1={"date": "2026-12-21"})).matches] == ["same", "same"]
    assert len(aes_import._imported(team, EVENT.key)) == 2


def test_a_renamed_opponent_moves_the_folder_and_the_roster_follows():
    team = _team()
    p, m1, out = _again(team, m2={"opponent": "Rain City 16 Black"})
    m2 = next(pm for pm in p.matches if pm.match.id == "m2")
    assert (m2.action, m2.changes) == ("update", ["opponent"])
    assert not paths.match_json_path(team, *m2.key.split("/")).exists()
    _, m = schedule._load(team, out.updated[0])
    assert m.opponent == "Rain City 16 Black" and m.opponent_roster.team_name == "Rain City 16 Black"
    assert m.court == "Court 3" and m.source["aes"]["match"] == "m2"
    again = aes_import.plan(team, EVENT, _matches(m2={"opponent": "Rain City 16 Black"}))
    assert [pm.action for pm in again.matches] == ["same", "same"]


def test_moved_and_renamed_together_keeps_court_and_source():
    team = _team()
    ch = {"date": "2026-12-22", "opponent": "NW Juniors 15 Black", "court": "Court 9"}
    p, m1, out = _again(team, m1=ch)
    assert set(m1.changes) == {"day", "opponent", "court"}
    _, m = schedule._load(team, out.updated[0])
    assert m.court == "Court 9" and m.source["aes"]["match"] == "m1"
    assert len(aes_import._imported(team, EVENT.key)) == 2
