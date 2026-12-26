"""Classements par poste : poste, joueurs classés, équipe actuelle, moyenne par match."""
import polars as pl

from app.data.key_players import DEFAULTS
from app.data.rankings import compute_rankings, games_needed, resolve_group

TEAMS = ("AAA", "BBB")


def stat(pid, team, position, week, **stats):
    return {"player_id": pid, "player_display_name": pid, "position": position, "team": team,
            "game_id": f"2026_{week:02d}_AAA_BBB", "week": week, "season": 2026, **stats}


def snap(pid, team, position, week, off=0, deff=0):
    return {"game_id": f"2026_{week:02d}_AAA_BBB", "week": week, "player": pid, "pfr_player_id": f"pfr_{pid}",
            "position": position, "team": team, "offense_snaps": float(off), "defense_snaps": float(deff),
            "st_snaps": 0.0}


def player(pid, position, pff=None, ngs=None):
    return {"gsis_id": pid, "pfr_id": f"pfr_{pid}", "display_name": pid, "position": position,
            "ngs_position": ngs, "pff_position": pff}


def rank(stats, snaps, players, cfg=None, rosters=()):
    df = lambda rows: pl.DataFrame(rows, infer_schema_length=None) if rows else pl.DataFrame()  # noqa: E731
    return {p.key: p for p in compute_rankings(2026, df(stats), df(snaps), df(players), None, cfg or DEFAULTS,
                                               rosters=df(list(rosters))).positions}


def ids(pos):
    return [r.player_id for r in pos.rows]


def test_position_sources_in_priority_order():
    # pff_position sépare le pass rusher (ED) du linebacker, que « position » confond.
    assert resolve_group({"pff_position": "ED", "position": "LB"}, DEFAULTS) == "EDGE"
    assert resolve_group({"pff_position": "LB", "position": "OLB"}, DEFAULTS) == "LB"
    assert resolve_group({"pff_position": None, "ngs_position": "FK", "position": None}, DEFAULTS) == "K"
    # Code inconnu (rôle de special teams) : source suivante.
    assert resolve_group({"ngs_position": "KL4", "position": "LB"}, DEFAULTS) == "LB"
    assert resolve_group({"pff_position": "T", "position": "OT"}, DEFAULTS) is None


def test_several_players_of_a_team_are_ranked():
    stats = [stat("WR1", "AAA", "WR", w, receiving_yards=50) for w in range(1, 5)]
    stats += [stat("WR2", "AAA", "WR", w, receiving_yards=120) for w in range(1, 5)]
    stats += [stat("WR3", "BBB", "WR", w, receiving_yards=80) for w in range(1, 5)]
    snaps = [snap("WR1", "AAA", "WR", w, off=60) for w in range(1, 5)]
    r = rank(stats, snaps, [player(p, "WR") for p in ("WR1", "WR2", "WR3")])
    assert [(x.player_id, x.team) for x in r["WR"].rows] == [("WR2", "AAA"), ("WR3", "BBB"), ("WR1", "AAA")]
    assert r["WR"].rows[2].snaps == 240


def roster(pid, team, status="ACT"):
    return {"gsis_id": pid, "team": team, "status": status}


def test_traded_player_counts_for_his_current_team():
    # LB1 a surtout joué pour AAA ; LB2 est libéré ; LB3 est blessé.
    stats = [stat("LB1", "AAA", "LB", w, def_tackles_solo=5) for w in range(1, 4)]
    stats += [stat("LB1", "BBB", "LB", 4, def_tackles_solo=5)]
    stats += [stat("LB2", "AAA", "LB", w, def_tackles_solo=2) for w in range(1, 5)]
    stats += [stat("LB3", "BBB", "LB", w, def_tackles_solo=1) for w in range(1, 5)]
    r = rank(stats, [], [player(p, "LB") for p in ("LB1", "LB2", "LB3")],
             rosters=[roster("LB1", "BBB"), roster("LB1", "AAA", "CUT"), roster("LB2", "BBB", "CUT"),
                      roster("LB3", "BBB", "RES")])
    assert [(x.player_id, x.team) for x in r["LB"].rows] == [("LB1", "BBB"), ("LB2", "AAA"), ("LB3", "BBB")]
    assert (r["LB"].rows[0].games, r["LB"].rows[0].totals.tackles) == (4, 20)  # toute sa saison


def test_few_games_only_fill_a_short_position():
    stats = [stat("WR1", "AAA", "WR", w, receiving_yards=50) for w in range(1, 7)]
    stats += [stat("WR2", "AAA", "WR", w, receiving_yards=40) for w in range(1, 7)]
    stats += [stat("WR3", "BBB", "WR", 1, receiving_yards=200)]
    players = [player(p, "WR") for p in ("WR1", "WR2", "WR3")]
    cfg = lambda top: {**DEFAULTS, "rankings": {**DEFAULTS["rankings"], "top": top}}  # noqa: E731
    assert ids(rank(stats, [], players, cfg(3))["WR"]) == ["WR1", "WR2", "WR3"]
    # Tous les joueurs avec assez de matchs restent : le top dépend de la stat affichée.
    assert ids(rank(stats, [], players, cfg(1))["WR"]) == ["WR1", "WR2"]


def test_ranked_on_average_with_few_games_last():
    # WR_A : 6 matchs à 100 ; WR_B : 2 matchs à 150 (sous le minimum) ; moyenne, pas total.
    stats = [stat("WR_A", "AAA", "WR", w, receiving_yards=100) for w in range(1, 7)]
    stats += [stat("WR_B", "BBB", "WR", w, receiving_yards=150) for w in range(1, 3)]
    snaps = [snap("WR_A", "AAA", "WR", w, off=50) for w in range(1, 7)]
    snaps += [snap("WR_B", "BBB", "WR", w, off=50) for w in range(1, 3)]
    r = rank(stats, snaps, [player("WR_A", "WR", "WR"), player("WR_B", "WR", "WR")])
    rows = r["WR"].rows
    assert ids(r["WR"]) == ["WR_A", "WR_B"]
    assert (rows[0].eligible, rows[1].eligible) == (True, False)
    assert (rows[0].score_avg, rows[0].score_total) == (100.0, 600.0)
    assert [x.rank for x in rows] == [1, 2]

    cfg = {**DEFAULTS, "rankings": {**DEFAULTS["rankings"], "min_share": 0.3}}
    r = rank(stats, snaps, [player("WR_A", "WR", "WR"), player("WR_B", "WR", "WR")], cfg)
    assert ids(r["WR"]) == ["WR_B", "WR_A"]  # 150 de moyenne > 100


def test_games_played_count_snaps_without_stats():
    # 4 matchs joués (snaps), stats dans 2 seulement : moyenne sur 4.
    stats = [stat("CB1", "AAA", "CB", w, def_pass_defended=2) for w in (1, 2)]
    snaps = [snap("CB1", "AAA", "CB", w, deff=60) for w in range(1, 5)]
    r = rank(stats, snaps, [player("CB1", "CB", "CB")])
    row = r["CB"].rows[0]
    assert row.games == 4 and row.score_total == 12.0 and row.score_avg == 3.0


def test_kicker_by_games_played_and_kicker_score():
    stats = [stat("K1", "AAA", "K", w, fg_made=2, fg_att=2, pat_made=1, pat_att=1, fg_long=48) for w in range(1, 5)]
    stats += [stat("K2", "AAA", "K", 5, fg_made=1, fg_att=1, fg_made_50_59=1, fg_long=55)]
    r = rank(stats, [], [player("K1", "K", None, "FK"), player("K2", "K", "K")])
    row = r["K"].rows[0]
    assert ids(r["K"]) == ["K1", "K2"] and row.games == 4 and row.snaps is None
    assert row.score_avg == 7.0  # 3 × 2 FG + 1 XP
    assert (row.totals.fg_made, row.totals.fg_att, row.totals.fg_long, row.totals.pat_made) == (8, 8, 48, 4)


def test_cornerback_tackles_count_half():
    # CB1 plaque beaucoup, CB2 défend des passes ; un safety garde le barème commun.
    stats = [stat("CB1", "AAA", "CB", w, def_tackles_solo=8) for w in range(1, 5)]
    stats += [stat("CB2", "BBB", "CB", w, def_tackles_solo=1, def_pass_defended=2) for w in range(1, 5)]
    stats += [stat("S1", "AAA", "S", w, def_tackles_solo=8) for w in range(1, 5)]
    r = rank(stats, [], [player("CB1", "CB"), player("CB2", "CB"), player("S1", "S")])
    assert [(x.player_id, x.score_avg) for x in r["CB"].rows] == [("CB2", 6.5), ("CB1", 4.0)]
    assert r["S"].rows[0].score_avg == 8.0


def test_minimum_games_rises_with_the_season():
    assert [games_needed(n, DEFAULTS) for n in range(1, 18)] == [1, 1, 1, 1, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9]
    assert games_needed(21, DEFAULTS) == 9  # playoffs compris


def test_minimum_games_applies_to_every_position():
    # Un joueur vu 2 fois mène après 4 matchs, plus après 5.
    for pos, col in (("QB", "passing_yards"), ("TE", "receiving_yards"), ("S", "def_pass_defended"), ("K", "fg_made")):
        def after(n):
            stats = [stat("P1", "AAA", pos, w, **{col: 10}) for w in range(1, n + 1)]
            stats += [stat("P2", "BBB", pos, w, **{col: 50}) for w in (1, 2)]
            return rank(stats, [], [player("P1", pos), player("P2", pos)])[pos]
        assert ids(after(4)) == ["P2", "P1"]
        assert ids(after(5)) == ["P1", "P2"] and not after(5).rows[1].eligible
