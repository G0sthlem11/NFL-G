"""Application FastAPI : API JSON + front vanilla (app/static).

Lancement : ``py -m uvicorn app.main:app --reload``
"""
from __future__ import annotations

import logging
import mimetypes
from pathlib import Path

import nflreadpy as nfl
from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles

from .data.cache import SeasonCache
from .data.models import (BestTeam, DivisionStandings, Game, GameDetail, MaddenRatings, Meta, PlayerSeason, Rankings,
                          RosterIndex, RosterTeam, Team)
from .data.repository import NflRepository

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")

STATIC = Path(__file__).parent / "static"
# Python ne connaît pas toujours .webmanifest (Windows notamment) : type explicite.
mimetypes.add_type("application/manifest+json", ".webmanifest")

app = FastAPI(title="NFL Gameday")
repo = NflRepository(SeasonCache(nfl.get_current_season()))


@app.get("/api/meta", response_model=Meta)
def meta() -> Meta:
    return repo.meta()


@app.get("/api/teams", response_model=list[Team])
def teams() -> list[Team]:
    return repo.teams()


@app.get("/api/weeks/{week}", response_model=list[Game])
def week(week: int) -> list[Game]:
    games = repo.games_for_week(week)
    if not games:
        raise HTTPException(404, f"Aucun match en semaine {week}")
    return games


@app.get("/api/games/{game_id}", response_model=GameDetail)
def game(game_id: str) -> GameDetail:
    detail = repo.game_detail(game_id)
    if detail is None:
        raise HTTPException(404, f"Match inconnu : {game_id}")
    return detail


@app.get("/api/standings", response_model=list[DivisionStandings])
def standings() -> list[DivisionStandings]:
    return repo.standings()


@app.get("/api/rankings", response_model=Rankings)
def rankings() -> Rankings:
    return repo.rankings()


@app.get("/api/madden", response_model=MaddenRatings)
def madden() -> MaddenRatings:
    return repo.madden()


@app.get("/api/best/season", response_model=BestTeam)
def best_season() -> BestTeam:
    return repo.best_team()


@app.get("/api/best/{week}", response_model=BestTeam)
def best_week(week: int) -> BestTeam:
    best = repo.best_team(week)
    if best is None:
        raise HTTPException(404, f"Semaine inconnue : {week}")
    return best


@app.get("/api/players/{player_id}", response_model=PlayerSeason)
def player(player_id: str) -> PlayerSeason:
    season = repo.player_season(player_id)
    if season is None:
        raise HTTPException(404, f"Joueur inconnu : {player_id}")
    return season


@app.get("/api/rosters", response_model=RosterIndex)
def rosters() -> RosterIndex:
    return repo.rosters_index()


@app.get("/api/rosters/{abbr}", response_model=RosterTeam)
def roster(abbr: str) -> RosterTeam:
    team = repo.roster(abbr)
    if team is None:
        raise HTTPException(404, f"Équipe inconnue : {abbr}")
    return team


@app.post("/api/refresh", response_model=Meta)
def refresh() -> Meta:
    try:
        repo.cache.refresh()
    except Exception as exc:  # réseau coupé, GitHub indisponible… : l'ancien cache reste utilisable
        logging.getLogger(__name__).exception("Échec de l'actualisation")
        raise HTTPException(502, f"Téléchargement nflverse impossible ({type(exc).__name__}). "
                                 "Les données précédentes restent affichées.") from exc
    return repo.meta()


# --- Front -------------------------------------------------------------
# Le front est servi à la racine, exactement comme dans l'export statique
# (dist/), où app/static/ est copié tel quel : index.html référence ses
# fichiers par chemins relatifs (app.js, styles.css…). Monté en dernier pour
# que les routes /api/... restent prioritaires.
app.mount("/", StaticFiles(directory=STATIC, html=True), name="front")
