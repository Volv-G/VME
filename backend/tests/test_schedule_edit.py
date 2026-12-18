"""Editing a scheduled match keeps the opponent's colour and badge
(library/schedule.py update): a time, a new day, or a corrected name."""

import itertools

from app.library import paths, schedule

COLOR = "#123456"
_n = itertools.count()


def _scheduled(opponent="NW Jrs."):
    """A team with one scheduled match whose opponent has a colour and a
    badge, as a club picked on the site gives it."""
    team = f"T{next(_n)}"
    paths.team_dir(team).mkdir(parents=True, exist_ok=True)
    key = schedule.add(team, "Jamboree", "2026-12-20", opponent, "15:30", color=COLOR)
    where, m = schedule._load(team, key)
    folder = paths.match_dir(team, *where)
    (folder / f"{paths.OPPONENT_LOGO_STEM}.png").write_bytes(b"\x89PNG badge")
    m.opponent_roster.team_logo_path = f"{paths.OPPONENT_LOGO_STEM}.png"
    m.save(paths.match_json_path(team, *where))
    return team, key


def _opponent(team, key):
    where, m = schedule._load(team, key)
    folder = paths.match_dir(team, *where)
    logo = m.opponent_roster.team_logo_path
    has_badge = bool(logo) and (folder / logo).is_file()
    return m.opponent, m.opponent_roster.team_name, m.opponent_roster.team_color, has_badge


def test_a_new_time_keeps_them():
    team, key = _scheduled()
    key = schedule.update(team, key, date=None, time="17:30", opponent=None)
    assert _opponent(team, key)[2:] == (COLOR, True)


def test_a_new_day_keeps_them():
    team, key = _scheduled()
    key = schedule.update(team, key, date="2026-12-21", time=None, opponent=None)
    assert key.split("/")[1] == "2026-12-21"
    assert _opponent(team, key)[2:] == (COLOR, True)


def test_a_corrected_name_keeps_them_and_takes_the_name():
    team, key = _scheduled("NW Jrs.")
    key = schedule.update(team, key, date=None, time=None, opponent="NW Jrs. 15 Select Black")
    assert _opponent(team, key) == ("NW Jrs. 15 Select Black", "NW Jrs. 15 Select Black", COLOR, True)


def test_the_old_folder_is_gone_after_a_rename():
    team, key = _scheduled("NW Jrs.")
    old = paths.match_dir(team, *key.split("/"))
    schedule.update(team, key, date=None, time=None, opponent="NW Jrs. 16 Select Blue")
    assert not old.exists()
