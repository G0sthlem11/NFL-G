"""Symboles de playoffs du classement (app/data/clinch.py), sans réseau."""
import polars as pl

from app.data import clinch
from app.data.standings import compute_standings
from tests.test_standings import TEAMS, division, games


def entry(abbr, code=None, seed=None):
    stats = [{"name": "wins", "displayValue": "9"}]
    if code:
        stats.append({"name": "clincher", "displayValue": code})
    if seed:
        stats.append({"name": "playoffSeed", "displayValue": seed})
    return {"team": {"abbreviation": abbr}, "stats": stats}


def codes(**k):
    return pl.DataFrame({"team": list(k), "code": list(k.values()), "seed": [None] * len(k)}, schema=clinch.SCHEMA)


def seeds(**k):
    return pl.DataFrame({"team": list(k), "code": [None] * len(k), "seed": list(k.values())}, schema=clinch.SCHEMA)


def ranks(schedules, table):
    out = clinch.apply(compute_standings(schedules, TEAMS), table, schedules)
    order = sorted((r for d in out for r in d.rows if r.conference == "AFC"), key=lambda r: r.conf_rank)
    return [r.team for r in order], [r.team for r in division(out, "AFC East").rows]


def rows(schedules, table):
    out = clinch.apply(compute_standings(schedules, TEAMS), table, schedules)
    return {r.team: (r.clinch, r.star) for d in out for r in d.rows}


def test_parse_reads_known_codes_and_maps_abbreviations():
    payload = {"children": [{"children": [
        {"standings": {"entries": [entry("WSH", "e", "14"), entry("LAR", "x", "5"), entry("SF", "*", "1")]}},
        {"standings": {"entries": [entry("BUF", None, "2"), entry("NE", "?")]}},  # sans statut, ou code inconnu
    ]}]}
    assert clinch.parse(payload).rows() == [
        ("WAS", "e", 14), ("LA", "x", 5), ("SF", "*", 1), ("BUF", None, 2), ("NE", None, None)]
    assert clinch.parse({}).is_empty()


def test_status_and_top_seed():
    r = rows(games(("BBB", "AAA", 10, 20, "REG")), codes(AAA="*", BBB="e", CCC="y", DDD="z"))
    assert r["AAA"] == ("division", "seed")
    assert r["BBB"] == ("out", None)
    assert r["CCC"] == ("playoffs", None)
    assert r["DDD"] == ("division", None)


def test_star_goes_to_the_champion_once_the_final_is_played():
    pending = games(("CCC", "AAA", None, None, "CON"))
    assert rows(pending, codes(AAA="*", CCC="y"))["AAA"] == ("division", "seed")
    played = games(("CCC", "AAA", 24, 20, "CON"))
    r = rows(played, codes(AAA="*", CCC="y"))
    assert r["CCC"] == ("playoffs", "champion")
    assert r["AAA"] == ("division", None)


def test_without_espn_no_symbols(monkeypatch):
    def down(*a, **k):
        raise OSError("réseau coupé")
    monkeypatch.setattr(clinch.urllib.request, "urlopen", down)
    table = clinch.load(2026)
    assert table.is_empty()
    assert rows(games(("BBB", "AAA", 10, 20, "REG")), table)["AAA"] == (None, None)


def test_conference_rank_follows_records():
    # DDD, premier de l'AFC North, a perdu : il passe derrière AAA et BBB, mais
    # devant CCC, qui a le même bilan sans être premier de sa division.
    s = games(("CCC", "AAA", 0, 20, "REG"), ("CCC", "BBB", 0, 10, "REG"), ("DDD", "EEE", 0, 3, "REG"))
    assert ranks(s, seeds()) == (["AAA", "BBB", "DDD", "CCC"], ["AAA", "BBB", "CCC"])


def test_official_order_breaks_ties_in_both_views():
    s = games(("CCC", "AAA", 0, 20, "REG"), ("CCC", "BBB", 0, 10, "REG"), ("DDD", "EEE", 0, 3, "REG"))
    assert ranks(s, seeds(AAA=3, BBB=1, CCC=4, DDD=2)) == (["BBB", "AAA", "DDD", "CCC"], ["BBB", "AAA", "CCC"])


def test_official_order_ignored_when_it_contradicts_records():
    s = games(("CCC", "AAA", 0, 20, "REG"), ("CCC", "BBB", 0, 10, "REG"), ("DDD", "EEE", 0, 3, "REG"))
    local = ranks(s, seeds())
    assert ranks(s, seeds(AAA=3, BBB=4, CCC=1, DDD=2)) == local  # CCC a perdu ses deux matchs
    assert ranks(s, seeds(AAA=1, BBB=3, DDD=2)) == local  # rang manquant
