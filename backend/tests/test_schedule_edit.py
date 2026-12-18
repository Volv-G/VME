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


# ---- colour and badge without picking a club --------------------------

import base64  # noqa: E402
import io  # noqa: E402

from PIL import Image  # noqa: E402

from app.library import clubs  # noqa: E402


def _png(color=(200, 0, 0)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (40, 40), color).save(buf, "PNG")
    return buf.getvalue()


def _badge_bytes(team, key):
    where, m = schedule._load(team, key)
    return (paths.match_dir(team, *where) / m.opponent_roster.team_logo_path).read_bytes()


def test_only_the_colour_changes():
    team, key = _scheduled()
    key = schedule.update(team, key, date=None, time=None, opponent=None, color="#ABCDEF")
    assert _opponent(team, key)[2:] == ("#abcdef", True)


def test_a_clubs_badge_without_its_name_or_colour():
    club = clubs.create(f"Badge Club {next(_n)}", colors=["#00ff00"])
    (clubs.club_dir(club.id) / "logo.png").write_bytes(_png((0, 200, 0)))
    clubs.set_logo(club.id, "logo.png")
    team, key = _scheduled("NW Jrs. 16 Select Blue")
    key = schedule.update(team, key, date=None, time=None, opponent=None, logo=f"club:{club.id}")
    name, roster_name, color, has_badge = _opponent(team, key)
    assert (name, color, has_badge) == ("NW Jrs. 16 Select Blue", COLOR, True)
    assert _badge_bytes(team, key) == _png((0, 200, 0))


def test_an_uploaded_picture_becomes_the_badge():
    team, key = _scheduled()
    data = base64.b64encode(_png((0, 0, 200))).decode()
    key = schedule.update(team, key, date=None, time=None, opponent=None, logo="upload", logo_data=data)
    assert _opponent(team, key)[2:] == (COLOR, True)
    img = Image.open(io.BytesIO(_badge_bytes(team, key)))
    assert img.format == "PNG" and img.convert("RGB").getpixel((5, 5)) == (0, 0, 200)


def test_an_upload_on_a_new_match():
    team = f"T{next(_n)}"
    paths.team_dir(team).mkdir(parents=True, exist_ok=True)
    data = base64.b64encode(_png()).decode()
    key = schedule.add(team, "Jamboree", "2026-12-21", "Prism", None, color="#fbdb20", logo="upload", logo_data=data)
    assert _opponent(team, key) == ("Prism", "Prism", "#fbdb20", True)


def test_not_a_picture_is_left_out_and_the_rest_goes_in():
    team, key = _scheduled()
    before = _badge_bytes(team, key)
    key = schedule.update(team, key, date=None, time="18:00", opponent=None, logo="upload",
                          logo_data=base64.b64encode(b"not an image").decode())
    where, m = schedule._load(team, key)
    assert m.start_time == "18:00"
    assert _badge_bytes(team, key) == before
