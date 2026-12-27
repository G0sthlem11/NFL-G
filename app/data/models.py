"""Modèles Pydantic exposés par l'API.

Le front ne voit que ces modèles, jamais les DataFrames nflverse bruts.
Toute stat absente vaut ``None`` (affichée « — » côté front).
"""
from __future__ import annotations

from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, model_serializer


class QuarterScore(BaseModel):
    period: str  # "1", "2", "3", "4", "OT"
    away: int | None = None
    home: int | None = None


class Game(BaseModel):
    game_id: str
    season: int
    week: int
    week_label: str
    game_type: str  # REG, WC, DIV, CON, SB
    status: Literal["final", "scheduled"]
    # Match terminé, mais nflverse n'a pas encore publié les stats des joueurs
    # (en général quelques heures après le match) : le front l'annonce.
    stats_pending: bool = False
    gameday: str | None = None  # date du match, heure de l'Est (YYYY-MM-DD)
    kickoff_paris: datetime | None = None
    away_team: str
    home_team: str
    away_score: int | None = None
    home_score: int | None = None
    overtime: bool = False
    quarters: list[QuarterScore] = []
    stadium: str | None = None
    roof: str | None = None
    surface: str | None = None
    temp_f: int | None = None
    wind_mph: int | None = None
    div_game: bool = False
    away_coach: str | None = None
    home_coach: str | None = None
    away_qb_name: str | None = None
    home_qb_name: str | None = None


class TeamStats(BaseModel):
    team: str
    total_yards: int | None = None
    net_passing_yards: int | None = None
    passing_yards: int | None = None
    rushing_yards: int | None = None
    completions: int | None = None
    attempts: int | None = None
    passing_tds: int | None = None
    carries: int | None = None
    rushing_tds: int | None = None
    first_downs: int | None = None
    first_downs_pass: int | None = None
    first_downs_rush: int | None = None
    first_downs_penalty: int | None = None
    turnovers: int | None = None
    interceptions_thrown: int | None = None
    fumbles_lost: int | None = None
    sacks_suffered: int | None = None
    sack_yards_lost: int | None = None
    def_sacks: float | None = None
    def_interceptions: int | None = None
    penalties: int | None = None
    penalty_yards: int | None = None


class PlayerLine(BaseModel):
    """Ligne de stats d'un joueur pour un match."""

    player_id: str
    name: str
    position: str | None = None
    team: str
    headshot_url: str | None = None
    # Passe
    completions: int | None = None
    attempts: int | None = None
    passing_yards: int | None = None
    passing_tds: int | None = None
    interceptions: int | None = None
    sacks_suffered: int | None = None
    # Course
    carries: int | None = None
    rushing_yards: int | None = None
    rushing_tds: int | None = None
    # Réception
    targets: int | None = None
    receptions: int | None = None
    receiving_yards: int | None = None
    receiving_tds: int | None = None
    # Défense
    tackles: int | None = None
    tackles_solo: int | None = None
    tackle_assists: int | None = None
    tackles_for_loss: float | None = None
    sacks: float | None = None
    qb_hits: int | None = None
    def_interceptions: int | None = None
    passes_defended: int | None = None
    fumbles_forced: int | None = None
    pressures: float | None = None  # stats avancées PFR, jointes au match
    # Coups de pied
    fg_made: int | None = None
    fg_att: int | None = None
    fg_long: int | None = None
    fg_made_50: int | None = None  # FG réussis de 50 yards ou plus
    pat_made: int | None = None
    pat_att: int | None = None


class MatchPlayer(PlayerLine):
    """Joueur d'un match : sa ligne de stats et ses snaps (PFR).

    Une centaine de joueurs par match : les champs vides ne sont pas envoyés,
    pour ne pas doubler la taille des fichiers exportés."""

    offense_snaps: int | None = None  # None : snaps inconnus pour ce match
    defense_snaps: int | None = None
    has_page: bool = True  # False : aucune stat cette saison, donc pas de page joueur

    @model_serializer(mode="wrap")
    def _drop_empty(self, handler):
        return {k: v for k, v in handler(self).items() if v is not None}


class RankedPlayer(BaseModel):
    """Joueur offensif ou défensif d'un match, dans l'ordre d'affichage."""

    rank: int
    score: float
    player: MatchPlayer


class TeamKeyPlayers(BaseModel):
    """Joueurs d'une équipe ayant joué un match (app/data/key_players.py)."""

    team: str
    quarterbacks: list[MatchPlayer] = []
    offense: list[RankedPlayer] = []
    offensive_line: list[MatchPlayer] = []
    defense: list[RankedPlayer] = []
    kickers: list[MatchPlayer] = []


class Mvp(BaseModel):
    """MVP du match (app/data/key_players.py)."""

    player: MatchPlayer
    category: Literal["qb", "offense", "defense", "kicker"]
    score: float  # score brut de sa catégorie
    percentile: float  # rang centile dans sa catégorie (0 à 100)
    normalized: float  # percentile après malus éventuel (kicker) : sert au choix


class MatchKeyPlayers(BaseModel):
    """Joueurs d'un match, équipe par équipe."""

    away: TeamKeyPlayers
    home: TeamKeyPlayers
    mvp: Mvp | None = None
    # False : PFR ne couvre pas ce match, le score défensif ignore les pressions.
    pressures_available: bool = False
    # False : snaps pas encore publiés, seuls les joueurs avec une stat sont listés.
    snaps_available: bool = False
    # Pondérations utilisées (key_players.toml), pour les afficher telles quelles.
    weights: dict[str, dict[str, float]] = {}


class GameDetail(BaseModel):
    game: Game
    away_stats: TeamStats | None = None
    home_stats: TeamStats | None = None
    key_players: MatchKeyPlayers | None = None


class Team(BaseModel):
    abbr: str
    name: str
    nick: str | None = None
    conference: str | None = None
    division: str | None = None
    color: str | None = None
    color2: str | None = None
    # Couleur du point d'équipe par thème, choisie selon le contraste avec le
    # fond (voir app/data/team_assets.py).
    dot_light: str | None = None
    dot_dark: str | None = None
    # Logo local, relatif à la racine du site (logos/KC.png), s'il existe.
    logo: str | None = None
    logo_dark: str | None = None  # variante pour fond sombre (logos/dark/KC.png)
    # Petits logos 48 px, à côté des abréviations (logos/48/KC.png, logos/48/dark/KC.png).
    logo_sm: str | None = None
    logo_sm_dark: str | None = None


class StandingRow(BaseModel):
    team: str
    name: str
    conference: str
    division: str
    wins: int
    losses: int
    ties: int
    pct: float
    points_for: int
    points_against: int
    diff: int
    div_record: str
    conf_record: str
    home_record: str
    away_record: str
    streak: str | None = None  # « V3 », « D1 », « N1 »
    clinch: str | None = None  # "division", "playoffs" ou "out" (éliminée), voir clinch.py
    conf_rank: int | None = None  # rang dans la conférence, selon le bilan
    star: str | None = None  # "seed" (première place assurée) ou "champion" de conférence


class DivisionStandings(BaseModel):
    name: str  # « AFC East »
    conference: str
    rows: list[StandingRow]


class PlayerGame(BaseModel):
    game_id: str
    week: int
    week_label: str
    team: str
    opponent: str
    home: bool
    result: Literal["V", "D", "N"] | None = None
    team_score: int | None = None
    opponent_score: int | None = None
    line: PlayerLine


class PlayerSeason(BaseModel):
    player_id: str
    name: str
    position: str | None = None
    position_group: str | None = None
    slot: str | None = None  # poste au classement des joueurs (« EDGE »), s'il y figure
    teams: list[str] = []  # équipes de la saison, l'actuelle en dernier
    headshot_url: str | None = None
    games_played: int = 0
    totals: PlayerLine
    games: list[PlayerGame] = []


class WeekInfo(BaseModel):
    week: int
    label: str
    games: int
    finals: int


class Meta(BaseModel):
    season: int
    fetched_at: datetime | None = None
    current_week: int | None = None
    weeks: list[WeekInfo] = []


class RankingRow(BaseModel):
    """Un joueur classé à son poste (app/data/rankings.py)."""

    rank: int  # rang par moyenne par match (non éligibles en fin de classement)
    player_id: str
    name: str
    team: str  # équipe actuelle
    position: str | None = None  # position de player_stats (affichage)
    headshot_url: str | None = None
    games: int  # matchs joués
    snaps: int | None = None  # snaps de la saison (None pour le kicker)
    eligible: bool  # au moins min_games matchs joués
    score_total: float
    score_avg: float  # score_total / games
    totals: PlayerLine  # totaux de la saison, toutes équipes confondues


class PositionRanking(BaseModel):
    key: str  # « QB », « EDGE »…
    score: Literal["qb", "offense", "defense", "kicker"]
    rows: list[RankingRow] = []


class Rankings(BaseModel):
    season: int
    min_games: int  # matchs joués au minimum, selon l'avancée de la saison
    top: int  # nombre de joueurs affichés par poste
    positions: list[PositionRanking] = []


# --- Équipe type (app/data/best.py) -----------------------------------------
class BestPlayer(MatchPlayer):
    """Un joueur de l'équipe type, avec ses stats de la semaine ou de la saison."""

    slot: str  # poste occupé : « QB », « EDGE »…
    score: float | None = None  # score du match, ou moyenne par match
    games: int = 1


class BestLine(BaseModel):
    """La ligne offensive retenue, notée en bloc (moyennes par match)."""

    team: str
    games: int
    rushing_yards: float
    sacks: float  # concédés
    qb_hits: float  # concédés
    score: float


class BestTeam(BaseModel):
    season: int
    week: int | None = None  # None : saison
    min_games: int  # matchs joués au minimum
    pressures: bool  # les pressions PFR comptent dans les scores
    offense: list[BestPlayer] = []
    defense: list[BestPlayer] = []
    line: BestLine | None = None


# --- Effectifs (app/data/rosters.py) ---------------------------------------
class RosterPlayer(BaseModel):
    player_id: str  # gsis_id nflverse
    name: str
    jersey: int | None = None
    position: str | None = None  # case du depth chart (LT, NB, WLB…), sinon poste nflverse
    group: str  # QB, RB, WR, TE, OL, DL, LB, CB, S, K, P, LS, OTHER
    starter: bool = False  # rang 1 dans sa case du depth chart (blessés exclus)
    depth: int | None = None  # rang dans sa case (1 = titulaire), None hors depth chart
    status: str  # ACT, INA, RES, DEV, EXE…
    status_label: str | None = None  # « inactif », « appelé », « IR », « PUP »…
    birth_date: date | None = None  # l'âge est calculé par le front, au jour de la consultation
    height_in: int | None = None  # pouces
    weight_lb: int | None = None  # livres
    years_exp: int | None = None  # saisons NFL avant celle-ci (0 = rookie)
    college: str | None = None  # dernière université fréquentée
    colleges: list[str] = []  # toutes, de la plus récente à la plus ancienne
    # Logo de l'université (ESPN, 48 px, scripts.fetch_college_logos), s'il existe.
    college_logo: str | None = None
    college_logo_dark: str | None = None
    draft_year: int | None = None
    draft_pick: int | None = None  # rang du choix au total
    headshot_url: str | None = None
    has_page: bool = False  # une page #/player/<id> existe (au moins une stat cette saison)


class RosterGroup(BaseModel):
    key: str
    label: str
    players: list[RosterPlayer] = []


class RosterUnit(BaseModel):
    key: Literal["offense", "defense", "special"]
    label: str
    groups: list[RosterGroup] = []


class RosterTeam(BaseModel):
    team: str
    name: str
    season: int
    conference: str | None = None
    division: str | None = None
    wins: int | None = None
    losses: int | None = None
    ties: int | None = None
    roster_week: int | None = None  # semaine de la photo de l'effectif
    depth_chart_at: datetime | None = None  # date de la photo du depth chart
    active_count: int = 0
    units: list[RosterUnit] = []  # effectif principal (ACT, INA)
    out: list[RosterGroup] = []  # réserve, équipe d'entraînement, autres statuts


class RosterTeamSummary(BaseModel):
    team: str
    name: str
    conference: str | None = None
    division: str | None = None
    wins: int | None = None
    losses: int | None = None
    ties: int | None = None
    active_count: int = 0
    practice_count: int = 0
    reserve_count: int = 0


class RosterIndex(BaseModel):
    season: int
    roster_week: int | None = None
    depth_chart_at: datetime | None = None
    teams: list[RosterTeamSummary] = []


class MaddenRatings(BaseModel):
    """Notes générales Madden, saisies par import d'un classeur."""
    season: int | None = None
    game: str | None = None  # « Madden NFL 27 »
    update: str | None = None  # « Week 6 » : dernière mise à jour importée
    ratings: dict[str, int] = {}  # player_id -> note
