"""Publish what families may see to Courtside VB, the public site (`courtside/`).

VME stays the source of truth and the site holds a copy: this builds the
documents described in `courtside/shared/docs.ts` - teams, each team's season,
each match - and replaces the site's copy in one request. Nothing on the
internet ever calls into VME; the site works with this PC switched off.

What goes out, and what deliberately does not:

- Players by short name ("Kate G") with their photo shrunk to a
  thumbnail. The full name goes only into `private/<team>`, which the
  site hands to nobody but those allowed to edit that player.
- Scores, set by set, and the same per-player stats VME shows.
- Videos that are on YouTube and not private - a private video would
  only show an error to everyone but the channel owner - and, for what
  VME put on OneDrive instead (reels), anonymous OneDrive
  links: a player to embed and a link to OneDrive's page. The site shows
  a reel only to the player's family, the coaches and the admin.
- No footage or files: the site embeds YouTube and OneDrive.

Configured by `<data dir>/site.json`: `{"url": ..., "token": ...}`, plus
optionally `"teams": [...]` to publish only some teams. VME adds
`"phone_token"` the first time the streaming app asks for it
(`phone_token`); the site is sent only its hash.
"""

from __future__ import annotations

import base64
import datetime as dt
import hashlib
import io
import json
import secrets
import logging
import threading
import time
from pathlib import Path
from typing import Any, Optional

import requests

from ..config import DATA_DIR, MEDIA_ROOT
from ..domain.match import Match
from ..domain.roster import Roster
from ..domain.stats import Stats
from ..library import clubs, paths, scanner, schedule
from . import site_images, site_video

logger = logging.getLogger(__name__)

PHOTO_PX = 256
LOGO_PX = 160
# A scheduled match's thumbnail (see _match_thumb): half of YouTube's
# 1280x720, plenty for a card on a phone.
THUMB_SIZE = (640, 360)


def _config_path() -> Path:
    return (DATA_DIR or MEDIA_ROOT.parent) / "site.json"


def load_config() -> Optional[dict]:
    try:
        cfg = json.loads(_config_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return cfg if cfg.get("url") and cfg.get("token") else None


_config_lock = threading.Lock()


def phone_token(cfg: dict) -> str:
    """The streaming app's token for the site, made on first use and kept
    in site.json. Separate from the publish token, and the site lets it do
    only the phone's few things (courtside/server/phone.ts): a lost phone
    can't rewrite the site."""
    with _config_lock:
        if cfg.get("phone_token"):
            return cfg["phone_token"]
        path = _config_path()
        stored = json.loads(path.read_text(encoding="utf-8"))
        if not stored.get("phone_token"):
            stored["phone_token"] = secrets.token_urlsafe(32)
            path.write_text(json.dumps(stored, indent=2), encoding="utf-8")
        cfg["phone_token"] = stored["phone_token"]
        return cfg["phone_token"]


def _short_name(p) -> str:
    """"Kate G": the roster's short name, else first name + initial."""
    if getattr(p, "short_name", None):
        return p.short_name
    parts = (p.name or "").split()
    if len(parts) >= 2:
        return f"{parts[0]} {parts[-1][0]}"
    return p.name or ""


def _image(path: Optional[str | Path], px: int, *, crop: bool) -> Optional[dict]:
    """A file shrunk to `px` and re-encoded, as a publishable image."""
    if not path:
        return None
    try:
        from PIL import Image

        with Image.open(path) as im:
            if crop:
                # A square face crop, biased upward like the thumbnails.
                w, h = im.size
                side = min(w, h)
                top = max(0, int((h - side) * 0.22))
                im = im.crop(((w - side) // 2, top, (w - side) // 2 + side, top + side))
            im.thumbnail((px, px))
            buf = io.BytesIO()
            if crop:
                im.convert("RGB").save(buf, "JPEG", quality=85)
                mime = "image/jpeg"
            else:
                # Logos keep their transparency.
                im.convert("RGBA").save(buf, "PNG", optimize=True)
                mime = "image/png"
        return {"mime": mime, "base64": base64.b64encode(buf.getvalue()).decode("ascii")}
    except Exception:
        logger.warning("site publish: could not read image %s", path, exc_info=True)
        return None


def versioned_key(key: str, img: dict) -> str:
    """`key` with a fingerprint of the image appended (`.../v<10 hex>`).

    The site lets browsers keep an image for an hour, by address. With
    the content in the address a changed image - a thumbnail redrawn
    with the opponent's badge, a new photo - is a new address and shows
    at the next refresh, while an unchanged one still comes from cache.
    Every publish replaces all `img/` keys, so old versions don't pile up.
    """
    digest = hashlib.sha256(img["base64"].encode("ascii")).hexdigest()[:10]
    return f"{key}/v{digest}"


def _match_thumb(team: str, tournament: str, date: str, match: str, m: Match, roster: Roster) -> Optional[dict]:
    """A scheduled match's thumbnail, as a publishable JPEG.

    The same picture its stream and its upload get: render_job's
    branding and caption drawn by render/thumbnail.py, flat (there is no
    footage yet) and never with a score. None if anything fails - a
    missing thumbnail must not stop a publish.
    """
    try:
        from PIL import Image

        from ..jobs.render_job import _branding, _thumbnail_caption
        from ..render.thumbnail import ThumbnailSpec, build_thumbnail

        home, away = _branding(team, tournament, date, match, m, roster)
        img = build_thumbnail(ThumbnailSpec(
            home_name=home.name,
            away_name=away.name,
            home_color=home.color,
            away_color=away.color,
            home_logo=home.logo_path,
            away_logo=away.logo_path,
            caption=_thumbnail_caption(team, tournament, date, match, m, roster),
        ))
        img = img.resize(THUMB_SIZE, Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        img.save(buf, "JPEG", quality=82, optimize=True)
        return {"mime": "image/jpeg", "base64": base64.b64encode(buf.getvalue()).decode("ascii")}
    except Exception:
        logger.warning("site publish: no thumbnail for %s/%s/%s/%s", team, tournament, date, match, exc_info=True)
        return None


def _watermark(path: Optional[str | Path]) -> Optional[dict]:
    """The crest as the faint page background (site_images.watermark), PNG."""
    if not path:
        return None
    try:
        im = site_images.watermark(path)
        if im is None:
            return None
        buf = io.BytesIO()
        im.save(buf, "PNG", optimize=True)
        return {"mime": "image/png", "base64": base64.b64encode(buf.getvalue()).decode("ascii")}
    except Exception:
        logger.warning("site publish: could not make a background from %s", path, exc_info=True)
        return None


def _stats_out(stats: Stats, names: dict[int, str]) -> dict:
    from ..api.stats import _out

    out = _out(Roster(), stats).model_dump()
    for line in out["players"]:
        line["name"] = names.get(line["number"], "") or f"#{line['number']}"
    out["total"]["name"] = "Team"
    return out


def _final_state(m: Match):
    state = None
    for e in m.events:
        if e.state is not None:
            state = e.state
    return state or m.initial_state()


def _onedrive_links(render: Path) -> Optional[dict]:
    """Anonymous links for a file VME put on OneDrive: `embed` (a player
    for the site's frame; personal OneDrive only) and `view` (OneDrive's
    page). Made once and remembered in the file's `.onedrive.json`, so a
    publish only calls Microsoft for files it hasn't linked before."""
    from ..upload import onedrive

    od = scanner.load_onedrive_sidecar(render)
    if not od or not od.get("item_id"):
        return None
    cached = od.get("site_links")
    if isinstance(cached, dict) and (cached.get("embed") or cached.get("view")):
        return cached
    view = od.get("share_url") or onedrive.create_share_link(od["item_id"])
    embed = onedrive.create_share_link(od["item_id"], link_type="embed")
    if not view and not embed:
        return None
    links = {"embed": embed, "view": view}
    od["site_links"] = links
    try:
        paths.onedrive_sidecar_path(render).write_text(json.dumps(od, indent=2), encoding="utf-8")
    except OSError:
        logger.warning("site publish: could not remember links for %s", render)
    return links


def _link_onedrive(pending: list[tuple[dict, Path]]) -> None:
    """Fill OneDrive links into videos, a few files at a time (the first
    publish after this feature links every reel at once)."""
    from concurrent.futures import ThreadPoolExecutor

    with ThreadPoolExecutor(max_workers=8) as pool:
        for (v, _), links in zip(pending, pool.map(lambda item: _onedrive_links(item[1]), pending)):
            if links:
                v["onedrive_embed"] = links.get("embed")
                v["onedrive_url"] = links.get("view")


def _videos(team: str, web: Optional["site_video.TeamCopies"] = None) -> dict[str, list[dict]]:
    """`<tournament>/<date>/<match>` -> the match's videos: on YouTube
    when there (and not private), else on OneDrive when VME put it there.
    Reels on OneDrive also get their web copy on the site, once `web`
    reports it uploaded (see site_video)."""
    out: dict[str, list[dict]] = {}
    pending: list[tuple[dict, Path]] = []
    for r in scanner.list_team_full_renders(team):
        v: dict[str, Any] = {"kind": r.kind or "full"}
        render = paths.match_dir(team, r.tournament, r.date, r.match) / "renders" / r.filename
        if r.youtube_video_id and (r.youtube_privacy_status or "") != "private":
            v["youtube_id"] = r.youtube_video_id
        elif r.onedrive_item_id:
            pending.append((v, render))
        else:
            continue
        if r.kind == "reel":
            parts = Path(r.filename).parts
            jersey = paths.parse_player_folder(parts[2])[0] if len(parts) > 2 else None
            v["player_number"] = jersey
            v["player_label"] = r.player_label or ""
            if web is not None and "youtube_id" not in v:
                web.attach(v, jersey, render)
        out.setdefault(f"{r.tournament}/{r.date}/{r.match}", []).append(v)
    _link_onedrive(pending)
    order = {"full": 0, "condensed": 1, "reel": 2}
    for key, vids in list(out.items()):
        vids[:] = [v for v in vids if v.get("youtube_id") or v.get("onedrive_url") or v.get("onedrive_embed")]
        vids.sort(key=lambda v: (order.get(v["kind"], 3), v.get("player_number") or 0))
        if not vids:
            del out[key]
    return out


def build(team: str, web: Optional["site_video.TeamCopies"] = None) -> tuple[dict, list[dict], list[dict]]:
    """(team doc, docs, images) for one team. Docs include the team doc."""
    from ..api.stats import _add_match
    from ..jobs.render_job import _resolve_logo, _resolve_player_photo

    roster = scanner.load_team_roster(team)
    names = {p.number: _short_name(p) for p in roster.players}
    now = int(time.time())
    images: list[dict] = []
    docs: list[dict] = []

    def add_image(key: str, img: Optional[dict]) -> Optional[str]:
        if img is None:
            return None
        key = versioned_key(key, img)
        images.append({"key": key, **img})
        return key

    team_name = roster.team_name or team.replace("_", " ")
    color = roster.team_color or "#2d8a4e"
    logo_path = _resolve_logo(paths.team_dir(team), roster.team_logo_path, paths.TEAM_LOGO_STEM)
    logo = add_image(f"img/{team}/logo", _image(logo_path, LOGO_PX, crop=False))
    watermark = add_image(f"img/{team}/watermark", _watermark(logo_path))
    players = [
        {
            "number": p.number,
            "name": names[p.number],
            "photo": add_image(
                f"img/{team}/player/{p.number}",
                _image(_resolve_player_photo(team, roster, p.number), PHOTO_PX, crop=True),
            ),
        }
        for p in sorted(roster.players, key=lambda p: p.number)
    ]

    videos = _videos(team, web)
    season = Stats()
    tournaments = []
    tournament_names = []
    # Match key -> the opponent's badge and colour, for `upcoming`.
    opponents: dict[str, dict] = {}
    today = dt.date.today().isoformat()
    for d in paths.iter_tournament_dirs(team):
        info = scanner.load_tournament_info(team, d.name)
        t_name = info.full_name or info.abbreviation or d.name.replace("_", " ")
        tournament_names.append({"slug": d.name, "name": t_name})
        matches = []
        for s in scanner.list_matches(team, d.name):
            if not s.has_match_json:
                continue
            path = paths.match_json_path(team, d.name, s.date, s.name)
            try:
                m = Match.load(path)
            except Exception as exc:
                logger.warning("site publish: skipping %s: %s", path, exc)
                continue
            state = _final_state(m)
            one = Stats()
            _add_match(one, path, roster)
            if s.played:
                season.add(one)
            key = f"{d.name}/{s.date}/{s.name}"
            result = None
            if state.game_ended and state.home_sets != state.away_sets:
                result = "W" if state.home_sets > state.away_sets else "L"
            folder = paths.match_dir(team, d.name, s.date, s.name)
            summary = {
                "key": key,
                "date": s.date,
                "index": s.match_index or None,
                "opponent": m.opponent_roster.team_name or s.opponent,
                "opponent_logo": add_image(
                    f"img/{team}/opponent/{key}",
                    _image(
                        _resolve_logo(folder, m.opponent_roster.team_logo_path, paths.OPPONENT_LOGO_STEM),
                        LOGO_PX,
                        crop=False,
                    ),
                ),
                "sets": [list(x) for x in state.set_scores],
                "home_sets": state.home_sets,
                "away_sets": state.away_sets,
                "result": result,
                "videos": videos.get(key, []),
                "time": s.start_time,
                "played": s.played,
                # Tagged in VME: its score stands. Until then the site may
                # show the score the phone kept (courtside/server/schedule.ts).
                "scored": bool(m.events),
            }
            upcoming = not s.played and s.date >= today
            if upcoming:
                # What the match will look like on YouTube, for its card.
                summary["thumb"] = add_image(
                    f"img/{team}/thumb/{key}", _match_thumb(team, d.name, s.date, s.name, m, roster)
                )
            opponents[key] = {
                "opponent_logo": summary["opponent_logo"],
                "opponent_color": m.opponent_roster.team_color or None,
                "thumb": summary.get("thumb"),
            }
            # Not played yet and still to come: listed under `upcoming`
            # instead (its doc still goes out, for a live link to land on).
            if s.played or s.date < today:
                matches.append(summary)
            docs.append({
                "key": f"match/{team}/{key}",
                "json": {
                    **summary,
                    "team": team,
                    "team_name": team_name,
                    "team_color": color,
                    "team_logo": logo,
                    "team_watermark": watermark,
                    "tournament": d.name,
                    "tournament_name": t_name,
                    "stats": _stats_out(one, names),
                    "published_at": now,
                },
            })
        if matches:
            tournaments.append({"slug": d.name, "name": t_name, "matches": matches})
    # Latest tournament first; matches inside stay in playing order.
    tournaments.sort(key=lambda t: max(m["date"] for m in t["matches"]), reverse=True)

    team_doc = {
        "slug": team,
        "name": team_name,
        "color": color,
        "logo": logo,
        "watermark": watermark,
        "players": players,
        "stats": _stats_out(season, names),
        "tournaments": tournaments,
        "upcoming": [{**u, **opponents.get(u["key"], {})} for u in schedule.upcoming(team)],
        "tournament_names": tournament_names,
        "published_at": now,
    }
    docs.append({"key": f"team/{team}", "json": team_doc})
    # Full names for the site's edit form. The site serves this only to
    # whoever may edit that player (a parent who claimed them, the admin),
    # never as a page.
    docs.append({
        "key": f"private/{team}",
        "json": {
            "players": {
                str(p.number): {"name": p.name or "", "short_name": p.short_name or ""}
                for p in roster.players
            }
        },
    })
    return team_doc, docs, images


def build_clubs() -> tuple[dict, list[dict]]:
    """(clubs doc, images): the clubs to pick from when a match is added
    on the site, each badge as `club/<id>`."""
    out, images = [], []
    for c in clubs.list_clubs():
        img = _image(clubs.logo_file(c), LOGO_PX, crop=False)
        if img is not None:
            images.append({"key": f"club/{c.id}", **img})
        out.append({"id": c.id, "name": c.name, "colors": c.colors, "logo": f"club/{c.id}" if img else None})
    return {"clubs": out, "published_at": int(time.time())}, images


def publish(teams: Optional[list[str]] = None, *, upload_in_background: bool = True) -> dict:
    """Replace everything on the site with the current state of `teams`
    (default: the config's list, else every team). Returns counts."""
    cfg = load_config()
    if cfg is None:
        raise RuntimeError(f"Site publishing is not configured ({_config_path()} missing).")
    teams = teams or cfg.get("teams") or [t.name for t in scanner.list_teams()]
    docs: list[dict] = []
    images: list[dict] = []
    listing = []
    copies = []
    for team in teams:
        web = site_video.TeamCopies(team, cfg)
        copies.append(web)
        team_doc, team_docs, team_images = build(team, web)
        docs += team_docs
        images += team_images
        listing.append({k: team_doc[k] for k in ("slug", "name", "color", "logo")})
    docs.append({"key": "teams", "json": {"teams": listing, "published_at": int(time.time())}})
    club_doc, club_images = build_clubs()
    docs.append({"key": "clubs", "json": club_doc})
    images += club_images
    body = {
        # Everything is replaced in one transaction, so a match deleted in
        # VME disappears from the site instead of lingering.
        "replace_prefixes": ["team/", "match/", "img/", "private/", "club/"],
        "docs": docs,
        "images": images,
    }
    if cfg.get("phone_token"):
        body["phone_token_sha256"] = hashlib.sha256(cfg["phone_token"].encode()).hexdigest()
    r = requests.post(
        cfg["url"].rstrip("/") + "/api/publish",
        json=body,
        headers={"Authorization": f"Bearer {cfg['token']}"},
        timeout=120,
    )
    if r.status_code != 200:
        raise RuntimeError(f"Site refused the publish: {r.status_code} {r.text[:300]}")
    logger.info("site publish: %d docs, %d images for %s", len(docs), len(images), ", ".join(teams))
    # Only now that the docs no longer point at them: drop stale reel
    # copies, then make the missing ones (which republishes when done).
    missing = []
    for web in copies:
        try:
            web.prune()
        except requests.RequestException:
            logger.warning("site videos: pruning %s failed", web.team, exc_info=True)
        missing += web.missing()
    if missing and upload_in_background:
        site_video.UPLOADER.enqueue(cfg, missing)
    return {"teams": teams, "docs": len(docs), "images": len(images), "url": cfg["url"], "videos_missing": len(missing)}


_timer_lock = threading.Lock()
_timer: Optional[threading.Timer] = None


def publish_soon(delay: float = 60.0) -> None:
    """Publish once things settle: a match day finishes a dozen uploads in
    a row, and one publish after the last is all the site needs."""
    global _timer
    if load_config() is None:
        return

    def run() -> None:
        try:
            publish()
        except Exception:
            logger.warning("site publish failed", exc_info=True)

    with _timer_lock:
        if _timer is not None:
            _timer.cancel()
        _timer = threading.Timer(delay, run)
        _timer.daemon = True
        _timer.start()
