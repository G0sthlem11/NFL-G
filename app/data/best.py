"""Équipe type : les meilleurs joueurs de chaque poste en attaque et en défense,
et la meilleure ligne offensive, sur une semaine ou sur la saison.

Réglages dans la section ``[best]`` de ``key_players.toml``.

1. **Formation** : la plus courante en NFL. Attaque : QB, RB, 3 WR, TE et une
   ligne offensive. Défense (nickel) : 2 EDGE, 2 DT, 2 LB, 3 CB, 2 S.

2. **Joueurs**, ligne offensive exclue : les premiers de leur poste au
   classement (``rankings.py`` : mêmes postes, même score). Semaine : le score
   du match, avec l'équipe du jour. Saison : la moyenne par match, avec
   l'équipe actuelle, à partir de ``season_share`` des matchs joués.
   Les pressions PFR ne comptent dans une semaine que si tous ses matchs sont
   couverts, pour comparer les défenseurs sur les mêmes stats.

3. **Ligne offensive** : aucune stat gratuite ne note un joueur de ligne. On
   retient donc la meilleure ligne en bloc : yards à la course de l'équipe,
   moins ``line_sack`` par sack et ``line_hit`` par QB hit concédés (moyenne par
   match sur la saison).
"""
from __future__ import annotations

from collections import Counter

import polars as pl

from .key_players import canonical_team, load_config
from .models import BestLine, BestPlayer, BestTeam, Rankings
from .rankings import compute_rankings

OFFENSE = {"QB": 1, "RB": 1, "WR": 3, "TE": 1}
DEFENSE = {"EDGE": 2, "DT": 2, "LB": 2, "CB": 3, "S": 2}


def _pick(rankings: Rankings, wanted: dict[str, int], min_games: int, season: bool) -> list[BestPlayer]:
    rows = {p.key: p.rows for p in rankings.positions}
    out = []
    for slot, n in wanted.items():
        for r in [r for r in rows.get(slot, []) if r.games >= min_games][:n]:
            out.append(BestPlayer(**{**r.totals.model_dump(), "team": r.team, "headshot_url": r.headshot_url},
                                  slot=slot, score=r.score_avg if season else r.score_total, games=r.games))
    return out


def best_line(team_stats: pl.DataFrame, cfg: dict) -> list[BestLine]:
    """Lignes offensives, de la meilleure à la moins bonne (moyennes par match)."""
    need = {"game_id", "team", "opponent_team", "rushing_yards", "sacks_suffered", "def_qb_hits"}
    if team_stats.is_empty() or not need <= set(team_stats.columns):
        return []
    b = cfg["best"]
    ts = team_stats.with_columns(pl.col("team", "opponent_team").map_elements(canonical_team, return_dtype=pl.Utf8))
    hits = ts.select("game_id", pl.col("team").alias("opponent_team"), pl.col("def_qb_hits").alias("hits"))
    agg = (ts.join(hits, on=["game_id", "opponent_team"], how="left").group_by("team")
           .agg(pl.len().alias("games"), pl.col("rushing_yards", "sacks_suffered", "hits").fill_null(0).mean()))
    lines = [BestLine(team=r["team"], games=r["games"], rushing_yards=round(r["rushing_yards"], 1),
                      sacks=round(r["sacks_suffered"], 1), qb_hits=round(r["hits"], 1),
                      score=round(r["rushing_yards"] - b["line_sack"] * r["sacks_suffered"] - b["line_hit"] * r["hits"], 1))
             for r in agg.to_dicts()]
    return sorted(lines, key=lambda x: (-x.score, x.team))


def compute_best(season: int, week: int | None, stats: pl.DataFrame, snaps: pl.DataFrame, players: pl.DataFrame,
                 pfr: pl.DataFrame | None, team_stats: pl.DataFrame, rosters: pl.DataFrame,
                 rankings: Rankings | None = None, cfg: dict | None = None) -> BestTeam:
    """``week=None`` : la saison, d'après ``rankings`` (classements déjà calculés)."""
    cfg = cfg or load_config()
    if week is not None:
        stats, snaps, team_stats = (df.filter(pl.col("week") == week) if "week" in df.columns else df
                                    for df in (stats, snaps, team_stats))
        played = set(stats["game_id"].to_list()) if not stats.is_empty() else set()
        if pfr is not None and not (played and played <= set(pfr["game_id"].to_list())):
            pfr = None
        if pfr is not None:
            pfr = pfr.filter(pl.col("game_id").is_in(list(played)))
        one = {**cfg, "rankings": {**cfg["rankings"], "min_games": 1}}
        rankings = compute_rankings(season, stats, snaps, players, pfr, one)
        min_games = 1
    else:
        rankings = rankings or compute_rankings(season, stats, snaps, players, pfr, cfg, rosters=rosters)
        per_team = Counter()
        if not stats.is_empty():
            per_team.update(t for t, _ in stats.select("team", "game_id").unique().iter_rows())
        min_games = max(1, -(-max(per_team.values(), default=0) * cfg["best"]["season_share"] // 1))

    lines = best_line(team_stats, cfg)
    return BestTeam(season=season, week=week, min_games=int(min_games), pressures=pfr is not None,
                    offense=_pick(rankings, OFFENSE, min_games, week is None),
                    defense=_pick(rankings, DEFENSE, min_games, week is None),
                    line=lines[0] if lines else None)
