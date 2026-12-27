"""Accès aux données de la saison, déjà normalisées en modèles Pydantic."""
from __future__ import annotations

from pathlib import Path

import polars as pl

from .best import compute_best
from .cache import SeasonCache
from .key_players import MvpScale, load_config, select_match_key_players
from . import clinch
from .models import (BestTeam, DivisionStandings, Game, GameDetail, MaddenRatings, MatchKeyPlayers, Meta,
                     PlayerGame, PlayerSeason, Rankings, RosterIndex, RosterTeam, StandingRow, Team, WeekInfo)
from .normalize import as_int, as_str, to_game, to_player_line, to_team_stats, week_label
from .rankings import compute_rankings, current_teams, snaps_with_ids
from .rosters import build_index, build_team_roster
from .standings import compute_standings
from .team_assets import PAPER_DARK, PAPER_LIGHT, dot_color, logo_path

# Colonnes player_stats additionnées pour les totaux de saison.
SEASON_SUM_COLUMNS = [
    "completions", "attempts", "passing_yards", "passing_tds", "passing_interceptions", "sacks_suffered",
    "carries", "rushing_yards", "rushing_tds", "targets", "receptions", "receiving_yards", "receiving_tds",
    "def_tackles_solo", "def_tackle_assists", "def_tackles_for_loss", "def_sacks", "def_qb_hits",
    "def_interceptions", "def_pass_defended", "def_fumbles_forced",
]


MADDEN_PATH = Path(__file__).with_name("madden.json")


class NflRepository:
    def __init__(self, cache: SeasonCache) -> None:
        self.cache = cache

    @property
    def season(self) -> int:
        return self.cache.season

    def _schedules(self) -> pl.DataFrame:
        return self.cache.get("schedules")

    def _quarters_by_game(self, game_ids: list[str]) -> dict[str, list[dict]]:
        qs = self.cache.get("quarter_scores")
        out: dict[str, list[dict]] = {}
        if qs.is_empty():
            return out
        for q in qs.filter(pl.col("game_id").is_in(game_ids)).to_dicts():
            out.setdefault(q["game_id"], []).append(q)
        return out

    def _games_with_stats(self) -> set[str]:
        """Matchs pour lesquels nflverse a publié des stats de joueurs."""
        version = (self.cache.meta() or {}).get("fetched_at")
        if getattr(self, "_with_stats_version", object()) != version:
            ps = self.cache.get("player_stats")
            self._with_stats = set(ps["game_id"].drop_nulls().unique().to_list()) \
                if not ps.is_empty() and "game_id" in ps.columns else set()
            self._with_stats_version = version
        return self._with_stats

    def _to_games(self, sched: pl.DataFrame) -> list[Game]:
        rows = sched.sort("gameday", "gametime", "game_id").to_dicts()
        quarters = self._quarters_by_game([r["game_id"] for r in rows])
        with_stats = self._games_with_stats()
        games = [to_game(r, quarters.get(r["game_id"])) for r in rows]
        for g in games:
            g.stats_pending = g.status == "final" and g.game_id not in with_stats
        return games

    def all_games(self) -> list[Game]:
        return self._to_games(self._schedules())

    # --- API publique ----------------------------------------------------
    def teams(self) -> list[Team]:
        df = self.cache.get("teams")
        if df.is_empty():
            return []
        teams = []
        for r in df.sort("team_abbr").to_dicts():
            c1, c2 = as_str(r.get("team_color")), as_str(r.get("team_color2"))
            teams.append(Team(
                abbr=r["team_abbr"], name=r["team_name"], nick=as_str(r.get("team_nick")),
                conference=as_str(r.get("team_conf")), division=as_str(r.get("team_division")),
                color=c1, color2=c2,
                dot_light=dot_color(c1, c2, PAPER_LIGHT), dot_dark=dot_color(c1, c2, PAPER_DARK),
                logo=logo_path(r["team_abbr"]), logo_dark=logo_path(r["team_abbr"], dark=True),
                logo_sm=logo_path(r["team_abbr"], small=True),
                logo_sm_dark=logo_path(r["team_abbr"], dark=True, small=True),
            ))
        return teams

    def weeks(self) -> list[WeekInfo]:
        s = self._schedules()
        agg = (
            s.group_by("week")
            .agg(pl.col("game_type").first(), pl.len().alias("games"),
                 pl.col("home_score").is_not_null().sum().alias("finals"))
            .sort("week")
        )
        return [WeekInfo(week=r["week"], label=week_label(r["game_type"], r["week"]),
                         games=r["games"], finals=r["finals"]) for r in agg.to_dicts()]

    def current_week(self) -> int | None:
        """Dernière semaine ayant au moins un résultat (sinon la première)."""
        weeks = self.weeks()
        played = [w.week for w in weeks if w.finals > 0]
        if played:
            return max(played)
        return weeks[0].week if weeks else None

    def meta(self) -> Meta:
        weeks = self.weeks()
        return Meta(season=self.season, fetched_at=self.cache.fetched_at(),
                    current_week=self.current_week(), weeks=weeks)

    def games_for_week(self, week: int) -> list[Game]:
        return self._to_games(self._schedules().filter(pl.col("week") == week))

    def game(self, game_id: str) -> Game | None:
        games = self._to_games(self._schedules().filter(pl.col("game_id") == game_id))
        return games[0] if games else None

    def game_detail(self, game_id: str) -> GameDetail | None:
        game = self.game(game_id)
        if game is None:
            return None
        if game.status != "final":
            return GameDetail(game=game)
        ts = self.cache.get("team_stats")
        fd = self.cache.get("first_downs")

        def rows(df: pl.DataFrame) -> dict[str, dict]:
            if df.is_empty():
                return {}
            return {r["team"]: r for r in df.filter(pl.col("game_id") == game_id).to_dicts()}

        ts_rows, fd_rows = rows(ts), rows(fd)
        return GameDetail(
            game=game,
            away_stats=to_team_stats(game.away_team, ts_rows.get(game.away_team), fd_rows.get(game.away_team)),
            home_stats=to_team_stats(game.home_team, ts_rows.get(game.home_team), fd_rows.get(game.home_team)),
            key_players=self._key_players(game),
        )

    def standings(self) -> list[DivisionStandings]:
        teams = self.cache.get("teams")
        if teams.is_empty():
            return []
        schedules = self._schedules()
        return clinch.apply(compute_standings(schedules, teams), self.cache.get("clinch"), schedules)

    def player_season(self, player_id: str) -> PlayerSeason | None:
        ps = self.cache.get("player_stats")
        if ps.is_empty():
            return None
        rows = ps.filter(pl.col("player_id") == player_id)
        if rows.is_empty():
            return None
        sched = {r["game_id"]: r for r in self._schedules()
                 .filter(pl.col("game_id").is_in(rows["game_id"].to_list())).to_dicts()}

        games: list[PlayerGame] = []
        for r in rows.sort("week").to_dicts():
            g = sched.get(r["game_id"])
            if g is None:
                continue
            home = g["home_team"] == r["team"]
            ts, os_ = (g["home_score"], g["away_score"]) if home else (g["away_score"], g["home_score"])
            result = None
            if ts is not None and os_ is not None:
                result = "V" if ts > os_ else "D" if ts < os_ else "N"
            games.append(PlayerGame(
                game_id=r["game_id"], week=g["week"], week_label=week_label(g["game_type"], g["week"]),
                team=r["team"], opponent=g["away_team"] if home else g["home_team"], home=home,
                result=result, team_score=as_int(ts), opponent_score=as_int(os_), line=to_player_line(r),
            ))

        # Totaux saison : somme des colonnes de stats (les colonnes absentes restent nulles).
        sums = rows.select([pl.col(c).sum() for c in SEASON_SUM_COLUMNS if c in rows.columns]).to_dicts()[0]
        last = rows.sort("week").to_dicts()[-1]
        totals = to_player_line({**sums, "player_id": player_id, "player_display_name": last.get("player_display_name"),
                                 "position": last.get("position"), "team": last["team"]})
        teams_seen: list[str] = []
        for g in games:
            if g.team not in teams_seen:
                teams_seen.append(g.team)
        # Équipe actuelle en dernier, même sans match joué pour elle : la même
        # que dans les effectifs et le classement des joueurs.
        if current := current_teams(self.cache.get("rosters")).get(player_id):
            teams_seen = [t for t in teams_seen if t != current] + [current]
        slot = next((g.key for g in self.rankings().positions if any(r.player_id == player_id for r in g.rows)), None)
        return PlayerSeason(
            player_id=player_id, name=totals.name, position=as_str(last.get("position")),
            position_group=as_str(last.get("position_group")), slot=slot, teams=teams_seen,
            headshot_url=as_str(last.get("headshot_url")), games_played=len(games),
            totals=totals, games=games,
        )

    def _snaps_by_game(self) -> dict[str, list[dict]]:
        """Joueurs de chaque match d'après les snaps, avec nom, poste et
        portrait, recalculés quand le cache change."""
        version = (self.cache.meta() or {}).get("fetched_at")
        if getattr(self, "_snaps_version", object()) == version:
            return self._snaps
        ps, players, rosters = (self.cache.get(n) for n in ("player_stats", "players", "rosters"))
        out: dict[str, list[dict]] = {}
        snaps = self.cache.get("snap_counts")
        if not snaps.is_empty() and not ps.is_empty():
            info = {r["gsis_id"]: r for r in players.to_dicts()} if not players.is_empty() else {}
            shots = {r["gsis_id"]: r["headshot_url"] for r in rosters.select("gsis_id", "headshot_url").to_dicts()} \
                if "headshot_url" in rosters.columns else {}
            pages = set(ps["player_id"].drop_nulls().to_list())
            for r in snaps_with_ids(snaps, players, ps).to_dicts():
                pid = r["player_id"]
                who = info.get(pid, {})
                out.setdefault(r["game_id"], []).append({
                    "player_id": pid, "team": r["team"], "off": r["off"], "def": r["def"],
                    "name": who.get("display_name") or r["player"],
                    "position": who.get("position") or as_str(r["position"]),
                    "headshot_url": as_str(shots.get(pid)), "has_page": pid in pages})
        self._snaps, self._snaps_version = out, version
        return out

    def _key_players(self, game: Game) -> MatchKeyPlayers:
        ps = self.cache.get("player_stats")
        stats = ps.filter(pl.col("game_id") == game.game_id) if not ps.is_empty() else ps
        pfr = self.cache.get("pfr_def")
        pressures = pfr.filter(pl.col("game_id") == game.game_id) \
            if not pfr.is_empty() and "game_id" in pfr.columns else None
        return select_match_key_players(stats, game.away_team, game.home_team, pressures, game_id=game.game_id,
                                        away_score=game.away_score, home_score=game.home_score,
                                        mvp_scale=self.mvp_scale(),
                                        snaps=self._snaps_by_game().get(game.game_id))

    def rankings(self) -> Rankings:
        """Classements par poste (app/data/rankings.py), recalculés quand le cache change."""
        version = (self.cache.meta() or {}).get("fetched_at")
        if getattr(self, "_rankings_version", object()) != version:
            pfr = self.cache.get("pfr_def")
            self._rankings = compute_rankings(
                self.season, self.cache.get("player_stats"), self.cache.get("snap_counts"),
                self.cache.get("players"), pfr if "game_id" in pfr.columns else None,
                rosters=self.cache.get("rosters"))
            self._rankings_version = version
        return self._rankings

    def best_team(self, week: int | None = None) -> BestTeam | None:
        """Équipe type d'une semaine, ou de la saison (app/data/best.py),
        gardée jusqu'au prochain changement du cache."""
        if week is not None and not any(w.week == week for w in self.weeks()):
            return None
        version = (self.cache.meta() or {}).get("fetched_at")
        if getattr(self, "_best_version", object()) != version:
            self._best, self._best_version = {}, version
        if week not in self._best:
            pfr = self.cache.get("pfr_def")
            pfr = pfr if "game_id" in pfr.columns else None
            self._best[week] = compute_best(
                self.season, week, *(self.cache.get(n) for n in ("player_stats", "snap_counts", "players")),
                pfr, self.cache.get("team_stats"), self.cache.get("rosters"),
                rankings=self.rankings() if week is None else None)
        return self._best[week]

    def madden(self) -> MaddenRatings:
        """Notes Madden (app/data/madden.json, écrit par scripts.import_madden).
        Vides si le fichier manque ou date d'une autre saison."""
        try:
            data = MaddenRatings.model_validate_json(MADDEN_PATH.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return MaddenRatings()
        return data if data.season == self.season else MaddenRatings()

    # --- Effectifs (app/data/rosters.py) -------------------------------------
    def _standings_by_team(self) -> dict[str, StandingRow]:
        return {r.team: r for d in self.standings() for r in d.rows}

    def _roster_inputs(self) -> tuple[pl.DataFrame, pl.DataFrame, set[str]]:
        """Rosters, depth charts et joueurs ayant une page,
        recalculés quand le cache change (l'export appelle 33 fois)."""
        version = (self.cache.meta() or {}).get("fetched_at")
        if getattr(self, "_roster_version", object()) != version:
            ps = self.cache.get("player_stats")
            pages = set(ps["player_id"].drop_nulls().to_list()) if not ps.is_empty() else set()
            self._roster_data = (self.cache.get("rosters"), self.cache.get("depth_charts"), pages)
            self._roster_version = version
        return self._roster_data

    def rosters_index(self) -> RosterIndex:
        rosters, depth, _ = self._roster_inputs()
        teams = [t.model_dump() for t in self.teams()]
        return build_index(self.season, teams, rosters, depth, self._standings_by_team())

    def roster(self, abbr: str) -> RosterTeam | None:
        team = next((t for t in self.teams() if t.abbr == abbr.upper()), None)
        if team is None:
            return None
        rosters, depth, pages = self._roster_inputs()
        r = rosters.filter(pl.col("team") == team.abbr) if not rosters.is_empty() else rosters
        d = depth.filter(pl.col("team") == team.abbr) if not depth.is_empty() else depth
        return build_team_roster(team.abbr, team.name, self.season, r, d, pages,
                                 self._standings_by_team().get(team.abbr), team.conference, team.division)

    def mvp_scale(self) -> MvpScale:
        """Distributions de référence du MVP, recalculées quand le cache change.
        Saison en cours seule, complétée par la précédente en début de saison."""
        version = (self.cache.meta() or {}).get("fetched_at")
        if getattr(self, "_mvp_scale_version", object()) == version:
            return self._mvp_scale
        cfg = load_config()
        ps, pfr = self.cache.get("player_stats"), self.cache.get("pfr_def")
        frames = [(ps, pfr)]
        seasons = (self.cache.season,)
        current_games = ps["game_id"].n_unique() if not ps.is_empty() and "game_id" in ps.columns else 0
        if current_games < cfg["mvp"]["min_reference_games"]:
            prev = self.cache.get("prev_player_stats")
            if not prev.is_empty():
                frames.append((prev, self.cache.get("prev_pfr_def")))
                seasons = (self.cache.season - 1, self.cache.season)
        self._mvp_scale = MvpScale.from_stats(frames, cfg, seasons=seasons)
        self._mvp_scale_version = version
        return self._mvp_scale
