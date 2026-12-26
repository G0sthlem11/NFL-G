"""Classements par poste : les meilleurs joueurs de la saison, toutes équipes confondues.

Réglages dans la section ``[rankings]`` de ``key_players.toml``.

1. **Poste d'un joueur** : la première position reconnue parmi les sources
   de ``position_sources`` (champs de ``load_players`` de nflverse, puis la
   position des snaps PFR, puis celle de player_stats), ramenée à un poste
   par les codes de ``[rankings.groups]`` (un code inconnu, comme un rôle de
   special teams, passe à la source suivante). ``pff_position`` vient en premier
   parce qu'il sépare les pass rushers (« ED ») des linebackers (« LB ») :
   ``position`` met souvent LB ou OLB pour les deux.

2. **Joueurs classés** : tous ceux du poste qui ont une ligne de stats cette
   saison, sans limite par équipe, blessés compris. La page affiche les
   ``top`` premiers (50) de la stat choisie : toutes les lignes utiles sont
   donc envoyées, pas seulement les 50 meilleurs scores.

3. **Équipe d'un joueur** : son équipe actuelle, celle de la dernière photo
   des rosters. Un joueur échangé compte donc pour sa nouvelle équipe, avec
   toute sa saison. Sans équipe aujourd'hui : la dernière pour laquelle il a
   joué.

4. **Score** : celui de la catégorie, match par match (``qb_mvp_score``,
   ``offense_score``, ``defense_score`` avec les pressions PFR quand le match
   est couvert, ``kicker_mvp_score``), additionné sur la saison, toutes
   équipes confondues. Classement sur la **moyenne par match joué**.
   Matchs joués : ceux où le joueur a au moins un snap de son côté du ballon,
   ou une ligne de stats. Kicker : les matchs où il apparaît dans player_stats.
   Minimum de matchs : ``games_needed``, le même à tous les postes, qui monte
   avec la saison. Un joueur en dessous n'est classé que si le poste n'a
   pas ``top`` joueurs au-dessus (QB, kickers) : il passe alors en fin de
   classement. Égalité : le total, puis le nom et l'identifiant.
   Un poste peut avoir ses propres pondérations (``weights`` dans
   ``[rankings.groups]``) : pour les cornerbacks, un plaquage compte moitié moins.
"""
from __future__ import annotations

import logging
import math

import polars as pl

from .key_players import (canonical_team, defense_score, kicker_mvp_score, load_config, offense_score,
                          qb_mvp_score)
from .models import PlayerLine, PositionRanking, RankingRow, Rankings
from .normalize import as_str, to_player_line
from .rosters import section_of

log = logging.getLogger(__name__)

# Colonnes player_stats additionnées pour les totaux (fg_long : maximum).
SUM_COLUMNS = [
    "completions", "attempts", "passing_yards", "passing_tds", "passing_interceptions", "sacks_suffered",
    "carries", "rushing_yards", "rushing_tds", "targets", "receptions", "receiving_yards", "receiving_tds",
    "def_tackles_solo", "def_tackle_assists", "def_tackles_for_loss", "def_sacks", "def_qb_hits",
    "def_interceptions", "def_pass_defended", "def_fumbles_forced",
    "fg_made", "fg_att", "fg_made_50_59", "fg_made_60_", "pat_made", "pat_att",
]
# Côté du ballon dont on compte les snaps, selon le score du poste.
SNAP_SIDE = {"qb": "off", "offense": "off", "defense": "def", "kicker": None}


REGULAR_GAMES = 17  # les playoffs ne relèvent pas le minimum de matchs


def games_needed(team_games: int, cfg: dict) -> int:
    """Matchs joués au minimum, après ``team_games`` matchs de saison : aucune
    limite au début, puis la moitié des matchs, arrondie au-dessus."""
    rk = cfg["rankings"]
    if team_games <= rk["free_games"]:
        return 1
    return math.ceil(min(team_games, REGULAR_GAMES) * rk["min_share"])


def _mode(values: list) -> str | None:
    """Valeur la plus fréquente (la plus récente en cas d'égalité)."""
    counts: dict = {}
    last: dict = {}
    for i, v in enumerate(values):
        if v:
            counts[v] = counts.get(v, 0) + 1
            last[v] = i
    return max(counts, key=lambda v: (counts[v], last[v])) if counts else None


def code_to_group(cfg: dict) -> dict[str, str]:
    out: dict[str, str] = {}
    for group, spec in cfg["rankings"]["groups"].items():
        for code in spec["codes"]:
            out.setdefault(str(code).upper(), group)
    return out


def resolve_group(sources: dict[str, str | None], cfg: dict, codes: dict[str, str] | None = None) -> str | None:
    """Poste d'un joueur : la première source dont le code correspond à un
    poste (None si aucune, ex. OL)."""
    codes = codes if codes is not None else code_to_group(cfg)
    for name in cfg["rankings"]["position_sources"]:
        code = as_str(sources.get(name))
        if code and code.upper() in codes:
            return codes[code.upper()]
    return None


def snaps_with_ids(snaps: pl.DataFrame, players: pl.DataFrame, stats: pl.DataFrame) -> pl.DataFrame:
    """Snaps avec l'identifiant GSIS du joueur : par pfr_id, sinon par nom et
    équipe dans player_stats."""
    if snaps.is_empty():
        return pl.DataFrame(schema={"game_id": pl.Utf8, "week": pl.Int64, "player": pl.Utf8, "player_id": pl.Utf8,
                                    "team": pl.Utf8, "position": pl.Utf8, "off": pl.Float64, "def": pl.Float64})
    s = snaps.with_columns(pl.col("team").map_elements(canonical_team, return_dtype=pl.Utf8),
                           pl.col("offense_snaps").fill_null(0).cast(pl.Float64).alias("off"),
                           pl.col("defense_snaps").fill_null(0).cast(pl.Float64).alias("def"))
    if not players.is_empty():
        ids = players.select("pfr_id", "gsis_id").drop_nulls().unique("pfr_id", keep="first")
        s = s.join(ids, left_on="pfr_player_id", right_on="pfr_id", how="left")
    else:
        s = s.with_columns(pl.lit(None, pl.Utf8).alias("gsis_id"))
    by_name = (stats.select(pl.col("player_display_name").alias("player"), "team",
                            pl.col("player_id").alias("by_name"))
               .drop_nulls().unique(["player", "team"], keep="first"))
    s = (s.join(by_name, on=["player", "team"], how="left")
         .with_columns(pl.coalesce("gsis_id", "by_name").alias("player_id")))
    missing = s.filter(pl.col("player_id").is_null() & ((pl.col("off") + pl.col("def")) > 0))
    if missing.height:
        log.info("Snaps sans identifiant GSIS ignorés : %s", sorted(set(missing["player"].to_list())))
    return (s.filter(pl.col("player_id").is_not_null())
            .select("game_id", "week", "player", "player_id", "team", "position", "off", "def"))


def _line_score(line: PlayerLine, score: str, cfg: dict, with_pressures: bool) -> float:
    if score == "qb":
        return qb_mvp_score(line, cfg["mvp"])
    if score == "offense":
        return offense_score(line, cfg["offense"])
    if score == "defense":
        return defense_score(line, cfg["defense"], with_pressures)
    return kicker_mvp_score(line, cfg["mvp"])


def _totals(rows: pl.DataFrame, player_id: str, last: dict, pressures: float | None) -> PlayerLine:
    sums = rows.select([pl.col(c).sum() for c in SUM_COLUMNS if c in rows.columns]).to_dicts()[0]
    line = to_player_line({**sums, "player_id": player_id, "player_display_name": last.get("player_display_name"),
                           "position": last.get("position"), "team": last["team"],
                           "headshot_url": last.get("headshot_url")})
    fg_long = rows["fg_long"].max() if "fg_long" in rows.columns else None
    return line.model_copy(update={"fg_long": int(fg_long) if fg_long is not None else None,
                                   "pressures": pressures})


def current_teams(rosters: pl.DataFrame | None) -> dict[str, str]:
    """Équipe actuelle de chaque joueur, d'après la dernière photo des rosters
    (joueurs libérés ou retraités écartés). Un joueur présent dans deux équipes
    compte pour celle dont il est dans l'effectif principal."""
    if rosters is None or rosters.is_empty():
        return {}
    order = {"main": 0, "reserve": 1, "practice": 2, "other": 3}
    best: dict[str, tuple[int, str]] = {}
    for pid, team, status in rosters.select("gsis_id", "team", "status").iter_rows():
        section = section_of((status or "").upper())
        if pid and section:
            best[pid] = min(best.get(pid, (9, "")), (order[section], team))
    return {pid: team for pid, (_, team) in best.items()}


def compute_rankings(season: int, stats: pl.DataFrame, snaps: pl.DataFrame, players: pl.DataFrame,
                     pfr: pl.DataFrame | None, cfg: dict | None = None,
                     rosters: pl.DataFrame | None = None) -> Rankings:
    cfg = cfg or load_config()
    rk = cfg["rankings"]
    groups = rk["groups"]
    top = int(rk["top"])
    if stats.is_empty():
        return Rankings(season=season, min_games=1, top=top)
    stats = (stats.filter(pl.col("player_id").is_not_null())
             .with_columns(pl.col("team").map_elements(canonical_team, return_dtype=pl.Utf8))
             .sort("week"))
    snaps = snaps_with_ids(snaps, players, stats)
    snap_games = set(snaps["game_id"].to_list())
    # Avancée de la saison : les matchs de l'équipe qui en a joué le plus.
    team_games = stats.select("team", "game_id").unique().group_by("team").len()["len"].max() or 0
    min_games = games_needed(team_games, cfg)

    # Postes, toutes sources confondues.
    src: dict[str, dict] = {}
    if not players.is_empty():
        src = {r["gsis_id"]: r for r in players.select("gsis_id", "pff_position", "ngs_position", "position").to_dicts()}
    stat_pos = {pid: _mode(v) for pid, v in stats.group_by("player_id", maintain_order=True).agg("position").iter_rows()}
    snap_pos = {pid: _mode(v) for pid, v in
                snaps.sort("week").group_by("player_id", maintain_order=True).agg("position").iter_rows()}
    codes = code_to_group(cfg)

    def group_of(pid: str) -> str | None:
        return resolve_group({**src.get(pid, {}), "snaps": snap_pos.get(pid), "stats": stat_pos.get(pid)}, cfg, codes)

    # Pressions PFR par (joueur, match), et matchs couverts par PFR.
    press: dict[tuple[str, str], float] = {}
    covered: set[str] = set()
    if pfr is not None and not pfr.is_empty():
        covered = set(pfr["game_id"].to_list())
        for pid, gid, v in pfr.filter(pl.col("player_id").is_not_null()).select("player_id", "game_id", "pressures").iter_rows():
            press[(pid, gid)] = press.get((pid, gid), 0.0) + (v or 0.0)

    # Snaps du joueur et matchs où il en a, de chaque côté du ballon.
    volume: dict[str, dict[str, tuple[int, set[str]]]] = {}
    for side in ("off", "def"):
        agg = snaps.filter(pl.col(side) > 0).group_by("player_id").agg(pl.col(side).sum(), pl.col("game_id"))
        volume[side] = {pid: (int(n), set(gids)) for pid, n, gids in agg.iter_rows()}

    last_rows = {r["player_id"]: r for r in stats.unique("player_id", keep="last").to_dicts()}
    names = {pid: (r.get("player_display_name") or pid) for pid, r in last_rows.items()}

    by_player = {k[0]: df for k, df in stats.partition_by("player_id", as_dict=True, maintain_order=True).items()}
    current = current_teams(rosters)
    members: dict[str, list[str]] = {g: [] for g in groups}
    for pid in sorted(last_rows):
        g = group_of(pid)
        if g is not None:
            members[g].append(pid)

    positions = []
    for g, spec in groups.items():
        kind = spec["score"]
        side = SNAP_SIDE[kind]
        section = "defense" if kind == "defense" else "offense" if kind == "offense" else "mvp"
        gcfg = {**cfg, section: {**cfg[section], **spec.get("weights", {})}}
        rows: list[RankingRow] = []
        for pid in members[g]:
            prow = by_player[pid]
            total = 0.0
            for r in prow.to_dicts():
                line = to_player_line(r).model_copy(update={"pressures": press.get((pid, r["game_id"]))})
                total += _line_score(line, kind, gcfg, r["game_id"] in covered)
            vol, played = volume[side].get(pid, (0, set())) if side else (0, set())
            games = len(played | set(prow["game_id"].to_list()))
            p_total = sum(v for (p, _), v in press.items() if p == pid) if kind == "defense" else None
            last = last_rows[pid]
            rows.append(RankingRow(
                rank=0, player_id=pid, name=names[pid], team=current.get(pid) or last["team"],
                position=as_str(last.get("position")), headshot_url=as_str(last.get("headshot_url")),
                games=games, snaps=None if side is None else vol, eligible=games >= min_games,
                score_total=round(total, 1), score_avg=round(total / games, 1),
                totals=_totals(prow, pid, last, p_total),
            ))
        rows.sort(key=lambda r: (not r.eligible, -r.score_total / r.games, -r.score_total, r.name, r.player_id))
        # Peu de matchs joués : seulement pour compléter un poste qui n'a pas
        # assez de joueurs.
        rows = rows[:max(top, sum(r.eligible for r in rows))]
        positions.append(PositionRanking(key=g, score=kind,
                                         rows=[r.model_copy(update={"rank": i + 1}) for i, r in enumerate(rows)]))
    return Rankings(season=season, min_games=min_games, top=top, positions=positions)
