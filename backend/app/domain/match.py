"""Match: clips + events + computed state.

Frame storage is clip-relative (each event has `clip_id` + `local_frame`),
so reordering, inserting, or deleting clips never requires touching events.
The `Match` resolves to a global frame index whenever the renderer needs it.
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable, Optional

from .events import event_from_dict, event_to_dict
from .events.base import MatchEvent, ValidationError
from .events.timeline import ClipTransitionEvent
from .game_state import GameState, ValidationState
from .roster import Roster

logger = logging.getLogger(__name__)

SCHEMA_VERSION = 1


@dataclass
class Clip:
    """A single source video file referenced by a match."""

    id: str
    filename: str
    frame_count: int
    fps: float = 30.0
    width: int = 0
    height: int = 0
    # Unix timestamp (UTC) when the camera started recording this file.
    # Populated from ffprobe's `creation_time` tag (or filesystem mtime -
    # duration as a fallback). Used by the auto-cuts heuristic to detect
    # back-to-back recordings.
    start_recording_time: Optional[float] = None

    @property
    def duration(self) -> float:
        return self.frame_count / self.fps if self.fps else 0.0

    @property
    def end_recording_time(self) -> Optional[float]:
        if self.start_recording_time is None:
            return None
        return self.start_recording_time + self.duration

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "filename": self.filename,
            "frame_count": self.frame_count,
            "fps": self.fps,
            "width": self.width,
            "height": self.height,
            "start_recording_time": self.start_recording_time,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "Clip":
        srt = data.get("start_recording_time")
        return cls(
            id=str(data.get("id") or uuid.uuid4().hex[:8]),
            filename=data["filename"],
            frame_count=int(data.get("frame_count", 0)),
            fps=float(data.get("fps", 30.0)),
            width=int(data.get("width", 0)),
            height=int(data.get("height", 0)),
            start_recording_time=float(srt) if srt is not None else None,
        )


@dataclass
class Match:
    """A volleyball match: clip list (ordered) + events + opponent metadata."""

    opponent: str = ""
    date: str = ""
    fps: float = 30.0
    clips: list[Clip] = field(default_factory=list)
    events: list[MatchEvent] = field(default_factory=list)
    opponent_roster: Roster = field(default_factory=Roster)
    # Home jersey numbers designated libero for this match. Liberos may
    # only play the back row; the editor uses this to send one off when
    # a rotation carries them to the front. Per match, not per roster,
    # because the designation changes between matches. The state
    # machine does not read it - the swap is an ordinary substitution
    # event, so a finished match replays identically with or without it.
    liberos: list[int] = field(default_factory=list)
    # Per-match override of how much footage a player-reel segment keeps
    # around a tagged action, in seconds. `None` means "use the defaults"
    # (`render.reels.REEL_MAX_LEAD_SECONDS` / `REEL_MAX_TAIL_SECONDS`) -
    # stored as null rather than a copy of the default so changing the
    # default later actually reaches matches nobody has customized.
    reel_lead_seconds: Optional[float] = None
    reel_tail_seconds: Optional[float] = None
    # Where the timeline was left: the zoom factor and the FRAME at its
    # left edge.
    #
    # In the match rather than in the browser because it belongs to the
    # match: two people editing the same match from different machines
    # are looking at the same footage and the same events, and having
    # each of them re-find the passage they were working on is busywork
    # the file can remove. A frame rather than a scroll offset, because
    # pixels mean different things on different screens.
    timeline_zoom: float = 1.0
    timeline_anchor_frame: int = 0
    # Where the playhead was left, as a global frame.
    #
    # Stored with the zoom and the scroll position and for the same
    # reason: editing a match is picking it up where you put it down.
    # Reopening at frame 0 means re-finding the rally you were working
    # on, and in a two-hour match that is a real search - the scroll
    # position alone only restores the view, not the video.
    playhead_frame: int = 0
    # Draw the scoreboard with the away team on the left. A setting of
    # the match rather than an event in it: it says which way round the
    # teams are for this camera, and is changed from the scoreboard
    # itself in the editor.
    sides_swapped: bool = False
    # When the match is due to start, local time "HH:MM" on `date`; None
    # when nobody said. Set for a match put on the schedule before it is
    # played (in VME, on the site, or from the phone - library/schedule.py),
    # so everyone can see what is coming up and when.
    start_time: Optional[str] = None
    # Where it is played, as the event names it ("Court 7"); None when
    # unknown. From a schedule import (library/aes_import.py).
    court: Optional[str] = None
    # Where an imported match came from, so importing again updates it
    # rather than adding it twice: {"aes": {"event": ..., "match": ...}}.
    source: Optional[dict] = None
    schema_version: int = SCHEMA_VERSION

    # ---- Clip operations -------------------------------------------------

    def add_clip(self, clip: Clip, index: Optional[int] = None) -> None:
        """Add a clip, in recording order when that is knowable.

        Without this, order came from filenames - `sorted(folder)` on a
        scan, the file picker's order on an upload - and a camera whose
        names do not sort the way it recorded (``GX010012`` wrapping to
        ``GX020012``, mixed case, differing digit widths) produced a
        match assembled in the wrong order, with nothing to correct it
        but the reorder arrows.

        The camera already tells us: ffprobe's ``creation_time``, kept
        on every clip as ``start_recording_time``. So a new clip is
        placed where it was filmed rather than appended.

        Only the clip being added moves. Clips already in the match keep
        their positions, including ones a user placed by hand, and a
        clip with no recorded time still goes on the end - the fallback
        is the old behaviour, not a guess.

        Existing events are unaffected: an event is anchored to its
        clip's id and a frame within that clip, so it travels with its
        own footage when the list changes. Global frame numbers are
        derived from clip order, so they shift - which is correct, since
        the footage before them has changed.
        """
        if index is None:
            index = self._recording_order_index(clip)
        if index is None or index >= len(self.clips):
            self.clips.append(clip)
        else:
            self.clips.insert(index, clip)

    def _recording_order_index(self, clip: Clip) -> Optional[int]:
        """Where [clip] belongs by recording time, or None to append.

        The first position whose clip was filmed later. Clips with no
        recorded time are skipped rather than compared, so a match that
        mixes probed and unprobed files still places what it can.
        """
        start = clip.start_recording_time
        if start is None:
            return None
        for i, existing in enumerate(self.clips):
            other = existing.start_recording_time
            if other is not None and other > start:
                return i
        return None

    def remove_clip(self, clip_id: str) -> None:
        self.clips = [c for c in self.clips if c.id != clip_id]
        self.events = [e for e in self.events if not _event_references_clip(e, clip_id)]

    def reorder_clips(self, ordered_ids: list[str]) -> None:
        by_id = {c.id: c for c in self.clips}
        if set(ordered_ids) != set(by_id.keys()):
            raise ValueError("Reorder list must contain exactly the existing clip ids")
        self.clips = [by_id[cid] for cid in ordered_ids]

    def get_clip(self, clip_id: str) -> Optional[Clip]:
        for c in self.clips:
            if c.id == clip_id:
                return c
        return None

    def total_frames(self) -> int:
        return sum(c.frame_count for c in self.clips)

    # ---- Frame index resolution -----------------------------------------

    def clip_offset(self, clip_id: str) -> Optional[int]:
        offset = 0
        for c in self.clips:
            if c.id == clip_id:
                return offset
            offset += c.frame_count
        return None

    def to_global_frame(self, clip_id: str, local_frame: int) -> Optional[int]:
        offset = self.clip_offset(clip_id)
        if offset is None:
            return None
        return offset + local_frame

    def from_global_frame(self, global_frame: int) -> Optional[tuple[str, int]]:
        offset = 0
        for c in self.clips:
            if global_frame < offset + c.frame_count:
                return (c.id, global_frame - offset)
            offset += c.frame_count
        return None

    # ---- Absolute time ---------------------------------------------------
    #
    # Everything downstream - renderer, frame map, cuts - works in frames,
    # and still does. These translate between that and wall-clock time so
    # an event tagged somewhere else, against no footage at all, can be
    # placed on this timeline.

    @property
    def timeline_epoch_ms(self) -> Optional[int]:
        """Wall-clock time of global frame 0, in Unix milliseconds.

        Taken from the first clip that knows when it started recording,
        walked back past the clips in front of it. None when no clip has
        a recording time: such a match has no anchor to the world, and
        its events keep frame addressing alone rather than being given
        a fabricated one.
        """
        elapsed_ms = 0.0
        for c in self.clips:
            if c.start_recording_time is not None:
                return int(c.start_recording_time * 1000.0 - elapsed_ms)
            elapsed_ms += c.duration * 1000.0
        return None

    def clip_start_ms(self, clip_id: str) -> Optional[int]:
        """Wall-clock start of a clip.

        Its own recording time when ffprobe found one, otherwise
        projected from the epoch by summing the clips in front of it.
        The projection assumes the clips are contiguous, which is what
        "we did not stop recording between these two" means - and when
        the camera *was* stopped, the clip after the gap almost always
        carries its own timestamp anyway.
        """
        clip = self.get_clip(clip_id)
        if clip is None:
            return None
        if clip.start_recording_time is not None:
            return int(clip.start_recording_time * 1000.0)
        epoch = self.timeline_epoch_ms
        if epoch is None:
            return None
        elapsed_ms = 0.0
        for c in self.clips:
            if c.id == clip_id:
                return int(epoch + elapsed_ms)
            elapsed_ms += c.duration * 1000.0
        return None

    def event_time_ms(self, event: MatchEvent) -> Optional[int]:
        """When an event happened, derived from where it sits."""
        if isinstance(event, ClipTransitionEvent):
            return None
        start = self.clip_start_ms(event.clip_id)
        if start is None:
            return None
        clip = self.get_clip(event.clip_id)
        fps = (clip.fps if clip and clip.fps else self.fps) or 30.0
        return int(start + (event.local_frame / fps) * 1000.0)

    def project_ms(self, at_ms: int) -> Optional[tuple[str, int]]:
        """Frame position for a wall-clock moment.

        A moment inside a clip maps exactly. A moment in a **gap** - the
        camera was stopped, so no footage of it exists - is pulled
        forward to the first frame of the next clip, the earliest place
        it could be shown. Before the first clip is the same case. After
        the last clip lands on its final frame, since there is nothing
        later to pull it to.

        None when the clips carry no recording times at all, because
        then there is no mapping to make.
        """
        if not self.clips:
            return None
        spans: list[tuple[Clip, int, int]] = []
        for c in self.clips:
            start = self.clip_start_ms(c.id)
            if start is None:
                return None
            spans.append((c, start, start + int(c.duration * 1000.0)))

        for clip, start, end in spans:
            if at_ms >= end:
                continue
            if at_ms < start:
                # In the gap before this clip (or before the match).
                return (clip.id, 0)
            fps = (clip.fps or self.fps) or 30.0
            frame = int(round((at_ms - start) / 1000.0 * fps))
            return (clip.id, max(0, min(frame, max(0, clip.frame_count - 1))))

        last = spans[-1][0]
        return (last.id, max(0, last.frame_count - 1))

    def covers_ms(self, at_ms: int) -> bool:
        """True when some clip was recording at that moment.

        The question `project_ms` cannot answer on its own: it always
        returns a position, so the caller cannot tell an exact placement
        from one that was pulled out of a gap. Import reports the
        difference, because "12 of your events happened while the camera
        was stopped" is worth knowing.
        """
        for c in self.clips:
            start = self.clip_start_ms(c.id)
            if start is None:
                continue
            if start <= at_ms < start + int(c.duration * 1000.0):
                return True
        return False

    def backfill_event_times(self) -> bool:
        """Give every event an `at_ms` derived from its frame position.

        Legacy events predate the field. Derived, not guessed: the frame
        position and the clip's recording time between them say exactly
        when it happened. Events on a match whose clips have no recording
        times are left alone - there is nothing to derive from.
        """
        changed = False
        for e in self.events:
            if getattr(e, "at_ms", None) is not None:
                continue
            when = self.event_time_ms(e)
            if when is not None:
                e.at_ms = when
                changed = True
        return changed

    def is_placed(self, event: MatchEvent) -> bool:
        """True when this event sits on a clip that actually exists.

        An event imported before the footage has a time but no position:
        its `clip_id` is empty, so it renders nowhere and seeks nowhere
        until [place_pending_events] finds it a home.
        """
        if isinstance(event, ClipTransitionEvent):
            return True
        return self.get_clip(event.clip_id) is not None

    def place_pending_events(self) -> bool:
        """Give a frame position to events that have a time but no clip.

        Events routinely arrive before the footage does - the phone
        finishes the moment the match does, while the card is still in
        the camera. Rather than refuse the import and make the operator
        remember to come back, such events are stored with their `at_ms`
        alone and placed here, once there is something to place them on.

        Idempotent, and only ever touches events with no valid clip, so
        an event the operator has since nudged by hand is left where
        they put it.
        """
        if not self.clips:
            return False
        changed = False
        for e in self.events:
            if isinstance(e, ClipTransitionEvent):
                continue
            at = getattr(e, "at_ms", None)
            if at is None or self.is_placed(e):
                continue
            placed = self.project_ms(at)
            if placed is not None:
                e.clip_id, e.local_frame = placed
                changed = True
        if changed:
            self._sort_events()
            self._recompute_states()
        return changed

    def reproject_event(self, event: MatchEvent, at_ms: int) -> bool:
        """Move an event to a wall-clock moment, frames and all.

        The single place that keeps the two addressings in step: callers
        that shift an event in time go through here rather than setting
        `at_ms` and leaving the frame position saying something else.
        """
        placed = self.project_ms(at_ms)
        if placed is None:
            return False
        event.clip_id, event.local_frame = placed
        event.at_ms = at_ms
        return True

    # ---- Events ----------------------------------------------------------

    def add_event(self, event: MatchEvent) -> int:
        event.id = self._next_event_id()
        self.events.append(event)
        self._sort_events()
        self._recompute_states()
        return event.id

    def update_event(self, event_id: int, updates: dict[str, Any]) -> Optional[MatchEvent]:
        for e in self.events:
            if e.id == event_id:
                for k, v in updates.items():
                    if hasattr(e, k):
                        setattr(e, k, v)
                self._sort_events()
                self._recompute_states()
                return e
        return None

    def delete_event(self, event_id: int) -> None:
        self.events = [e for e in self.events if e.id != event_id]
        self._recompute_states()

    def get_event(self, event_id: int) -> Optional[MatchEvent]:
        for e in self.events:
            if e.id == event_id:
                return e
        return None

    def events_at_global_frame(self, global_frame: int) -> list[MatchEvent]:
        return [
            e
            for e in self.events
            if not isinstance(e, ClipTransitionEvent)
            and self.to_global_frame(e.clip_id, e.local_frame) == global_frame
        ]

    def initial_state(self) -> GameState:
        """The state before the first event: nothing scored, nobody on
        court, and the liberos the match was set up with."""
        return GameState(liberos=list(self.liberos))

    def state_at_global_frame(self, global_frame: int) -> GameState:
        """Return the state after the last event at or before `global_frame`."""
        state = self.initial_state()
        for e in self.events:
            if isinstance(e, ClipTransitionEvent):
                continue
            g = self.to_global_frame(e.clip_id, e.local_frame)
            if g is None or g > global_frame:
                continue
            if e.state is not None:
                state = e.state
        return state

    def validate(self) -> list[ValidationError]:
        """Re-run validation across all events and return a flat list."""
        errors: list[ValidationError] = []
        state = self.initial_state()
        for e in self.events:
            if isinstance(e, ClipTransitionEvent):
                continue
            errors.extend(e.validate(state, self.events))
            state = e.apply(state, self.events)
        return errors

    # ---- Internals --------------------------------------------------------

    def _next_event_id(self) -> int:
        return max((e.id for e in self.events), default=0) + 1

    def _sort_events(self) -> None:
        def key(e: MatchEvent) -> tuple[int, int, int]:
            # Three ranks: everything on the timeline first, ordered by
            # frame; then events that have a time but nowhere to sit yet,
            # ordered by that time. Without the third rank an unplaced
            # log would all collide on one key and keep whatever order it
            # happened to be inserted in - which is right by luck on a
            # fresh import and wrong on the second one.
            if isinstance(e, ClipTransitionEvent):
                # Place at boundary between from_clip and to_clip.
                offset = self.clip_offset(e.from_clip_id)
                clip = self.get_clip(e.from_clip_id)
                if offset is None or clip is None:
                    return (2, 10**9, e.id)
                return (0, offset + clip.frame_count, 0)
            g = self.to_global_frame(e.clip_id, e.local_frame)
            if g is not None:
                return (0, g, 1)
            return (1, getattr(e, "at_ms", None) or 0, e.id)

        self.events.sort(key=key)

    def _recompute_states(self) -> None:
        state = self.initial_state()
        for e in self.events:
            if isinstance(e, ClipTransitionEvent):
                # Transitions don't affect state.
                e.state = state
                continue
            state = e.apply(state, self.events)
            e.state = state

    # ---- Persistence ------------------------------------------------------

    def to_dict(self) -> dict[str, Any]:
        return {
            "schema_version": self.schema_version,
            "opponent": self.opponent,
            "date": self.date,
            "fps": self.fps,
            "clips": [c.to_dict() for c in self.clips],
            "events": [event_to_dict(e) for e in self.events],
            # `include_admin=False`: opponent's youtube/naming
            # settings are meaningless (the opponent isn't uploading
            # to your channel and doesn't influence your file
            # naming). Strips those keys so match.json stays clean.
            "opponent_roster": self.opponent_roster.to_dict(include_admin=False),
            "liberos": list(self.liberos),
            "reel_lead_seconds": self.reel_lead_seconds,
            "reel_tail_seconds": self.reel_tail_seconds,
            "timeline_zoom": self.timeline_zoom,
            "timeline_anchor_frame": self.timeline_anchor_frame,
            "playhead_frame": self.playhead_frame,
            "sides_swapped": self.sides_swapped,
            "start_time": self.start_time,
            # Only when set, so a match never imported keeps the file it had.
            **({"court": self.court} if self.court else {}),
            **({"source": self.source} if self.source else {}),
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "Match":
        m = cls(
            opponent=data.get("opponent", ""),
            date=data.get("date", ""),
            fps=float(data.get("fps", 30.0)),
            clips=[Clip.from_dict(c) for c in data.get("clips", [])],
            events=[event_from_dict(e) for e in data.get("events", [])],
            opponent_roster=Roster.from_dict(data.get("opponent_roster", {})),
            liberos=[int(n) for n in (data.get("liberos") or [])],
            reel_lead_seconds=_opt_float(data.get("reel_lead_seconds")),
            reel_tail_seconds=_opt_float(data.get("reel_tail_seconds")),
            timeline_zoom=float(data.get("timeline_zoom") or 1.0),
            timeline_anchor_frame=int(data.get("timeline_anchor_frame") or 0),
            playhead_frame=int(data.get("playhead_frame") or 0),
            sides_swapped=bool(data.get("sides_swapped", False)),
            start_time=data.get("start_time") or None,
            court=data.get("court") or None,
            source=data.get("source") if isinstance(data.get("source"), dict) else None,
            schema_version=int(data.get("schema_version", SCHEMA_VERSION)),
        )
        m._sort_events()
        # Legacy matches gain their wall-clock times the first time they
        # are read. Only fills what is missing, so an event that already
        # carries one is never second-guessed.
        m.backfill_event_times()
        m._recompute_states()
        return m

    @classmethod
    def load(cls, path: str | Path) -> "Match":
        """Read a match, without racing a save of the same one.

        Takes the same per-file lock the save takes. On Windows the
        atomic replace in `save` cannot swap a file that is open, and a
        reader that opens during the swap gets a PermissionError - so
        without this, fixing the corruption would only have traded it
        for an occasional 500 on a match that was being written.

        The retry is for writers this process does not know about: a
        maintenance script, or a second worker. Three attempts a few
        milliseconds apart covers a replace; anything longer is a real
        problem and should surface as itself.
        """
        return cls.from_dict(cls.read_json(path))

    @staticmethod
    def read_json(path: str | Path) -> dict[str, Any]:
        """The raw `match.json`, read under the same lock as [load].

        For callers that want one field out of many matches - the
        opponent list reads every match a team has played - and should
        not pay for replaying each one's events to get it.
        """
        p = Path(path)
        with _save_lock(p):
            last: OSError | None = None
            for attempt in range(3):
                try:
                    with open(p, "r", encoding="utf-8") as f:
                        return json.load(f)
                except PermissionError as exc:
                    last = exc
                    time.sleep(0.02 * (attempt + 1))
            raise last if last else OSError(f"could not read {p}")

    def save(self, path: str | Path) -> None:
        """Write the match, atomically and one writer at a time.

        Two things save a match at once more often than it looks.
        Reading one writes it - `GET` persists clips the scan just
        discovered - and the editor writes its own view and playhead as
        they change. Uvicorn runs these handlers in a thread pool, so
        two of them land on the same file concurrently.

        Written in place with `open(..., "w")` that is a corrupt match:
        both writers truncate, both write from their own offset, and the
        shorter one leaves the tail of the longer one behind it. The
        result parses as "Extra data" and the match will not open at
        all - which is exactly what happened to a match mid-edit.

        So: serialize first, take the lock for this path, write a
        neighbouring temp file, and `os.replace` it over the target.
        The replace is atomic, so a reader sees the old file or the new
        one and never a half-written one. Last writer wins, which is
        the same outcome as before minus the corruption.
        """
        p = Path(path)
        p.parent.mkdir(parents=True, exist_ok=True)
        payload = json.dumps(self.to_dict(), indent=2)
        # Named per thread: two writers must not share a temp file
        # either, or they are back to interleaving in a different file.
        tmp = p.with_name(f"{p.name}.tmp-{os.getpid()}-{threading.get_ident()}")
        with _save_lock(p):
            try:
                tmp.write_text(payload, encoding="utf-8")
                # Windows refuses to replace a file anything has open,
                # and something transiently does: a virus scanner or the
                # search indexer opening the file that was just written.
                # It clears in milliseconds, so retry rather than fail a
                # save the user will not know to repeat.
                last: OSError | None = None
                for attempt in range(4):
                    try:
                        os.replace(tmp, p)
                        last = None
                        break
                    except PermissionError as exc:
                        last = exc
                        time.sleep(0.02 * (attempt + 1))
                if last is not None:
                    raise last
            finally:
                if tmp.exists():
                    tmp.unlink(missing_ok=True)


# One lock per match file, so concurrent saves of the SAME match queue
# up while saves of different matches stay parallel. Keyed by resolved
# path; a handful of matches are open in a session, so the map never
# grows to anything worth pruning.
_SAVE_LOCKS: dict[str, threading.Lock] = {}
_SAVE_LOCKS_GUARD = threading.Lock()


def _save_lock(path: Path) -> threading.Lock:
    key = str(path.resolve()).lower() if os.name == "nt" else str(path.resolve())
    with _SAVE_LOCKS_GUARD:
        lock = _SAVE_LOCKS.get(key)
        if lock is None:
            lock = threading.Lock()
            _SAVE_LOCKS[key] = lock
        return lock


def _opt_float(value: Any) -> Optional[float]:
    """Float, or None for null / blank / unparseable.

    Tolerant on purpose: these fields are hand-editable in match.json,
    and a typo there should fall back to the default rather than make
    the whole match unloadable.
    """
    if value is None or value == "":
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        logger.warning("ignoring non-numeric reel padding value %r", value)
        return None


def _event_references_clip(event: MatchEvent, clip_id: str) -> bool:
    if isinstance(event, ClipTransitionEvent):
        return event.from_clip_id == clip_id or event.to_clip_id == clip_id
    return event.clip_id == clip_id


def new_clip_id() -> str:
    return uuid.uuid4().hex[:8]
