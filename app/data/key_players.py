"""Joueurs d'un match : tous ceux qui ont joué en attaque ou en défense,
**séparément pour chacune des deux équipes**, et le MVP.

Qui a joué : les snaps du match (``load_snap_counts``, PFR), complétés par les
stats du match (player_stats, niveau hebdomadaire de nflverse). Tant que les
snaps d'un match ne sont pas publiés (``snaps_available`` vaut alors False),
seuls les joueurs avec une stat sont listés.

Pour chaque équipe :

1. **Quarterbacks** : ses QB qui ont tenté une passe ou joué un snap offensif,
   par nombre de passes tentées.

2. **Attaque** : les joueurs avec un snap offensif ou une stat offensive, QB
   exclus puisqu'ils ont leur section. D'abord ceux qui ont une stat, par score :
   ``score = yards course + yards réception + 20 × TD (course + réception)``.
   Égalités : plus de TD, puis plus de yards, puis plus de réceptions.
   Ensuite ceux qui n'ont pas de stat, par nombre de snaps. Les joueurs de
   ligne offensive sans stat ont leur propre liste (``offensive_line``), par
   nombre de snaps.

3. **Défense** : les joueurs avec un snap défensif, et ceux d'un poste
   défensif qui n'ont joué qu'en équipes spéciales mais y ont une stat (un
   plaquage sur un retour). Un receveur ou un punter qui plaque un adversaire
   n'y figure pas. Même ordre : ceux qui ont une stat, par score, puis les
   autres, par nombre de snaps.
   ``score = 6 × INT + 4 × sacks + 3 × passes défendues + 2 × QB hits
   + 1,5 × pressions + 1 × plaquages (solo + assistés)``.
   Égalités : plus de « gros jeux » (INT + sacks), puis plus de plaquages.
   Les pressions viennent des stats avancées PFR (``load_pfr_advstats``,
   type « def »), jointes par joueur et par match. Si PFR n'a rien pour ce
   match, le score est calculé sans les pressions (``pressures_available``
   vaut alors False) ; un joueur absent des lignes PFR d'un match couvert
   compte 0 pression.

4. **Kicker** : le ou les kickers ayant tenté un field goal ou un extra point
   (ou listés K), avec FG réussis/tentés, plus long FG et extra points.

**Équipe d'un joueur** : celle de la colonne ``team`` de sa ligne de stats
*pour ce match*, pas son équipe actuelle. Un joueur échangé en cours de saison
apparaît donc avec l'équipe pour laquelle il a joué ce jour-là. Les
abréviations sont ramenées à celles du calendrier (``canonical_team`` : LAR →
LA, JAC → JAX…). Une ligne dont l'équipe n'est aucune des deux du match est
écartée et signalée dans les logs (erreur), de même que tout joueur classé
qui ne serait pas dans l'équipe de sa colonne.

**MVP** : un seul joueur par match, choisi parmi les joueurs de l'équipe gagnante (des deux équipes en cas de match nul). Chaque catégorie a
son score brut (section ``[mvp]`` du TOML) :

- QB : ``0,4 × yards passe + 15 × TD passe − 20 × INT + yards course
  + 20 × TD course`` ;
- offensif : le score offensif ci-dessus ;
- défensif : le score défensif ci-dessus ;
- kicker : ``3 × FG réussis + 1 × extra point + 1 par FG réussi de 50 yards
  ou plus``.

Ces scores n'ont pas la même échelle (un grand match défensif fait ~35
points, un grand match offensif ~200). Pour les comparer, chacun est converti
en **percentile au sein de sa catégorie** (``MvpScale``). La référence de
chaque catégorie est la distribution, sur la saison, du **meilleur score de
chaque équipe dans chaque match** (une valeur par équipe et par match), parmi
les joueurs réellement impliqués : QB avec au moins 10 passes tentées, joueur
offensif avec au moins une touche de balle, défenseur avec au moins une stat
défensive, kicker avec au moins une tentative. Comparer au meilleur de chaque
équipe plutôt qu'à toutes les lignes évite un biais de taille : une équipe a
une vingtaine de défenseurs avec une stat, mais un seul QB ; contre toutes les
lignes, le meilleur défenseur d'une équipe serait toujours vers le 95e
percentile, et un bon QB vers le 50e.

Le kicker reçoit un malus (``kicker_factor`` × son percentile), pour qu'il ne
soit MVP que sur un match vraiment décisif. En début de saison (moins de
``min_reference_games`` matchs joués), la saison précédente complète les
distributions. Les scores bruts, qui ordonnent les listes, ne changent pas : le
percentile ne sert qu'à désigner le MVP.

Un joueur présent dans deux catégories garde son meilleur percentile.
Égalité : le score brut, puis le nom et l'identifiant du joueur.

Dernier départage, dans tous les cas : le nom puis l'identifiant du joueur,
pour un ordre toujours identique d'un calcul à l'autre.

Les pondérations sont dans ``key_players.toml``.
"""
from __future__ import annotations

import bisect
import logging
import tomllib
from collections.abc import Iterable
from pathlib import Path

import polars as pl

from .models import MatchKeyPlayers, MatchPlayer, Mvp, PlayerLine, RankedPlayer, TeamKeyPlayers
from .normalize import to_player_line

log = logging.getLogger(__name__)

CONFIG_PATH = Path(__file__).with_name("key_players.toml")

DEFAULTS = {
    "offense": {"rushing_yards": 1.0, "receiving_yards": 1.0, "touchdowns": 20.0},
    "defense": {"interceptions": 6.0, "sacks": 4.0, "passes_defended": 3.0,
                "qb_hits": 2.0, "pressures": 1.5, "tackles": 1.0},
    "mvp": {"qb_passing_yards": 0.4, "qb_passing_tds": 15.0, "qb_interceptions": 20.0,
            "qb_rushing_yards": 1.0, "qb_rushing_tds": 20.0,
            "kicker_fg": 3.0, "kicker_xp": 1.0, "kicker_fg_50_bonus": 1.0,
            "kicker_factor": 0.66, "qb_min_attempts": 10, "offense_min_touches": 1,
            "kicker_min_attempts": 1, "min_reference_games": 48},
    "best": {"season_share": 0.5, "line_sack": 15.0, "line_hit": 5.0},
    "rankings": {
        "min_games": 4,
        "top": 50,
        "position_sources": ["pff_position", "ngs_position", "position", "snaps", "stats"],
        "groups": {
            "QB": {"score": "qb", "codes": ["QB"]},
            "RB": {"score": "offense", "codes": ["RB", "HB"]},
            "WR": {"score": "offense", "codes": ["WR", "SLOT_WR"]},
            "TE": {"score": "offense", "codes": ["TE"]},
            "EDGE": {"score": "defense", "codes": ["ED", "EDGE", "DE", "OLB"]},
            "DT": {"score": "defense", "codes": ["DI", "DT", "NT", "DL", "INTERIOR_LINE"]},
            "LB": {"score": "defense", "codes": ["LB", "ILB", "MLB"]},
            "CB": {"score": "defense", "codes": ["CB", "SLOT_CB", "DB"], "weights": {"tackles": 0.5}, "min_share": 0.5},
            "S": {"score": "defense", "codes": ["S", "FS", "SS", "SAF", "SAFETY", "HIGH_SAFETY"]},
            "K": {"score": "kicker", "codes": ["K", "PK", "FK"]},
        },
    },
}

# Variantes d'abréviations rencontrées selon les sources et les saisons,
# ramenées à celles du calendrier nflverse (schedules).
TEAM_ALIASES = {
    "LAR": "LA", "STL": "LA", "SL": "LA",
    "JAC": "JAX",
    "WSH": "WAS",
    "OAK": "LV", "LVR": "LV",
    "SD": "LAC", "SDG": "LAC",
    "ARZ": "ARI", "BLT": "BAL", "CLV": "CLE", "HST": "HOU",
    "GNB": "GB", "KAN": "KC", "NWE": "NE", "NOR": "NO", "SFO": "SF", "TAM": "TB",
}


def canonical_team(abbr: str | None) -> str | None:
    if abbr is None:
        return None
    a = str(abbr).strip().upper()
    return TEAM_ALIASES.get(a, a)


def load_config(path: Path = CONFIG_PATH) -> dict:
    """Pondérations du fichier TOML, complétées par les valeurs par défaut."""
    try:
        raw = tomllib.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raw = {}
    return {section: {**values, **raw.get(section, {})} for section, values in DEFAULTS.items()}


def _n(v) -> float:
    return float(v) if v is not None else 0.0


def offense_score(p: PlayerLine, w: dict) -> float:
    tds = _n(p.rushing_tds) + _n(p.receiving_tds)
    return (w["rushing_yards"] * _n(p.rushing_yards) + w["receiving_yards"] * _n(p.receiving_yards)
            + w["touchdowns"] * tds)


def defense_score(p: PlayerLine, w: dict, with_pressures: bool) -> float:
    score = (w["interceptions"] * _n(p.def_interceptions) + w["sacks"] * _n(p.sacks)
             + w["passes_defended"] * _n(p.passes_defended) + w["qb_hits"] * _n(p.qb_hits)
             + w["tackles"] * _n(p.tackles))
    if with_pressures:
        score += w["pressures"] * _n(p.pressures)
    return score


def qb_mvp_score(p: PlayerLine, w: dict) -> float:
    return (w["qb_passing_yards"] * _n(p.passing_yards) + w["qb_passing_tds"] * _n(p.passing_tds)
            - w["qb_interceptions"] * _n(p.interceptions)
            + w["qb_rushing_yards"] * _n(p.rushing_yards) + w["qb_rushing_tds"] * _n(p.rushing_tds))


def kicker_mvp_score(p: PlayerLine, w: dict) -> float:
    return (w["kicker_fg"] * _n(p.fg_made) + w["kicker_xp"] * _n(p.pat_made)
            + w["kicker_fg_50_bonus"] * _n(p.fg_made_50))


# Postes d'attaque et d'équipes spéciales : un plaquage de ces joueurs, hors
# snap défensif, n'en fait pas des défenseurs du match.
LINE_POSITIONS = {"OL", "T", "G", "C", "OT", "OG", "LT", "LG", "RG", "RT"}
KICKING_POSITIONS = {"K", "P", "PK", "LS"}
NOT_DEFENSE = {"QB", "RB", "HB", "FB", "WR", "TE"} | LINE_POSITIONS | KICKING_POSITIONS

CATEGORIES = ("qb", "offense", "defense", "kicker")


def _raw_scores(p: PlayerLine, cfg: dict, with_pressures: bool) -> dict[str, float]:
    """Scores bruts d'une ligne de stats, pour les catégories où le joueur est
    réellement impliqué (seuils de la section [mvp])."""
    w = cfg["mvp"]
    out: dict[str, float] = {}
    if p.position == "QB" and _n(p.attempts) >= w["qb_min_attempts"]:
        out["qb"] = qb_mvp_score(p, w)
    if p.position != "QB" and _n(p.carries) + _n(p.receptions) >= w["offense_min_touches"]:
        out["offense"] = offense_score(p, cfg["offense"])
    if _is_defensive_contributor(p):
        out["defense"] = defense_score(p, cfg["defense"], with_pressures)
    if p.position == "K" and _n(p.fg_att) + _n(p.pat_att) >= w["kicker_min_attempts"]:
        out["kicker"] = kicker_mvp_score(p, w)
    return out


class MvpScale:
    """Distributions de référence du MVP : pour chaque catégorie, le meilleur
    score brut de chaque équipe dans chaque match (voir l'en-tête du module)."""

    def __init__(self, leaders: dict[str, list[float]], games: int = 0, seasons: tuple[int, ...] = ()):
        self.sorted = {c: sorted(leaders.get(c, [])) for c in CATEGORIES}
        self.games = games
        self.seasons = seasons

    @classmethod
    def from_stats(cls, frames: Iterable[tuple[pl.DataFrame, pl.DataFrame | None]], cfg: dict | None = None,
                   seasons: tuple[int, ...] = ()) -> "MvpScale":
        """``frames`` : couples (player_stats, pressions PFR) d'une ou plusieurs saisons."""
        cfg = cfg or load_config()
        best: dict[str, dict[tuple[str, str], float]] = {c: {} for c in CATEGORIES}
        games: set[str] = set()
        for stats, pfr in frames:
            if stats is None or stats.is_empty():
                continue
            press: dict[tuple[str, str], float] = {}
            covered: set[str] = set()
            if pfr is not None and not pfr.is_empty():
                covered = set(pfr["game_id"].unique().to_list())
                for r in pfr.drop_nulls("player_id").iter_rows(named=True):
                    k = (r["game_id"], r["player_id"])
                    press[k] = press.get(k, 0.0) + _n(r["pressures"])
            for row in stats.iter_rows(named=True):
                if not row.get("player_id") or not row.get("game_id"):
                    continue
                p = to_player_line({**row, "team": canonical_team(row.get("team")) or ""})
                wp = row["game_id"] in covered
                if wp:
                    p.pressures = press.get((row["game_id"], p.player_id), 0.0)
                games.add(row["game_id"])
                key = (row["game_id"], p.team)
                for cat, score in _raw_scores(p, cfg, wp).items():
                    if score > best[cat].get(key, float("-inf")):
                        best[cat][key] = score
        return cls({c: list(v.values()) for c, v in best.items()}, games=len(games), seasons=seasons)

    def percentile(self, category: str, score: float) -> float | None:
        """Rang centile (0 à 100) : part des références sous ce score, les
        égalités comptant pour moitié. None si la catégorie n'a pas de référence."""
        ref = self.sorted.get(category) or []
        if not ref:
            return None
        lo, hi = bisect.bisect_left(ref, score), bisect.bisect_right(ref, score)
        return round(100.0 * (lo + hi) / 2 / len(ref), 1)


def mvp_candidates(side: TeamKeyPlayers, cfg: dict, scale: MvpScale) -> list[Mvp]:
    """Joueurs d'une équipe, chacun avec son percentile MVP (meilleure catégorie)."""
    w = cfg["mvp"]
    best: dict[str, Mvp] = {}

    def add(p: PlayerLine, category: str, raw: float) -> None:
        pct = scale.percentile(category, raw)
        if pct is None:
            return
        value = pct * (w["kicker_factor"] if category == "kicker" else 1.0)
        cur = best.get(p.player_id)
        if cur is None or (value, raw) > (cur.normalized, cur.score):
            best[p.player_id] = Mvp(player=p, category=category, score=round(raw, 1),
                                    percentile=pct, normalized=round(value, 1))

    for p in side.quarterbacks:
        add(p, "qb", qb_mvp_score(p, w))
    for r in side.offense:
        add(r.player, "offense", r.score)
    for r in side.defense:
        add(r.player, "defense", r.score)
    for p in side.kickers:
        add(p, "kicker", kicker_mvp_score(p, w))
    return list(best.values())


def select_mvp(away: TeamKeyPlayers, home: TeamKeyPlayers, away_score: int | None,
               home_score: int | None, cfg: dict, scale: MvpScale | None) -> Mvp | None:
    """MVP parmi les joueurs de l'équipe gagnante (des deux en cas de nul)."""
    if away_score is None or home_score is None or scale is None:
        return None
    sides = [away] if away_score > home_score else [home] if home_score > away_score else [away, home]
    pool = [c for s in sides for c in mvp_candidates(s, cfg, scale)]
    if not pool:
        return None
    return min(pool, key=lambda c: (-c.normalized, -c.score, c.player.name, c.player.player_id))


def _is_offensive_contributor(p: PlayerLine) -> bool:
    return any(_n(v) for v in (p.carries, p.targets, p.receptions, p.rushing_yards,
                               p.receiving_yards, p.rushing_tds, p.receiving_tds))


def _is_defensive_contributor(p: PlayerLine) -> bool:
    return any(_n(v) for v in (p.tackles, p.sacks, p.def_interceptions, p.passes_defended,
                               p.qb_hits, p.pressures))


def _rank(scored: list[tuple[bool, float, tuple, int, MatchPlayer]]) -> list[RankedPlayer]:
    """Ordre d'affichage : (a une stat, score, départages, snaps, joueur)."""
    scored.sort(key=lambda t: (not t[0], -t[1], *t[2], -t[3], t[4].name, t[4].player_id))
    return [RankedPlayer(rank=i + 1, score=round(s, 1), player=p) for i, (_, s, _, _, p) in enumerate(scored)]


def _team_key_players(team: str, players: list[MatchPlayer], cfg: dict, with_pressures: bool) -> TeamKeyPlayers:
    qbs = sorted((p for p in players if p.position == "QB" and (_n(p.attempts) >= 1 or _n(p.offense_snaps))),
                 key=lambda p: (-_n(p.attempts), -_n(p.offense_snaps), p.name, p.player_id))

    wo = cfg["offense"]
    attack, line = [], []
    for p in players:
        contributed = _is_offensive_contributor(p)
        if p.position == "QB" or not (contributed or (_n(p.offense_snaps) and p.position not in KICKING_POSITIONS)):
            continue
        if not contributed and p.position in LINE_POSITIONS:
            line.append(p)
            continue
        attack.append((contributed, offense_score(p, wo),
                       (-(_n(p.rushing_tds) + _n(p.receiving_tds)), -(_n(p.rushing_yards) + _n(p.receiving_yards)),
                        -_n(p.receptions)),
                       _n(p.offense_snaps), p))
    line.sort(key=lambda p: (-_n(p.offense_snaps), p.name, p.player_id))

    wd = cfg["defense"]
    defense = []
    for p in players:
        contributed = _is_defensive_contributor(p)
        if not (_n(p.defense_snaps) or (contributed and p.position not in NOT_DEFENSE)):
            continue
        defense.append((contributed, defense_score(p, wd, with_pressures),
                        (-(_n(p.def_interceptions) + _n(p.sacks)), -_n(p.tackles)),
                        _n(p.defense_snaps), p))

    kickers = sorted((p for p in players if p.position == "K" or _n(p.fg_att) or _n(p.pat_att)),
                     key=lambda p: (-(_n(p.fg_att) + _n(p.pat_att)), p.name, p.player_id))
    return TeamKeyPlayers(team=team, quarterbacks=qbs, offense=_rank(attack), offensive_line=line,
                          defense=_rank(defense), kickers=kickers)


def _check_teams(game_id: str, side: TeamKeyPlayers) -> None:
    """Contrôle : tout joueur affiché dans une colonne appartient à son équipe."""
    shown = (side.quarterbacks + [r.player for r in side.offense + side.defense]
             + side.offensive_line + side.kickers)
    for p in shown:
        if p.team != side.team:
            log.error("Joueurs clés %s : %s (%s) affiché avec %s mais a joué pour %s",
                      game_id, p.name, p.player_id, side.team, p.team)


def select_match_key_players(
    stats: pl.DataFrame,
    away: str,
    home: str,
    pressures: pl.DataFrame | None = None,
    config: dict | None = None,
    game_id: str = "",
    away_score: int | None = None,
    home_score: int | None = None,
    mvp_scale: MvpScale | None = None,
    snaps: list[dict] | None = None,
) -> MatchKeyPlayers:
    """``stats`` : lignes player_stats du match (les deux équipes).
    ``pressures`` : lignes PFR du match (colonnes player_id, pressures), ou
    vide si PFR ne couvre pas ce match.
    ``snaps`` : joueurs du match d'après les snaps (player_id, team, name,
    position, headshot_url, off, def, has_page), ou vide s'ils manquent."""
    cfg = config or load_config()
    away, home = canonical_team(away), canonical_team(home)
    with_pressures = pressures is not None and not pressures.is_empty()
    press_by_id: dict[str, float] = {}
    if with_pressures:
        for r in pressures.drop_nulls("player_id").to_dicts():
            press_by_id[r["player_id"]] = press_by_id.get(r["player_id"], 0.0) + _n(r.get("pressures"))

    snaps_by_id = {r["player_id"]: r for r in snaps or []}
    seen: set[str] = set()

    def with_snaps(p: PlayerLine) -> MatchPlayer:
        s = snaps_by_id.get(p.player_id)
        counts = {"offense_snaps": int(s["off"]) if s else 0, "defense_snaps": int(s["def"]) if s else 0} \
            if snaps_by_id else {}
        return MatchPlayer(**p.model_dump(), **counts, has_page=s["has_page"] if s else True)

    by_team: dict[str, list[MatchPlayer]] = {away: [], home: []}
    for row in (stats.to_dicts() if not stats.is_empty() else []):
        if not row.get("player_id"):
            continue  # lignes sans joueur identifié (il y en a quelques-unes dans nflverse)
        team = canonical_team(row.get("team"))
        if team not in by_team:
            log.error("Joueurs clés %s : %s (%s) a l'équipe %r, qui ne joue pas ce match (%s @ %s) : ignoré",
                      game_id, row.get("player_display_name"), row["player_id"], row.get("team"), away, home)
            continue
        p = to_player_line({**row, "team": team})
        if with_pressures:
            p.pressures = press_by_id.get(p.player_id, 0.0)
        seen.add(p.player_id)
        by_team[team].append(with_snaps(p))
    # Ceux qui ont joué sans aucune stat.
    for r in snaps_by_id.values():
        if r["player_id"] in seen or r["team"] not in by_team or not (r["off"] or r["def"]):
            continue
        p = PlayerLine(player_id=r["player_id"], name=r["name"], position=r["position"], team=r["team"],
                       headshot_url=r["headshot_url"])
        if with_pressures:
            p.pressures = press_by_id.get(p.player_id, 0.0)
        by_team[r["team"]].append(with_snaps(p))

    sides = {t: _team_key_players(t, players, cfg, with_pressures) for t, players in by_team.items()}
    for side in sides.values():
        _check_teams(game_id, side)

    return MatchKeyPlayers(
        away=sides[away], home=sides[home],
        mvp=select_mvp(sides[away], sides[home], away_score, home_score, cfg, mvp_scale),
        pressures_available=with_pressures, snaps_available=bool(snaps_by_id),
        weights={section: {k: float(v) for k, v in values.items()}
                 for section, values in cfg.items() if section != "rankings"},
    )
