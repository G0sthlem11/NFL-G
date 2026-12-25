"""Équipe type : formation, meilleurs de la semaine et de la saison, ligne offensive en bloc."""
import polars as pl
from tests.test_rankings import roster, stat

from app.data.best import compute_best
from app.data.key_players import DEFAULTS


def df(rows):
    return pl.DataFrame(rows, infer_schema_length=None) if rows else pl.DataFrame()


def team(abbr, opp, week, rush, sacks, hits=0):
    return {"game_id": f"2026_{week:02d}_AAA_BBB", "week": week, "team": abbr, "opponent_team": opp,
            "rushing_yards": rush, "sacks_suffered": sacks, "def_qb_hits": hits}


def best(week, stats, snaps=(), players=(), teams=(), pfr=None, rosters=()):
    return compute_best(2026, week, df(stats), df(list(snaps)), df(list(players)), pfr, df(list(teams)),
                        df(list(rosters)), cfg=DEFAULTS)


def slots(players):
    return [(p.slot, p.player_id) for p in players]


def test_week_takes_the_best_of_each_position():
    stats = [stat(f"WR{i}", "AAA", "WR", 1, receiving_yards=10 * i) for i in range(1, 6)]
    stats += [stat("QB1", "AAA", "QB", 1, passing_yards=300, attempts=30), stat("RB1", "BBB", "RB", 1, rushing_yards=90)]
    stats += [stat("WR1", "AAA", "WR", 2, receiving_yards=500)]  # autre semaine : ne compte pas
    stats += [stat(f"CB{i}", "BBB", "CB", 1, def_tackles_solo=i) for i in range(1, 5)]
    b = best(1, stats)
    assert slots(b.offense) == [("QB", "QB1"), ("RB", "RB1"), ("WR", "WR5"), ("WR", "WR4"), ("WR", "WR3")]
    assert slots(b.defense) == [("CB", "CB4"), ("CB", "CB3"), ("CB", "CB2")]
    assert b.offense[2].score == 50 and b.line is None


def test_season_needs_half_of_the_games_and_uses_the_current_team():
    stats = [stat("RB1", "AAA", "RB", w, rushing_yards=80) for w in range(1, 11)]
    stats += [stat("RB2", "AAA", "RB", w, rushing_yards=150) for w in range(1, 5)]  # 4 matchs sur 10
    b = best(None, stats, rosters=[roster("RB1", "BBB")])
    assert b.min_games == 5
    assert [(p.player_id, p.team, p.score, p.rushing_yards) for p in b.offense] == [("RB1", "BBB", 80, 800)]


def test_pressures_count_only_when_every_game_is_covered():
    stats = [stat("E1", "AAA", "DE", 1, def_tackles_solo=2)]
    other = {**stat("E2", "CCC", "DE", 1, def_tackles_solo=3), "game_id": "2026_01_CCC_DDD"}
    pfr = df([{"player_id": "E1", "game_id": "2026_01_AAA_BBB", "week": 1, "pressures": 10.0}])
    season = pl.concat([pfr, pfr.with_columns(pl.lit("2026_02_AAA_BBB").alias("game_id"))])
    e1 = best(1, stats, pfr=season).defense[0]
    assert (e1.score, e1.pressures) == (17, 10)  # celles de la semaine seulement
    b = best(1, stats + [other], pfr=pfr)
    assert not b.pressures and [p.player_id for p in b.defense] == ["E2", "E1"]


def test_offensive_line_is_the_best_unit():
    # AAA court plus, mais concède 4 sacks et 6 QB hits.
    teams = [team("AAA", "BBB", 1, 180, 4, hits=1), team("BBB", "AAA", 1, 150, 1, hits=6)]
    b = best(1, [stat("QB1", "AAA", "QB", 1, attempts=1)], teams=teams)
    assert (b.line.team, b.line.score, b.line.qb_hits) == ("BBB", 130, 1)


def test_week_note_compares_with_the_whole_season():
    # RB1 : 100, 60, 20 yards ; RB2 : 40 chaque semaine. Médiane 40, maximum 100.
    stats = [stat("RB1", "AAA", "RB", w, rushing_yards=y) for w, y in ((1, 100), (2, 60), (3, 20))]
    stats += [stat("RB2", "BBB", "RB", w, rushing_yards=40) for w in (1, 2, 3)]
    assert best(1, stats).offense[0].note == 99  # meilleur match de la saison
    assert best(2, stats).offense[0].note == 73  # 60 + 39 x (60 - 40) / (100 - 40)
    assert best(3, stats).offense[0].note == 60  # match médian


def test_season_note_and_no_note_without_comparison():
    stats = [stat(f"WR{i}", "AAA", "WR", 1, receiving_yards=20 * i) for i in range(1, 6)]
    assert [p.note for p in best(None, stats).offense] == [99, 80, 60]
    one = [stat("RB1", "AAA", "RB", 1, rushing_yards=80)]
    assert best(1, one).offense[0].note is None
