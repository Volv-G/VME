"""The thumbnail the site shows for a scheduled match (publish/site.py).

Runs against an empty, throwaway VME_DATA_DIR: nothing here reads or
writes the real media tree, and no match folder needs to exist (logos
then resolve to none and the badges are drawn as initials).
"""

import base64
import io
import os
import tempfile

os.environ["VME_DATA_DIR"] = tempfile.mkdtemp(prefix="vme-test-")

from PIL import Image  # noqa: E402

from app.domain.match import Match  # noqa: E402
from app.domain.roster import Roster  # noqa: E402
from app.publish import site  # noqa: E402

HOME = "#04a8fa"  # blue
AWAY = "#c0392b"  # red


def _thumb():
    m = Match(opponent="Eastlake JV", date="2026-12-20")
    m.opponent_roster = Roster(team_name="Eastlake JV", team_color=AWAY)
    roster = Roster(team_name="NW Jrs. 16 Grey", team_color=HOME)
    return site._match_thumb("NW_Jrs._16_Grey", "PSR_2026", "2026-12-20", "01_Eastlake_JV", m, roster)


def test_a_small_jpeg_for_the_card():
    out = _thumb()
    assert out is not None
    assert out["mime"] == "image/jpeg"
    img = Image.open(io.BytesIO(base64.b64decode(out["base64"])))
    assert img.format == "JPEG"
    assert img.size == site.THUMB_SIZE
    # Small enough to send with every publish.
    assert len(base64.b64decode(out["base64"])) < 120_000


def test_each_side_in_its_team_colour():
    img = Image.open(io.BytesIO(base64.b64decode(_thumb()["base64"]))).convert("RGB")
    w, h = img.size
    # Bottom corners: the home wedge on the left, the away one on the right.
    r, g, b = img.getpixel((8, h - 8))
    assert b > r, (r, g, b)
    r, g, b = img.getpixel((w - 8, h - 8))
    assert r > b, (r, g, b)


def test_a_failure_gives_no_thumbnail_rather_than_an_error(monkeypatch):
    def boom(spec):
        raise RuntimeError("no fonts")

    monkeypatch.setattr("app.render.thumbnail.build_thumbnail", boom)
    assert _thumb() is None
