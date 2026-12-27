"""Équipes qualifiées, championnes de division ou éliminées, et rang dans la conférence.

Le calcul exact demande tous les départages officiels de la NFL (adversaires
communs, force du calendrier…). On lit donc le statut officiel dans le
classement public d'ESPN (sans clé), dont chaque équipe porte au plus un code :

- ``*`` : première place de la conférence assurée (et donc la division) ;
- ``z`` : division assurée ;
- ``x`` ou ``y`` : place en playoffs assurée ;
- ``e`` : éliminée de la course aux playoffs.

ESPN donne aussi l'ordre des équipes de chaque conférence, avec les départages
officiels. Il sert à départager les équipes au même bilan.

Donnée d'appoint : si ESPN ne répond pas, la page s'affiche sans symboles, et
les rangs suivent un départage simplifié (voir ``rank_conferences``).
"""
from __future__ import annotations

import json
import logging
import urllib.request

import polars as pl

from .key_players import canonical_team

log = logging.getLogger(__name__)

URL = "https://site.api.espn.com/apis/v2/sports/football/nfl/standings?season={season}&seasontype=2&level=3"
SCHEMA = {"team": pl.Utf8, "code": pl.Utf8, "seed": pl.Int64}
STATUS = {"*": "division", "z": "division", "x": "playoffs", "y": "playoffs", "e": "out"}


def parse(payload: dict) -> pl.DataFrame:
    """Codes connus et rangs du classement ESPN, avec les abréviations du calendrier."""
    rows = []

    def walk(node: dict) -> None:
        for entry in (node.get("standings") or {}).get("entries", []):
            stats = {s.get("name"): s.get("displayValue") for s in entry.get("stats", [])}
            code, seed = stats.get("clincher"), str(stats.get("playoffSeed") or "")
            rows.append({"team": canonical_team(entry["team"]["abbreviation"]),
                         "code": code if code in STATUS else None,
                         "seed": int(seed) if seed.isdigit() and seed != "0" else None})
        for child in node.get("children", []):
            walk(child)

    walk(payload)
    return pl.DataFrame(rows, schema=SCHEMA)


def load(season: int, attempts: int = 2) -> pl.DataFrame:
    """Statuts de la saison, ou table vide si ESPN est indisponible."""
    for i in range(attempts):
        try:
            with urllib.request.urlopen(URL.format(season=season), timeout=15) as res:
                return parse(json.load(res))
        except Exception:  # noqa: BLE001 — donnée d'appoint, ne doit pas bloquer
            if i == attempts - 1:
                log.warning("Classement ESPN %s indisponible : pas de symboles de playoffs", season, exc_info=True)
    return pl.DataFrame(schema=SCHEMA)


def conference_champions(schedules: pl.DataFrame) -> set[str]:
    """Vainqueurs des finales de conférence déjà jouées."""
    if "game_type" not in schedules.columns:
        return set()
    games = schedules.filter((pl.col("game_type") == "CON") & pl.col("home_score").is_not_null()).to_dicts()
    return {g["home_team"] if g["home_score"] > g["away_score"] else g["away_team"] for g in games}


def _official_order(divisions: list, seeds: dict[str, int | None]) -> list | None:
    """Équipes d'une conférence dans l'ordre d'ESPN, ou None s'il manque un rang
    ou s'il contredit nos bilans (ESPN peut être en avance de quelques matchs)."""
    rows = [r for d in divisions for r in d.rows]
    ranks = [seeds.get(r.team) for r in rows]
    if None in ranks or len(set(ranks)) != len(ranks):
        return None
    rows.sort(key=lambda r: seeds[r.team])
    n = len(divisions)
    if len({r.division for r in rows[:n]}) != n:
        return None
    for part in (rows[:n], rows[n:], *([r for r in rows if r.division == d.name] for d in divisions)):
        if any(a.pct < b.pct for a, b in zip(part, part[1:])):
            return None
    return rows


def rank_conferences(divisions: list, seeds: dict[str, int | None]) -> None:
    """Remplit ``conf_rank`` : les équipes d'une conférence selon leur bilan. À
    bilan égal, l'ordre d'ESPN, qui sert aussi au classement par division pour
    que les deux vues ne se contredisent pas. Sans lui : premiers de division,
    puis pourcentage en conférence et différence de points."""
    for conf in {d.conference for d in divisions}:
        divs = [d for d in divisions if d.conference == conf]
        order = _official_order(divs, seeds)
        if order is None:
            key = lambda r: (-r.pct, -_pct(r.conf_record), -r.diff, r.team)  # noqa: E731
            order = (sorted((d.rows[0] for d in divs), key=key)
                     + sorted((r for d in divs for r in d.rows[1:]), key=key))
        else:
            for d in divs:
                d.rows.sort(key=order.index)
        for i, r in enumerate(sorted(order, key=lambda r: -r.pct), 1):  # tri stable
            r.conf_rank = i


def _pct(record: str) -> float:
    w, l, t = (*map(int, record.split("-")), 0)[:3]  # noqa: E741
    return (w + t / 2) / (w + l + t) if w + l + t else 0.0


def apply(divisions: list, clinch: pl.DataFrame, schedules: pl.DataFrame) -> list:
    """Ajoute le rang de conférence, le statut et l'étoile. L'étoile va à l'équipe assurée de la
    première place de sa conférence, puis, une fois la finale de conférence
    jouée, à son seul vainqueur."""
    table = clinch.to_dicts()
    codes = {r["team"]: r["code"] for r in table}
    rank_conferences(divisions, {r["team"]: r.get("seed") for r in table})
    champions = conference_champions(schedules)
    decided = {d.conference for d in divisions for r in d.rows if r.team in champions}
    for d in divisions:
        for r in d.rows:
            code = codes.get(r.team)
            r.clinch = STATUS.get(code)
            if r.team in champions:
                r.star = "champion"
            elif code == "*" and d.conference not in decided:
                r.star = "seed"
    return divisions
