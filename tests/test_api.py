"""Tests de bout en bout de l'API sur une mini-saison fictive (aucun accès réseau).

Les données sont volontairement incomplètes (pas de stats d'équipe, pas de
stats PFR, pas de play-by-play) : l'API doit répondre avec des valeurs
nulles, jamais une erreur.
"""
import polars as pl
import pytest
from fastapi.testclient import TestClient

import app.main as main
from app.data.cache import SeasonCache
from app.data.repository import NflRepository


def fake_season(season: int) -> dict[str, pl.DataFrame]:
    schedules = pl.DataFrame({
        "game_id": ["2026_01_AAA_BBB", "2026_02_BBB_AAA"],
        "season": [2026, 2026], "game_type": ["REG", "REG"], "week": [1, 2],
        "gameday": ["2026-09-13", "2026-09-20"], "gametime": ["13:00", "20:20"],
        "away_team": ["AAA", "BBB"], "home_team": ["BBB", "AAA"],
        "away_score": [24, None], "home_score": [17, None],
        "overtime": [0, None], "stadium": ["Stade B", None], "roof": ["dome", None],
        "temp": [None, None], "wind": [None, None], "div_game": [1, 1],
    }, schema_overrides={"away_score": pl.Int64, "home_score": pl.Int64, "overtime": pl.Int64,
                         "temp": pl.Int64, "wind": pl.Int64})
    teams = pl.DataFrame({
        "team_abbr": ["AAA", "BBB"], "team_name": ["Alpha", "Bravo"], "team_nick": ["A", "B"],
        "team_conf": ["AFC", "AFC"], "team_division": ["AFC East", "AFC East"],
        "team_color": ["#112233", "#445566"], "team_color2": ["#ffffff", "#000000"],
    })
    player_stats = pl.DataFrame({
        "player_id": ["P1"], "player_display_name": ["Alpha Passeur"], "position": ["QB"],
        "position_group": ["QB"], "headshot_url": [None], "season": [2026], "week": [1],
        "game_id": ["2026_01_AAA_BBB"], "team": ["AAA"], "completions": [20], "attempts": [30],
        "passing_yards": [250],
    })
    rosters = pl.DataFrame({
        "season": [2026, 2026], "week": [2, 2], "team": ["AAA", "AAA"], "gsis_id": ["P1", "P2"],
        "full_name": ["Alpha Passeur", "Alpha Blessé"], "jersey_number": [7, 81],
        "position": ["QB", "WR"], "depth_chart_position": ["QB", "WR"], "status": ["ACT", "RES"],
        "status_description_abbr": ["A01", "R01"], "height": [75, 72], "weight": [220, 200],
        "birth_date": ["2001-10-03", "2000-01-01"], "years_exp": [3, 0], "college": ["Ohio State", None],
        "draft_number": [2, None],
    })
    return {"schedules": schedules, "teams": teams, "player_stats": player_stats, "rosters": rosters}


@pytest.fixture()
def client(tmp_path, monkeypatch):
    cache = SeasonCache(2026, data_dir=tmp_path, downloader=fake_season,
                        datasets=("schedules", "teams", "player_stats", "rosters"))
    monkeypatch.setattr(main, "repo", NflRepository(cache))
    return TestClient(main.app)


def test_rosters(client):
    idx = client.get("/api/rosters").json()
    assert [(t["team"], t["active_count"], t["reserve_count"], t["wins"]) for t in idx["teams"]] == [
        ("AAA", 1, 1, 1), ("BBB", 0, 0, 0)]
    # Pas de depth chart dans la mini-saison : tri par numéro, sans titulaire.
    aaa = client.get("/api/rosters/aaa").json()
    assert aaa["name"] == "Alpha" and aaa["depth_chart_at"] is None and aaa["roster_week"] == 2
    qb = aaa["units"][0]["groups"][0]["players"][0]
    assert (qb["player_id"], qb["starter"], qb["has_page"], qb["draft_pick"]) == ("P1", False, True, 2)
    assert aaa["out"][0]["players"][0]["status_label"] == "IR"
    assert client.get("/api/rosters/BBB").json()["units"] == []
    assert client.get("/api/rosters/ZZZ").status_code == 404


def test_meta_and_week(client):
    meta = client.get("/api/meta").json()
    assert meta["season"] == 2026 and meta["current_week"] == 1
    games = client.get("/api/weeks/1").json()
    assert games[0]["status"] == "final" and games[0]["quarters"] == []
    assert games[0]["kickoff_paris"].startswith("2026-09-13T19:00")
    assert client.get("/api/weeks/2").json()[0]["status"] == "scheduled"
    assert client.get("/api/weeks/9").status_code == 404


def test_game_with_missing_data_does_not_fail(client):
    d = client.get("/api/games/2026_01_AAA_BBB").json()
    assert d["away_stats"]["total_yards"] is None
    k = d["key_players"]
    assert (k["away"]["team"], k["home"]["team"]) == ("AAA", "BBB")
    assert [q["name"] for q in k["away"]["quarterbacks"]] == ["Alpha Passeur"]
    assert "passing_tds" not in k["away"]["quarterbacks"][0]  # champ vide : pas envoyé
    assert k["home"] == {"team": "BBB", "quarterbacks": [], "offense": [], "offensive_line": [],
                         "defense": [], "kickers": []}
    # Pas de pfr_def dans cette mini-saison : score défensif sans pressions.
    assert k["pressures_available"] is False and k["weights"]["defense"]["tackles"] == 1
    assert k["snaps_available"] is False
    assert client.get("/api/games/inconnu").status_code == 404


def test_standings_and_player(client):
    rows = client.get("/api/standings").json()[0]["rows"]
    assert [(r["team"], r["wins"]) for r in rows] == [("AAA", 1), ("BBB", 0)]
    p = client.get("/api/players/P1").json()
    assert p["games_played"] == 1 and p["games"][0]["result"] == "V"
    assert p["games"][0]["home"] is False and p["games"][0]["opponent"] == "BBB"
    assert client.get("/api/players/P9").status_code == 404


def test_front_is_served(client):
    r = client.get("/")
    assert r.status_code == 200 and "NFL Gameday" in r.text
    assert client.get("/favicon.svg").status_code == 200
    assert 'mode: "api"' in client.get("/config.js").text
    assert client.get("/api/inconnu").status_code == 404


def test_manifest_served_with_manifest_content_type(client):
    r = client.get("/manifest.webmanifest")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("application/manifest+json")


def test_mvp_reference_adds_previous_season_early(tmp_path):
    """Peu de matchs joués : la saison précédente complète les distributions du MVP."""
    def with_prev(season):
        frames = fake_season(season)
        frames["prev_player_stats"] = pl.DataFrame({
            "player_id": ["OLD"], "player_display_name": ["Ancien"], "position": ["WR"], "team": ["AAA"],
            "game_id": ["2025_10_AAA_BBB"], "receptions": [6], "receiving_yards": [140],
        })
        return frames

    cache = SeasonCache(2026, data_dir=tmp_path, downloader=with_prev,
                        datasets=("schedules", "teams", "player_stats", "prev_player_stats"))
    scale = NflRepository(cache).mvp_scale()
    assert scale.seasons == (2025, 2026)
    # Ligne 2025 (WR, 140 yds) + QB 2026 de la mini-saison (250 yds -> 0,4 × 250 = 100).
    assert scale.sorted["offense"] == [140.0] and scale.sorted["qb"] == [100.0]


def test_stats_pending_and_export_status(tmp_path, monkeypatch):
    """Match terminé sans stats de joueurs : signalé à l'API et dans l'état d'export."""
    from app.export import status

    def without_stats(season):
        frames = fake_season(season)
        frames["player_stats"] = frames["player_stats"].with_columns(pl.lit("2026_99_X_Y").alias("game_id"))
        return frames

    cache = SeasonCache(2026, data_dir=tmp_path, downloader=without_stats,
                        datasets=("schedules", "teams", "player_stats"))
    repo = NflRepository(cache)
    monkeypatch.setattr(main, "repo", repo)
    client = TestClient(main.app)
    g1, = client.get("/api/weeks/1").json()
    g2, = client.get("/api/weeks/2").json()
    assert (g1["status"], g1["stats_pending"]) == ("final", True)
    assert (g2["status"], g2["stats_pending"]) == ("scheduled", False)  # à venir : pas « en attente »
    st = status(repo)
    assert st["season"] == 2026 and st["exported_at"]
    by_id = {g["game_id"]: g for g in st["games"]}
    assert by_id["2026_01_AAA_BBB"] == {"game_id": "2026_01_AAA_BBB", "label": "AAA @ BBB, Week 1",
                                        "kickoff_utc": "2026-09-13T17:00:00+00:00", "final": True,
                                        "stats_pending": True}


def test_game_with_stats_is_not_pending(client):
    assert client.get("/api/weeks/1").json()[0]["stats_pending"] is False


def test_best_team(client):
    b = client.get("/api/best/1").json()
    assert [(p["slot"], p["name"]) for p in b["offense"]] == [("QB", "Alpha Passeur")]
    assert client.get("/api/best/2").json()["offense"] == []  # pas encore jouée
    assert client.get("/api/best/season").json()["week"] is None
    assert client.get("/api/best/40").status_code == 404


def test_madden_ratings_only_for_their_season(client, tmp_path, monkeypatch):
    path = tmp_path / "madden.json"
    monkeypatch.setattr("app.data.repository.MADDEN_PATH", path)
    assert client.get("/api/madden").json()["ratings"] == {}  # fichier absent
    path.write_text('{"season": 2026, "update": "Week 6", "ratings": {"P1": 91}}', encoding="utf-8")
    assert client.get("/api/madden").json()["ratings"] == {"P1": 91}
    path.write_text('{"season": 2025, "ratings": {"P1": 91}}', encoding="utf-8")
    assert client.get("/api/madden").json()["ratings"] == {}


def test_player_page_shows_current_team_and_ranking_position(client, monkeypatch):
    p = client.get("/api/players/P1").json()
    assert (p["teams"], p["slot"]) == (["AAA"], "QB")
    # Passé chez BBB sans y avoir encore joué.
    monkeypatch.setattr("app.data.repository.current_teams", lambda rosters: {"P1": "BBB"})
    assert client.get("/api/players/P1").json()["teams"] == ["AAA", "BBB"]


def test_manifest_leaves_android_navigation_bar_to_the_phone_theme(client):
    # Une couleur ici serait figée dans l'app installée, en clair comme en sombre.
    m = client.get("/manifest.webmanifest").json()
    assert "theme_color" not in m
    assert m["display"] == "standalone" and len(m["icons"]) == 3
