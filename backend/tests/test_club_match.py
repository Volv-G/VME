"""Matching an outside team or club name to one of VME's clubs."""

from dataclasses import dataclass

from app.library.club_match import best, normalize, score


@dataclass
class C:
    name: str


CLUBS = [C("NW Jrs."), C("Ignite"), C("Prism")]


def test_normalize_drops_the_team_and_unifies_spellings():
    assert normalize("NW Juniors 16 Select Blue") == "nw jrs"
    assert normalize("Northwest Jrs. 15s Black") == "nw jrs"
    assert normalize("NW Jrs.") == "nw jrs"
    assert normalize("Prism Volleyball Club 14U") == "prism"
    assert normalize("Ignite VBC 17 Elite") == "ignite"


def test_same_club_spelled_differently_scores_high():
    assert score("NW Juniors 16 Select Blue", "NW Jrs.") == 1.0
    assert score("Northwest Juniors", "NW Jrs.") == 1.0


def test_different_clubs_score_low():
    assert score("Prime Time 16", "Prism") < 0.6
    assert score("Seattle Juniors 15", "NW Jrs.") < 0.6


def test_best_finds_the_existing_club():
    club, s = best("NW Juniors 15 Select Black", CLUBS)
    assert club.name == "NW Jrs." and s == 1.0
    club, s = best("Prism Volleyball 16 Purple", CLUBS)
    assert club.name == "Prism"


def test_no_good_match_proposes_none():
    club, s = best("Rain City 16 Red", CLUBS)
    assert club is None and s < 0.6


def test_a_longer_name_for_the_same_club_still_matches():
    club, _ = best("Ignite Volleyball Academy Washington 16", CLUBS)
    assert club.name == "Ignite"


def test_club_names_that_look_like_levels_are_kept():
    assert normalize("Prime Time 16 Black") == "prime time"
    assert normalize("Power VBC 15") == "power"
