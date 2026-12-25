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

4. **Note maison** sur 99, calculée poste par poste (rien à voir avec les notes
   Madden). Semaine : 99 = le meilleur match de la saison à ce poste,
   ``note_base`` (60) = le match médian d'un joueur du top 50. Saison : 99 = la
   meilleure moyenne du poste, 60 = la moyenne médiane du top 50. Entre les deux,
   la note est proportionnelle au score. La ligne offensive suit la même règle,
   comparée à toutes les lignes. Une note de semaine peut donc baisser un peu si un
   meilleur match est joué plus tard dans la saison.
"""
from __future__ import annotations

from collections import Counter
from statistics import median

import polars as pl

from .key_players import canonical_team, load_config
from .models import BestLine, BestPlayer, BestTeam, Rankings
from .normalize import to_player_line
from .rankings import _line_score, compute_rankings

OFFENSE = {"QB": 1, "RB": 1, "WR": 3, "TE": 1}
DEFENSE = {"EDGE": 2, "DT": 2, "LB": 2, "CB": 3, "S": 2}


# Échelle d'un poste : (score médian, meilleur score).
Scales = dict[str, tuple[float, float]]


def note(score: float, scale: tuple[float, float] | None, base: float) -> int | None:
    """Note sur 99 ; None sans comparaison possible."""
    if scale is None or scale[1] <= scale[0]:
        return None
    mid, top = scale
    return max(1, min(99, round(base + (99 - base) * (score - mid) / (top - mid))))


def week_scales(season: int, stats: pl.DataFrame, snaps: pl.DataFrame, players: pl.DataFrame,
                pfr: pl.DataFrame | None, team_stats: pl.DataFrame, cfg: dict) -> Scales:
    """Échelle des scores d'un match, par poste, sur toute la saison. Avec les
    pressions (``pfr``), seuls les matchs couverts servent de référence en défense."""
    if stats.is_empty():
        return {}
    rk = cfg["rankings"]
    rankings = compute_rankings(season, stats, snaps, players, pfr, {**cfg, "rankings": {**rk, "min_games": 1}})
    press: dict[tuple[str, str], float] = {}
    covered: set[str] = set()
    if pfr is not None and not pfr.is_empty():
        covered = set(pfr["game_id"].to_list())
        for pid, gid, v in pfr.select("player_id", "game_id", "pressures").iter_rows():
            press[(pid, gid)] = press.get((pid, gid), 0.0) + (v or 0.0)
    by_player = {k[0]: df.to_dicts() for k, df in stats.partition_by("player_id", as_dict=True).items()}
    out: Scales = {}
    for p in rankings.positions:
        regulars = {r.player_id for r in sorted(p.rows, key=lambda r: (r.games < rk["min_games"], r.rank))[:rk["top"]]}
        usual, best = [], None
        for r in p.rows:
            for row in by_player[r.player_id]:
                gid = row["game_id"]
                if p.score == "defense" and pfr is not None and gid not in covered:
                    continue
                line = to_player_line(row).model_copy(update={"pressures": press.get((r.player_id, gid))})
                s = _line_score(line, p.score, cfg, gid in covered)
                best = s if best is None else max(best, s)
                if r.player_id in regulars:
                    usual.append(s)
        if usual:
            out[p.key] = (median(usual), best)
    if "week" in team_stats.columns:
        scores = [x.score for _, df in team_stats.group_by("week") for x in best_line(df, cfg)]
        if scores:
            out["OL"] = (median(scores), max(scores))
    return out


def season_scales(rankings: Rankings, lines: list[BestLine], min_games: int, top: int) -> Scales:
    """Échelle des moyennes par match, par poste, parmi les joueurs éligibles."""
    out: Scales = {}
    for p in rankings.positions:
        scores = [r.score_avg for r in p.rows if r.games >= min_games][:top]
        if scores:
            out[p.key] = (median(scores), scores[0])
    if lines:
        out["OL"] = (median(x.score for x in lines), lines[0].score)
    return out


def _pick(rankings: Rankings, wanted: dict[str, int], min_games: int, season: bool, scales: Scales,
          base: float) -> list[BestPlayer]:
    rows = {p.key: p.rows for p in rankings.positions}
    out = []
    for slot, n in wanted.items():
        for r in [r for r in rows.get(slot, []) if r.games >= min_games][:n]:
            score = r.score_avg if season else r.score_total
            out.append(BestPlayer(**{**r.totals.model_dump(), "team": r.team, "headshot_url": r.headshot_url},
                                  slot=slot, score=score, note=note(score, scales.get(slot), base), games=r.games))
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
                 rankings: Rankings | None = None, cfg: dict | None = None, scales=None) -> BestTeam:
    """``week=None`` : la saison, d'après ``rankings`` (classements déjà calculés).
    ``scales(avec_pressions)`` : échelles de ``week_scales`` déjà calculées."""
    cfg = cfg or load_config()
    base = cfg["best"]["note_base"]
    if week is not None:
        full = (stats, snaps, players, pfr, team_stats)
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
        with_press = pfr is not None
        scale = scales(with_press) if scales else week_scales(
            season, *full[:3], full[3] if with_press else None, full[4], cfg)
        lines = best_line(team_stats, cfg)
    else:
        rankings = rankings or compute_rankings(season, stats, snaps, players, pfr, cfg, rosters=rosters)
        per_team = Counter()
        if not stats.is_empty():
            per_team.update(t for t, _ in stats.select("team", "game_id").unique().iter_rows())
        min_games = max(1, -(-max(per_team.values(), default=0) * cfg["best"]["season_share"] // 1))
        lines = best_line(team_stats, cfg)
        scale = season_scales(rankings, lines, min_games, int(cfg["rankings"]["top"]))

    line = lines[0].model_copy(update={"note": note(lines[0].score, scale.get("OL"), base)}) if lines else None
    return BestTeam(season=season, week=week, min_games=int(min_games), pressures=pfr is not None,
                    offense=_pick(rankings, OFFENSE, min_games, week is None, scale, base),
                    defense=_pick(rankings, DEFENSE, min_games, week is None, scale, base),
                    line=line)
