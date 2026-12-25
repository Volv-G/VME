"""Scan the media library and reconcile with `match.json` sidecars."""

from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path

import hashlib
import json
import shutil

from ..config import MEDIA_ROOT, VIDEO_EXTENSIONS
from ..domain.match import Clip, Match, new_clip_id
from ..domain.roster import Roster
from ..domain.tournament import Tournament
from . import paths
from .probe import probe

logger = logging.getLogger(__name__)


@dataclass
class TeamSummary:
    name: str
    has_roster: bool
    tournament_count: int


@dataclass
class TournamentSummary:
    team: str
    name: str
    match_count: int


@dataclass
class FullRenderInfo:
    """One shareable render visible at the team-dashboard level.

    Two kinds qualify (see `kind`):

    * `"full"` - a render at the top level of a match's `renders/`
      directory. Preview renders also live there, so they're filtered
      out by their `preview_` filename prefix (see render_job.py).
    * `"condensed"` - a top-level render too, but only the plays (see
      `render/condensed.py`). Same product as `"full"` in every way
      that matters here (uploadable, thumbnailed, publishable); the
      separate kind exists so the UI can label it, because "22 minutes"
      and "66 minutes" of the same match otherwise look like a mistake.
    * `"reel"` - a player reel from `renders/reels/<team>/<player>/`.
      One file per player, so the list stays short and each is worth
      uploading on its own.

    The nested `highlights/` and `focused/` subtrees are deliberately
    excluded: those are per-play batch outputs (dozens per match) and
    the team page would drown in them - reels exist precisely so that
    material can be shared as one video per player.
    """

    team: str
    tournament: str
    date: str
    match: str
    # Path inside the match's renders/ dir. A leaf filename for full
    # renders; a relative path (`reels/<team>/<player>/<file>`) for reels.
    filename: str
    size_bytes: int
    created_at: float
    opponent: str = ""
    match_index: int | None = None
    # Populated from the `.onedrive.json` sidecar. `share_url` is the
    # anonymous link when the drive allowed one; `web_url` is the
    # signed-in fallback, which is all a Business tenant may permit.
    onedrive_item_id: str | None = None
    onedrive_uploaded_at: float | None = None
    onedrive_url: str | None = None
    # Whether OneDrive took the custom thumbnail. Separate from
    # `thumbnail_synced`, which only ever means YouTube: a row needs to
    # ask its own host, or a OneDrive upload looks like a YouTube push
    # that never landed.
    onedrive_thumbnail_set: bool = False
    # Where a *future* upload of this file would go, from the team's
    # config and the file's kind. Drives the button label, so the
    # operator is told what the button will actually do rather than
    # finding out afterwards.
    upload_destination: str = "youtube"
    # Populated from the `.youtube.json` sidecar if a successful upload
    # has been recorded for this file. None when no upload exists.
    youtube_video_id: str | None = None
    youtube_uploaded_at: float | None = None
    # The privacyStatus YouTube actually applied to the upload. Read
    # from the sidecar (the upload job records both requested and
    # actual; we surface the actual one because that's what the video
    # is set to right now). Lets the UI flag downgrades caused by
    # Google Cloud Console "Testing" mode.
    youtube_privacy_status: str | None = None
    youtube_requested_privacy_status: str | None = None
    # "full", "condensed" or "reel". Drives how the row is labelled.
    kind: str = "full"
    # For reels: the player the reel belongs to, formatted for display
    # ("#8 Kate G"). Empty for full renders.
    player_label: str = ""
    # Whether a generated `<file>.thumbnail.jpg` sidecar exists, so the
    # UI knows to show a preview instead of an empty box.
    has_thumbnail: bool = False
    # Whether that image is the one YouTube is actually serving. False
    # when the last `thumbnails.set` was refused (unverified channel,
    # rate limit) - the local file exists but the published video still
    # shows something else, and the UI must not imply otherwise.
    thumbnail_synced: bool = False
    # How many times the background sync worker has been refused for
    # this file. Surfaced so the UI can say "queued for retry" while
    # retries remain and "refused" once the worker has given up -
    # otherwise a permanently-rejected thumbnail looks identical to one
    # that's about to be pushed.
    thumbnail_attempts: int = 0


@dataclass
class MatchSummary:
    team: str
    tournament: str
    # Date folder under the tournament (also the canonical date string for
    # display). The match identity is (team, tournament, date, name).
    date: str
    # Match folder name (URL identifier). Conventionally `<NN>_<opponent>`.
    name: str
    # 1-based match order on that date, parsed from the folder name prefix.
    # Null for legacy folders without a numeric prefix.
    match_index: int | None
    opponent: str
    clip_count: int
    has_match_json: bool
    has_video: bool
    # Scheduled start, "HH:MM" local (Match.start_time).
    start_time: str | None = None
    # Has footage or tagged events: False for a match that is only on
    # the schedule so far.
    played: bool = False


@dataclass
class OpponentSummary:
    """An opponent the team has played, as its best-kept match left it.

    `tournament` / `date` / `match` address that match, which is where
    a new match copies the opponent from - roster, colour and badge.
    """

    name: str
    team_color: str | None
    has_logo: bool
    player_count: int
    tournament: str
    date: str
    match: str


def list_teams() -> list[TeamSummary]:
    """List all team folders under `MEDIA_ROOT`."""
    if not MEDIA_ROOT.exists():
        return []
    teams: list[TeamSummary] = []
    for d in sorted(MEDIA_ROOT.iterdir()):
        if not d.is_dir():
            continue
        roster_path = d / "roster.json"
        tournament_count = len(paths.iter_tournament_dirs(d.name))
        teams.append(
            TeamSummary(
                name=d.name,
                has_roster=roster_path.is_file(),
                tournament_count=tournament_count,
            )
        )
    return teams


def list_tournaments(team: str) -> list[TournamentSummary]:
    """List tournament folders under a team."""
    team_path = paths.team_dir(team)
    if not team_path.exists():
        return []
    out: list[TournamentSummary] = []
    for d in paths.iter_tournament_dirs(team):
        # Count matches across all date subfolders.
        match_count = 0
        for date_d in d.iterdir():
            if date_d.is_dir():
                match_count += sum(1 for c in date_d.iterdir() if c.is_dir())
        out.append(TournamentSummary(team=team, name=d.name, match_count=match_count))
    return out


def list_matches(team: str, tournament: str) -> list[MatchSummary]:
    """List matches under a tournament, flattened across date subfolders.

    Sorted by (date, match_index, name) so the UI gets a chronological
    listing (within each date, by play order) for free.
    """
    t_path = paths.tournament_dir(team, tournament)
    if not t_path.exists():
        return []
    summaries: list[MatchSummary] = []
    for date_d in sorted(t_path.iterdir()):
        if not date_d.is_dir():
            continue
        # Sort by parsed match index (legacy unnumbered folders go last).
        children = [c for c in date_d.iterdir() if c.is_dir()]
        children.sort(
            key=lambda c: (
                (paths.parse_match_folder(c.name)[0] is None),
                paths.parse_match_folder(c.name)[0] or 0,
                c.name,
            )
        )
        for d in children:
            videos = [
                v for v in d.iterdir()
                if v.is_file() and v.suffix.lower() in VIDEO_EXTENSIONS
            ]
            match_json = d / "match.json"
            idx, opponent_part = paths.parse_match_folder(d.name)
            opponent = opponent_part  # default: from folder name
            start_time = None
            has_events = False
            if match_json.exists():
                try:
                    m = Match.load(match_json)
                    opponent = m.opponent or opponent
                    start_time = m.start_time
                    has_events = bool(m.events)
                except Exception as exc:
                    logger.warning("failed to load %s: %s", match_json, exc)
            summaries.append(
                MatchSummary(
                    team=team,
                    tournament=tournament,
                    date=date_d.name,
                    name=d.name,
                    match_index=idx,
                    opponent=opponent,
                    clip_count=len(videos),
                    has_match_json=match_json.exists(),
                    has_video=bool(videos),
                    start_time=start_time,
                    played=bool(videos) or has_events,
                )
            )
    return summaries


def _opponent_logo(folder: Path, roster: Roster) -> Path | None:
    """The opponent badge in a match folder, found the way it is served:
    by the recorded name, else by the fixed stem."""
    if roster.team_logo_path:
        named = folder / Path(roster.team_logo_path).name
        if named.is_file():
            return named
    return paths.find_logo(folder, paths.OPPONENT_LOGO_STEM)


def list_opponents(team: str) -> list[OpponentSummary]:
    """Every opponent this team has a match against, one entry each.

    Opponents are told apart by name, ignoring case and spacing. Where
    several matches name the same one, the entry comes from the latest
    match that says anything about them - a colour, a badge or a
    player. Latest alone would let a match typed in bare, before anyone
    got round to its badge, hide the one that has it.

    Sorted by name. Reads only the opponent block of each match.json;
    a match that cannot be read is skipped, not fatal - the list is a
    convenience and one broken file should not take it away.
    """
    best: dict[str, tuple[tuple, OpponentSummary]] = {}
    for t_dir in paths.iter_tournament_dirs(team):
        for date_d in t_dir.iterdir():
            if not date_d.is_dir():
                continue
            for d in date_d.iterdir():
                match_json = d / "match.json"
                if not d.is_dir() or not match_json.is_file():
                    continue
                try:
                    data = Match.read_json(match_json)
                except Exception as exc:
                    logger.warning("failed to read %s: %s", match_json, exc)
                    continue
                roster = Roster.from_dict(data.get("opponent_roster") or {})
                idx, opponent_part = paths.parse_match_folder(d.name)
                name = (
                    (data.get("opponent") or "").strip()
                    or (roster.team_name or "").strip()
                    or opponent_part.replace("_", " ")
                )
                key = " ".join(name.casefold().split())
                if not key:
                    continue
                has_logo = _opponent_logo(d, roster) is not None
                summary = OpponentSummary(
                    name=name,
                    team_color=roster.team_color or None,
                    has_logo=has_logo,
                    player_count=len(roster.players),
                    tournament=t_dir.name,
                    date=date_d.name,
                    match=d.name,
                )
                rank = (
                    bool(roster.team_color or has_logo or roster.players),
                    date_d.name,
                    idx or 0,
                )
                if key not in best or rank > best[key][0]:
                    best[key] = (rank, summary)
    return sorted((s for _, s in best.values()), key=lambda s: s.name.casefold())


def load_team_roster(team: str) -> Roster:
    p = paths.team_roster_path(team)
    if not p.exists():
        return Roster()
    return Roster.load(p)


def save_team_roster(team: str, roster: Roster) -> None:
    p = paths.team_roster_path(team)
    p.parent.mkdir(parents=True, exist_ok=True)
    roster.save(p)


def load_tournament_info(team: str, tournament: str) -> Tournament:
    """Read the tournament.json sidecar (or return defaults if absent)."""
    p = paths.tournament_json_path(team, tournament)
    if not p.exists():
        return Tournament()
    return Tournament.load(p)


def save_tournament_info(
    team: str, tournament: str, info: Tournament
) -> None:
    p = paths.tournament_json_path(team, tournament)
    p.parent.mkdir(parents=True, exist_ok=True)
    info.save(p)


def load_onedrive_sidecar(render_path: Path) -> dict | None:
    """Read a render's OneDrive-upload sidecar, or None.

    Shape: `{ "item_id": str, "name": str, "share_url": str | None,
    "web_url": str | None, "is_reel": bool, "uploaded_at": float }`.
    """
    p = paths.onedrive_sidecar_path(render_path)
    if not p.is_file():
        return None
    try:
        with p.open("r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def delete_onedrive_sidecar(render_path: Path) -> bool:
    """Remove a render's OneDrive-upload record. True if one was there.

    The counterpart of `delete_youtube_sidecar`: the file in OneDrive is
    not touched, only our note that it exists.
    """
    p = paths.onedrive_sidecar_path(render_path)
    try:
        if p.is_file():
            p.unlink()
            return True
    except OSError:
        pass
    return False


def load_youtube_sidecar(render_path: Path) -> dict | None:
    """Read a render's YouTube-upload sidecar (or None if absent / unreadable).

    Sidecar shape: `{ "video_id": str, "uploaded_at": float,
    "title": str, "privacy_status": str, "playlist_id": str | None }`.
    Anything else in the file is ignored on read; we just round-trip the
    keys we care about.
    """
    p = paths.youtube_sidecar_path(render_path)
    if not p.is_file():
        return None
    try:
        with p.open("r", encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict):
            return None
        return data
    except (OSError, ValueError):
        return None


def save_youtube_sidecar(render_path: Path, info: dict) -> None:
    """Write the YouTube-upload sidecar next to a render file.

    Caller is responsible for the dict shape; we just JSON-dump it.
    """
    p = paths.youtube_sidecar_path(render_path)
    p.parent.mkdir(parents=True, exist_ok=True)
    with p.open("w", encoding="utf-8") as f:
        json.dump(info, f, indent=2)


def file_digest(path: Path) -> str | None:
    """Content hash of a file, or None if it can't be read.

    Used to tell "this thumbnail is new" from "this is the same image
    again", so repeat pushes don't burn YouTube's thumbnail rate limit.
    """
    try:
        return hashlib.sha1(path.read_bytes()).hexdigest()
    except OSError:
        return None


def mark_thumbnail_synced(
    render_path: Path, synced: bool, digest: str | None = None
) -> None:
    """Record whether YouTube accepted this render's thumbnail.

    Merged into the existing upload sidecar rather than kept in a file
    of its own: the answer is only meaningful for an uploaded video, and
    forgetting the upload should forget this too. `digest` identifies
    WHICH image is live, so a no-op re-push can be skipped.
    """
    info = load_youtube_sidecar(render_path)
    if info is None:
        return
    info["thumbnail_synced"] = bool(synced)
    info["thumbnail_digest"] = digest if synced else None
    save_youtube_sidecar(render_path, info)


def mark_onedrive_thumbnail(render_path: Path, thumbed: bool) -> None:
    """Record whether OneDrive accepted this render's custom thumbnail.

    The OneDrive counterpart of [mark_thumbnail_synced], minus the
    digest: that exists to avoid re-spending YouTube's per-channel
    thumbnail rate limit, and Graph has no equivalent to conserve.
    """
    info = load_onedrive_sidecar(render_path)
    if info is None:
        return
    info["thumbnail_set"] = bool(thumbed)
    try:
        paths.onedrive_sidecar_path(render_path).write_text(
            json.dumps(info, indent=2), encoding="utf-8"
        )
    except OSError:
        pass


def delete_youtube_sidecar(render_path: Path) -> bool:
    """Drop a render's upload record. True if a sidecar was removed.

    Used when the video no longer exists on YouTube (deleted from the
    channel) - the sidecar is the only thing marking the file as
    uploaded, so removing it makes the render eligible for upload again.
    """
    p = paths.youtube_sidecar_path(render_path)
    try:
        if not p.is_file():
            return False
        p.unlink()
        return True
    except OSError:
        logger.warning("could not delete YouTube sidecar %s", p, exc_info=True)
        return False


def _is_full_render(render_filename: str) -> bool:
    """True iff `render_filename` represents a full-match render.

    Filtering rules (kept here so list_team_full_renders and the upload
    endpoint agree on what's eligible):
      - Must be a top-level video file inside the renders/ dir (no
        slashes: anything in `highlights/` or `focused/` is excluded).
        The extension depends on the configured render container
        (.mov for the DNxHR default, .mp4 for legacy renders).
      - Preview outputs are excluded by their `preview_` filename prefix
        (see render_job.py: previews use label='preview' which becomes
        the segment).
    """
    if "/" in render_filename or "\\" in render_filename:
        return False
    leaf = render_filename.lower()
    if Path(leaf).suffix not in VIDEO_EXTENSIONS:
        return False
    if leaf.startswith("preview_") or Path(leaf).stem == "preview":
        return False
    # Encoder scratch (MoviePy's temp audio track) exists only while a
    # render is in flight, but a listing taken mid-render would show it
    # as a real output - and it would even be uploadable.
    if paths.is_render_scratch(render_filename):
        return False
    return True


# Filename prefix forced onto condensed renders (see render_job.py, which
# applies it the same way it applies `preview_`). Name-based because the
# team's naming template may not mention `{label}` at all, and every
# consumer - listings, media-server naming, upload titles - has only the
# filename to go on.
CONDENSED_PREFIX = "condensed_"


def is_condensed_render(render_filename: str) -> bool:
    """True iff this render contains only the plays, not the whole match."""
    leaf = Path(render_filename.replace("\\", "/")).name.lower()
    return leaf.startswith(CONDENSED_PREFIX) or Path(leaf).stem == "condensed"


REELS_SUBDIR = "reels"


def _reel_player_label(rel_parts: list[str]) -> str:
    """`['reels','Eastlake','08_Kate_G','x.mp4']` -> `'#8 Kate G'`."""
    if len(rel_parts) < 3:
        return ""
    jersey, name = paths.parse_player_folder(rel_parts[2])
    if jersey is None:
        return rel_parts[2].replace("_", " ")
    return f"#{jersey} {name}".strip()


def _build_render_info(
    *,
    path: Path,
    team: str,
    tournament: str,
    date: str,
    match: str,
    relative: str,
    opponent: str,
    match_index: int | None,
    kind: str,
    player_label: str = "",
) -> FullRenderInfo | None:
    """One dashboard row for `path`, or None if it vanished mid-scan."""
    try:
        stat = path.stat()
    except OSError:
        return None
    sidecar = load_youtube_sidecar(path)
    od = load_onedrive_sidecar(path)
    try:
        roster = load_team_roster(team)
        destination = roster.upload.destination_for(is_reel=(kind == "reel"))
    except Exception:  # noqa: BLE001 - a missing roster is not fatal
        destination = "youtube"
    return FullRenderInfo(
        team=team,
        tournament=tournament,
        date=date,
        match=match,
        filename=relative,
        size_bytes=stat.st_size,
        created_at=stat.st_mtime,
        opponent=opponent,
        match_index=match_index,
        onedrive_item_id=od.get("item_id") if od else None,
        onedrive_uploaded_at=od.get("uploaded_at") if od else None,
        onedrive_url=(od.get("share_url") or od.get("web_url")) if od else None,
        onedrive_thumbnail_set=bool(od.get("thumbnail_set")) if od else False,
        upload_destination=destination,
        youtube_video_id=sidecar.get("video_id") if sidecar else None,
        youtube_uploaded_at=sidecar.get("uploaded_at") if sidecar else None,
        youtube_privacy_status=(
            sidecar.get("privacy_status") if sidecar else None
        ),
        youtube_requested_privacy_status=(
            sidecar.get("requested_privacy_status") if sidecar else None
        ),
        kind=kind,
        player_label=player_label,
        has_thumbnail=path.with_suffix(path.suffix + ".thumbnail.jpg").is_file(),
        thumbnail_synced=bool(sidecar and sidecar.get("thumbnail_synced")),
        thumbnail_attempts=int(
            (sidecar or {}).get("thumbnail_attempts") or 0
        ),
    )


def list_team_full_renders(team: str) -> list[FullRenderInfo]:
    """Enumerate a team's shareable renders across all tournaments.

    Walks `<team>/<tournament>/<date>/<match>/renders/` and picks up
    top-level renders plus everything under `reels/` (one file per
    player). Each entry includes the YouTube upload state if a
    `.youtube.json` sidecar is present.

    Sorted newest-first by file mtime so the team dashboard shows
    recent renders at the top without further client-side sorting.
    """
    team_path = paths.team_dir(team)
    if not team_path.exists():
        return []
    out: list[FullRenderInfo] = []
    for tournament_d in paths.iter_tournament_dirs(team):
        for date_d in tournament_d.iterdir():
            if not date_d.is_dir():
                continue
            for match_d in date_d.iterdir():
                if not match_d.is_dir():
                    continue
                renders = match_d / "renders"
                if not renders.is_dir():
                    continue
                idx, opponent_part = paths.parse_match_folder(match_d.name)
                # Prefer the match.json's opponent if available - it's the
                # display string the user typed, vs. the folder-slug fallback.
                opponent = opponent_part
                match_json = match_d / "match.json"
                if match_json.exists():
                    try:
                        opponent = (
                            Match.load(match_json).opponent or opponent
                        )
                    except Exception:
                        pass
                common = dict(
                    team=team,
                    tournament=tournament_d.name,
                    date=date_d.name,
                    match=match_d.name,
                    opponent=opponent,
                    match_index=idx,
                )
                for p in renders.iterdir():
                    if not p.is_file() or not _is_full_render(p.name):
                        continue
                    info = _build_render_info(
                        path=p,
                        relative=p.name,
                        kind=(
                            "condensed"
                            if is_condensed_render(p.name)
                            else "full"
                        ),
                        **common,
                    )
                    if info is not None:
                        out.append(info)

                # Player reels: one file per player, nested a few levels
                # deep. `filename` keeps the path relative to renders/ -
                # that's what the download / upload endpoints expect.
                reels_root = renders / REELS_SUBDIR
                if reels_root.is_dir():
                    for p in sorted(reels_root.rglob("*")):
                        if (
                            not p.is_file()
                            or p.suffix.lower() not in VIDEO_EXTENSIONS
                            or paths.is_render_scratch(p.name)
                        ):
                            continue
                        rel = p.relative_to(renders).as_posix()
                        info = _build_render_info(
                            path=p,
                            relative=rel,
                            kind="reel",
                            player_label=_reel_player_label(rel.split("/")),
                            **common,
                        )
                        if info is not None:
                            out.append(info)
    out.sort(key=lambda r: r.created_at, reverse=True)
    return out


def load_or_create_match(
    team: str, tournament: str, date: str, match: str
) -> Match:
    """Load `match.json` if present; otherwise create an empty Match.

    Always reconciles the clip list with files actually present on disk.
    """
    json_path = paths.match_json_path(team, tournament, date, match)
    if json_path.exists():
        m = Match.load(json_path)
    else:
        m = Match(opponent="", date="", fps=30.0)
    # Authoritative date / opponent come from the folder hierarchy. Keep the
    # JSON in sync so existing code reading `m.opponent` / `m.date` (e.g.
    # the renderer, summaries) doesn't have to know about path layout.
    if m.date != date:
        m.date = date
    if not m.opponent:
        m.opponent = match
    reconcile_clips(team, tournament, date, match, m)
    return m


def reconcile_clips(
    team: str, tournament: str, date: str, match: str, m: Match
) -> bool:
    """Add any video files in the match folder that aren't yet in `m.clips`.

    Returns True if any change was made (caller should save).
    """
    folder = paths.match_dir(team, tournament, date, match)
    if not folder.exists():
        return False

    known = {c.filename for c in m.clips}
    changed = False
    for path in sorted(folder.iterdir()):
        if not path.is_file() or path.suffix.lower() not in VIDEO_EXTENSIONS:
            continue
        if path.name in known:
            continue
        info = probe(path)
        clip = Clip(
            id=new_clip_id(),
            filename=path.name,
            frame_count=info.frame_count if info else 0,
            fps=info.fps if info else 30.0,
            width=info.width if info else 0,
            height=info.height if info else 0,
            start_recording_time=info.start_recording_time if info else None,
        )
        m.add_clip(clip)
        changed = True

    if sync_match_fps(m):
        changed = True

    if backfill_recording_times(team, tournament, date, match, m):
        changed = True

    # Only now do the clips - and their recording times - exist. Events
    # imported from the phone before the footage was uploaded have been
    # waiting for exactly this.
    if m.place_pending_events():
        changed = True

    return changed


def backfill_recording_times(
    team: str, tournament: str, date: str, match: str, m: Match
) -> bool:
    """Fill in `start_recording_time` for any clips that don't have one yet."""
    if not m.clips or all(c.start_recording_time is not None for c in m.clips):
        return False
    folder = paths.match_dir(team, tournament, date, match)
    if not folder.exists():
        return False
    changed = False
    for clip in m.clips:
        if clip.start_recording_time is not None:
            continue
        clip_path = folder / clip.filename
        if not clip_path.is_file():
            continue
        info = probe(clip_path)
        if info is not None and info.start_recording_time is not None:
            clip.start_recording_time = info.start_recording_time
            changed = True
    return changed


def sync_match_fps(m: Match) -> bool:
    """Make `m.fps` match the first clip's playback rate."""
    if not m.clips:
        return False
    first_fps = m.clips[0].fps
    if first_fps <= 0:
        return False
    if abs(m.fps - first_fps) < 1e-3:
        return False
    logger.info("syncing match.fps %.3f -> %.3f (from first clip)", m.fps, first_fps)
    m.fps = first_fps
    return True


def create_team(team: str) -> Path:
    p = paths.team_dir(team)
    p.mkdir(parents=True, exist_ok=True)
    return p


def create_tournament(team: str, tournament: str) -> Path:
    # `tournament_dir` returns the canonical `<team>/tournaments/<slug>`
    # for a name that doesn't exist yet, so new tournaments land in the
    # right place without any special-casing here.
    p = paths.tournament_dir(team, tournament)
    p.mkdir(parents=True, exist_ok=True)
    return p


class TournamentHasVideo(ValueError):
    """Raised when deleting a tournament that still holds footage or renders."""


def _tournament_holdings(folder: Path) -> list[str]:
    """What in a tournament folder must not be deleted by a button, as
    "<date>/<match>: why" lines: video files, clips recorded in
    match.json (a clip whose file has gone missing still counts), and
    renders. Renders live inside each match folder, so one walk finds
    everything; the tournament has no data outside its folder."""
    out: list[str] = []
    for date_dir in sorted(p for p in folder.iterdir() if p.is_dir()):
        for m in sorted(p for p in date_dir.iterdir() if p.is_dir()):
            why: list[str] = []
            video = match_video(m)
            if video:
                why.append(f"{len(video)} video file{'s' if len(video) != 1 else ''}")
            match_json = m / "match.json"
            if not video and match_json.exists():
                try:
                    recorded = Match.read_json(match_json).get("clips") or []
                except (OSError, ValueError):
                    # Can't tell what it holds, so it holds the tournament.
                    why.append("unreadable match.json")
                    recorded = []
                if recorded:
                    why.append(f"{len(recorded)} recorded clip{'s' if len(recorded) != 1 else ''}")
            renders = m / "renders"
            if renders.is_dir() and any(p.is_file() for p in renders.rglob("*")):
                why.append("renders")
            if why:
                out.append(f"{date_dir.name}/{m.name} ({', '.join(why)})")
    # Video anywhere else in the tree (a stray clip beside the match
    # folders, a tournament-wide render) holds it just as well.
    shown = {line.split(" (")[0] for line in out}
    for p in sorted(folder.rglob("*")):
        if p.is_file() and (p.suffix.lower() in VIDEO_EXTENSIONS or p.name.endswith(".part")):
            rel = p.relative_to(folder).as_posix()
            if not any(rel.startswith(k + "/") for k in shown):
                out.append(f"{rel} (video file)")
    return out


def delete_tournament(team: str, tournament: str) -> None:
    """Remove a tournament that holds no video and no renders.

    Like `delete_match`: a tournament with footage is a file-manager job,
    not a button. Only empty or scheduled matches (or none) go, with the
    folder.
    """
    folder = paths.tournament_dir(team, tournament)
    if not folder.exists():
        return
    held = _tournament_holdings(folder)
    if held:
        raise TournamentHasVideo(
            f"{len(held)} match{'es' if len(held) != 1 else ''} still "
            f"hold{'s' if len(held) == 1 else ''} footage: "
            f"{', '.join(held[:3])}{', ...' if len(held) > 3 else ''}"
        )
    import shutil

    shutil.rmtree(folder)


class MatchIndexConflict(ValueError):
    """Raised when the requested match index is already used on that date."""


def create_match(
    team: str,
    tournament: str,
    date: str,
    opponent: str,
    match_index: int | None = None,
    opponent_from: tuple[str, str, str] | None = None,
) -> tuple[str, Match]:
    """Create a new match folder under `<Tournament>/<Date>/<NN>_<Opponent>/`.

    `opponent_from` is `(tournament, date, match)` of an earlier match
    against the same opponent. Their roster, colour and badge are copied
    in, so an opponent is set up once and not again every time they
    turn up. The badge is copied, not referenced: each match owns the
    files in its folder, and deleting the old match must not blank the
    new one.

    `match_index` is the 1-based match order on that date. When omitted, the
    server picks `max(existing) + 1`. When supplied, it must not collide with
    an existing match (raises `MatchIndexConflict`).

    Index 0 is legal and means "the only match of the day": the folder
    still gets a `00_` prefix so the on-disk convention is uniform, but
    every name derived from the match omits the number (see
    `paths.UNNUMBERED_MATCH_INDEX`).

    Returns `(match_name, Match)` where `match_name` is the on-disk folder
    leaf (e.g. `"03_North_Vipers"`).
    """
    # Read the source first: a bad reference should fail the request
    # before it leaves an empty match folder behind.
    source_roster: Roster | None = None
    source_logo: Path | None = None
    if opponent_from is not None:
        src_dir = paths.match_dir(team, *opponent_from)
        src_json = src_dir / "match.json"
        if not src_json.is_file():
            raise ValueError(
                f"No match {'/'.join(opponent_from)} to copy the opponent from"
            )
        source_roster = Roster.from_dict(
            Match.read_json(src_json).get("opponent_roster") or {}
        )
        source_logo = _opponent_logo(src_dir, source_roster)

    parent = paths.date_dir(team, tournament, date)
    parent.mkdir(parents=True, exist_ok=True)

    used_indices = {
        i
        for i in (
            paths.parse_match_folder(c.name)[0]
            for c in parent.iterdir()
            if c.is_dir()
        )
        if i is not None
    }

    if match_index is None:
        idx = (max(used_indices) + 1) if used_indices else 1
    else:
        if match_index < 0:
            raise ValueError("match_index must be >= 0")
        if match_index in used_indices:
            raise MatchIndexConflict(
                f"Match #{match_index} already exists on {date}"
            )
        idx = match_index

    folder_name = paths.format_match_folder(idx, opponent or "match")
    # Defensive: if a name collision still exists (e.g. mixed legacy folders
    # use the same NN_opponent slug), bump until we find a free slot. Only
    # reachable when match_index is None.
    while (parent / folder_name).exists():
        if match_index is not None:
            raise MatchIndexConflict(
                f"Folder {folder_name!r} already exists on {date}"
            )
        idx += 1
        folder_name = paths.format_match_folder(idx, opponent or "match")

    folder = parent / folder_name
    folder.mkdir(parents=True, exist_ok=False)

    m = Match(opponent=opponent or folder_name, date=date, fps=30.0)
    if source_roster is not None:
        logo_name: str | None = None
        if source_logo is not None:
            logo_name = f"{paths.OPPONENT_LOGO_STEM}{source_logo.suffix.lower()}"
            try:
                shutil.copyfile(source_logo, folder / logo_name)
            except OSError:
                # The roster is the bulk of what is being reused; a badge
                # that will not copy can be uploaded again, so it costs
                # the badge and not the match.
                logger.warning("could not copy opponent logo %s", source_logo)
                logo_name = None
        m.opponent_roster = Roster(
            team_name=source_roster.team_name or m.opponent,
            team_color=source_roster.team_color,
            team_logo_path=logo_name,
            players=list(source_roster.players),
        )
    m.save(folder / "match.json")
    return folder_name, m


class MatchHasClips(ValueError):
    """Raised when deleting a match that still holds video."""


def match_video(folder: Path) -> list[str]:
    """The video a match folder holds: its clips, and any upload or
    import still arriving (their `.part` files land in the folder)."""
    return sorted(
        p.name
        for p in folder.iterdir()
        if p.is_file()
        and (p.suffix.lower() in VIDEO_EXTENSIONS or p.name.endswith(".part"))
    )


def delete_match(team: str, tournament: str, date: str, match: str) -> None:
    """Remove a match that has no video.

    Only an empty one - a match created by mistake, or for a game that
    was never played. A match with clips carries hours of footage and
    its renders, and deleting that is a file-manager job, not a button.
    Clips recorded in match.json count as well as files on disk, so a
    clip whose file has gone missing still holds the match.

    The date folder goes too once it is empty, so the tournament does
    not keep a date with nothing on it.
    """
    folder = paths.match_dir(team, tournament, date, match)
    if not folder.exists():
        return
    video = match_video(folder)
    if not video:
        match_json = folder / "match.json"
        if match_json.exists():
            recorded = Match.read_json(match_json).get("clips") or []
            video = [str(c.get("filename", "?")) for c in recorded]
    if video:
        raise MatchHasClips(
            f"{len(video)} clip{'s' if len(video) != 1 else ''} in the match "
            f"({', '.join(video[:3])}{', ...' if len(video) > 3 else ''})"
        )
    import shutil

    shutil.rmtree(folder)
    date_folder = folder.parent
    try:
        date_folder.rmdir()  # only if empty
    except OSError:
        pass
