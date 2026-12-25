"""Which of VME's clubs an outside name means - "NW Juniors 16 Select
Blue" on an AES schedule is the club "NW Jrs.".

Names are first brought to one form (`normalize`):
  - lower case, punctuation gone;
  - common spellings made one: "northwest"/"north west" -> "nw",
    "juniors"/"junior"/"jr" -> "jrs", "academy" -> "acad";
  - the team inside the club dropped: ages ("16", "16U", "15s", "U17"),
    colours and levels ("Select", "Elite", "Black", "Blue"...);
  - filler dropped: "volleyball", "vbc", "vb", "club", "the".
Then each club is scored against that (`score`): the share of words in
common, blended with how alike the two strings read, so "NW Jrs" and
"NW Juniors" match and "Prism" doesn't match "Prime". The best club at
or above THRESHOLD is proposed; the preview still lets the user pick
another or none.

Pure functions, no I/O: the caller passes the clubs.
"""

from __future__ import annotations

import re
from difflib import SequenceMatcher
from typing import Iterable, Optional, Sequence

THRESHOLD = 0.6

_SPELLINGS = [
    (r"\bnorth\s*west(ern)?\b", "nw"),
    (r"\bsouth\s*west(ern)?\b", "sw"),
    (r"\bnorth\s*east(ern)?\b", "ne"),
    (r"\bsouth\s*east(ern)?\b", "se"),
    (r"\bjuniors?\b|\bjrs?\b", "jrs"),
    (r"\bacademy\b", "acad"),
    (r"\bsaint\b|\bst\b", "st"),
    (r"\bmount\b|\bmt\b", "mt"),
]

_TEAM_WORDS = {
    # levels
    # (only words that name a level, never a club: "Prime Time", "Power VBC")
    "select", "elite", "premier", "national", "nationals", "regional", "travel", "club", "open",
    "gold", "silver", "bronze", "platinum",
    # colours
    "black", "blue", "grey", "gray", "red", "white", "green", "orange", "purple", "pink",
    "navy", "teal", "maroon", "yellow", "royal", "crimson", "sky",
    # filler
    "volleyball", "vbc", "vb", "vc", "the", "team", "girls", "boys",
}

_AGE = re.compile(r"^(?:u?\d{1,2}(?:u|s|ish)?|\d{1,2}u)$")


def normalize(name: str) -> str:
    s = (name or "").lower()
    s = re.sub(r"[^\w\s]", " ", s)
    for pattern, repl in _SPELLINGS:
        s = re.sub(pattern, repl, s)
    words = [w for w in s.split() if w not in _TEAM_WORDS and not _AGE.match(w)]
    return " ".join(words)


def score(a: str, b: str) -> float:
    """0..1: how likely two names mean the same club."""
    na, nb = normalize(a), normalize(b)
    if not na or not nb:
        return 0.0
    if na == nb:
        return 1.0
    wa, wb = set(na.split()), set(nb.split())
    overlap = len(wa & wb) / len(wa | wb)
    # One name all inside the other ("nw jrs" in "nw jrs seattle").
    if wa <= wb or wb <= wa:
        overlap = max(overlap, 0.8)
    ratio = SequenceMatcher(None, na, nb).ratio()
    return round(0.6 * overlap + 0.4 * ratio, 3)


def best(name: str, clubs: Iterable, names: Optional[Sequence[str]] = None):
    """(club, score) of the most similar club, or (None, best score)
    when none reaches THRESHOLD. A club is anything with `.name`;
    `names`, when given, are extra spellings to try per club (same order)."""
    top, top_score = None, 0.0
    for i, club in enumerate(clubs):
        candidates = [club.name] + ([names[i]] if names and names[i] else [])
        s = max(score(name, c) for c in candidates)
        if s > top_score:
            top, top_score = club, s
    return (top, top_score) if top_score >= THRESHOLD else (None, top_score)
