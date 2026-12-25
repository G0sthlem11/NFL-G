"""Importe les notes Madden d'un classeur Excel fourni à la main.

    py -m scripts.import_madden "Madden 27 Ratings.xlsx"
    py -m scripts.import_madden "Madden 27 Ratings.xlsx" --season 2026 --dry-run

Le classeur a un onglet par mise à jour (« Launch Ratings », « Week 1 Ratings »…),
avec au moins les colonnes ``id``, ``firstName``, ``lastName``, ``birthdate``,
``overallRating`` et ``team/label``. Seul le résultat est versionné :
``app/data/madden.json`` (identifiant nflverse -> note), que l'app lit.

Pour chaque joueur, on garde la note de l'onglet le plus récent où il figure.

Le classeur n'a que les identifiants d'EA. Le rapprochement avec nflverse se fait
dans cet ordre, et un cas ambigu n'est jamais choisi :

1. même date de naissance et même nom (sans accents, ponctuation ni « Jr. ») ;
2. même nom et même équipe actuelle : les dates d'EA ont des fautes de frappe ;
3. même date de naissance, même nom de famille et même équipe (Pooh / Chris Paul) ;
4. même date de naissance, même nom de famille et même initiale (Cam / Cameron) ;
5. même équipe, même nom de famille et même initiale ;
6. même nom, porté par un seul joueur de chaque côté (joueur sans équipe).

Un joueur introuvable n'a pas de note : rien n'est estimé.
"""

import argparse
import json
import re
import unicodedata
import zipfile
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from pathlib import Path
from xml.etree import ElementTree as ET

OUT = Path(__file__).resolve().parent.parent / "app" / "data" / "madden.json"
NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
REL = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"
COLUMNS = ("id", "firstName", "lastName", "birthdate", "overallRating", "team/label")


def norm(name: str) -> str:
    s = unicodedata.normalize("NFKD", name or "").encode("ascii", "ignore").decode().lower()
    s = re.sub(r"[^a-z ]", "", s.replace("-", " "))
    return re.sub(r" (jr|sr|ii|iii|iv|v)$", "", s.strip()).replace(" ", "")


def nick(team: str) -> str:
    """« NY Giants » et « New York Giants » -> « Giants »."""
    return (team or "").split(" ")[-1]


def birth(value: str) -> str | None:
    """« 1996-05-21 00:00:00 », « 5/21/96 » ou numéro de série Excel -> ISO."""
    v = (value or "").strip()
    if m := re.match(r"(\d{4}-\d\d-\d\d)", v):
        return m[1]
    if re.fullmatch(r"\d+/\d+/(\d\d|\d{4})", v):
        d = datetime.strptime(v, "%m/%d/%Y" if len(v.split("/")[2]) == 4 else "%m/%d/%y")
        return d.date().isoformat()
    if re.fullmatch(r"\d{5}(\.0)?", v):
        return (date(1899, 12, 30) + timedelta(days=int(float(v)))).isoformat()
    return None


def sheets(path: Path):
    """(nom de l'onglet, lignes sous forme de dict), sans dépendance Excel."""
    with zipfile.ZipFile(path) as z:
        strings = []
        if "xl/sharedStrings.xml" in z.namelist():
            strings = ["".join(t.text or "" for t in si.iter(NS + "t"))
                       for si in ET.fromstring(z.read("xl/sharedStrings.xml"))]
        targets = {r.get("Id"): r.get("Target") for r in ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))}
        for sheet in ET.fromstring(z.read("xl/workbook.xml")).iter(NS + "sheet"):
            target = targets[sheet.get(REL)].lstrip("/")
            rows, header = [], None
            with z.open(target if target.startswith("xl/") else f"xl/{target}") as f:
                for _, el in ET.iterparse(f):
                    if el.tag != NS + "row":
                        continue
                    cells = {}
                    for c in el:
                        v = c.find(NS + "v")
                        text = v.text if v is not None else "".join(t.text or "" for t in c.iter(NS + "t"))
                        if text and c.get("t") == "s":
                            text = strings[int(text)]
                        cells[re.sub(r"\d", "", c.get("r"))] = text or ""
                    el.clear()
                    if header is None:
                        header = {col: name for col, name in cells.items() if name in COLUMNS}
                        if missing := set(COLUMNS) - set(header.values()):
                            raise SystemExit(f"Onglet « {sheet.get('name')} » : colonnes absentes {sorted(missing)}")
                    else:
                        rows.append({name: cells.get(col, "") for col, name in header.items()})
            yield sheet.get("name"), rows


def order(name: str) -> int:
    m = re.search(r"week\s*(\d+)", name, re.I)
    return int(m[1]) if m else 0


def latest(path: Path) -> tuple[str, list[dict]]:
    """Nom de l'onglet le plus récent, et une ligne par joueur (sa dernière note)."""
    tabs = sorted(sheets(path), key=lambda s: order(s[0]))
    out: dict[str, dict] = {}
    for tab, rows in tabs:
        for r in rows:
            if not r["overallRating"]:
                continue
            born = birth(r["birthdate"])
            out[r["id"]] = {
                "name": norm(r["firstName"] + " " + r["lastName"]), "last": norm(r["lastName"]), "birth": born,
                "team": nick(r["team/label"]), "ovr": round(float(r["overallRating"])), "tab": tab,
                "label": f"{r['firstName']} {r['lastName']}"}
    return tabs[-1][0], list(out.values())


def match(madden: list[dict], players: list[dict]) -> tuple[dict[str, dict], Counter]:
    """{gsis_id: ligne Madden}. ``players`` : gsis_id, name, last, birth, team."""
    found: dict[str, dict] = {}
    used: set[int] = set()
    how = Counter()
    passes = (("date et nom", ("birth", "name")), ("nom et équipe", ("name", "team")),
              ("date, nom de famille et équipe", ("birth", "last", "team")),
              ("date, nom de famille et initiale", ("birth", "last", "initial")),
              ("équipe, nom de famille et initiale", ("team", "last", "initial")),
              ("nom unique", ("unique",)))
    for rows in (madden, players):
        names = Counter(r["name"] for r in rows)
        for r in rows:
            r["unique"] = r["name"] if names[r["name"]] == 1 else None

    def key_of(row: dict, fields: tuple) -> tuple | None:
        k = tuple(row["name"][:1] if f == "initial" else row[f] for f in fields)
        return k if all(k) else None

    for label, fields in passes:
        left, right = defaultdict(list), defaultdict(list)
        for i, m in enumerate(madden):
            if i not in used and (k := key_of(m, fields)):
                left[k].append(i)
        for p in players:
            if p["gsis_id"] not in found and (k := key_of(p, fields)):
                right[k].append(p["gsis_id"])
        for k, idx in left.items():
            if len(idx) == 1 and len(right.get(k, [])) == 1:
                found[right[k][0]] = madden[idx[0]]
                used.add(idx[0])
                how[label] += 1
    return found, how


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("xlsx", type=Path)
    ap.add_argument("--season", type=int)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    import nflreadpy as nfl

    from app.main import repo

    tab, madden = latest(args.xlsx)
    names = {t.abbr: nick(t.name) for t in repo.teams()}
    rosters = {r["gsis_id"]: r for r in repo.cache.get("rosters").sort("week").to_dicts() if r["gsis_id"]}
    players = []
    for r in nfl.load_players().to_dicts():
        pid = r["gsis_id"]
        # Anciens joueurs écartés : ils ne feraient que créer des homonymes.
        if not pid or (pid not in rosters and (r.get("last_season") or 0) < (args.season or repo.season) - 1):
            continue
        cur = rosters.pop(pid, {})
        players.append({"gsis_id": pid, "name": norm(r["display_name"]), "last": norm(r["last_name"]),
                        "birth": str(r["birth_date"] or cur.get("birth_date") or "")[:10] or None,
                        "team": names.get(cur.get("team")), "label": r["display_name"], "status": cur.get("status")})
    for pid, r in rosters.items():
        players.append({"gsis_id": pid, "name": norm(r["full_name"]), "last": norm(r["last_name"]),
                        "birth": str(r["birth_date"] or "")[:10] or None, "team": names.get(r["team"]),
                        "label": r["full_name"], "status": r["status"]})

    found, how = match(madden, players)
    print(f"{tab} : {len(madden)} joueurs dans le classeur, {len(found)} rapprochés {dict(how)}")
    print("Dernière note connue par onglet :", dict(Counter(m["tab"] for m in found.values())))
    current = [p for p in players if p["team"]]
    print(f"Effectifs nflverse : {sum(p['gsis_id'] in found for p in current)} joueurs avec note sur {len(current)}")
    known = {id(m) for m in found.values()}
    lost = sorted((m for m in madden if id(m) not in known), key=lambda m: -m["ovr"])
    print("Du classeur, sans correspondance :", ", ".join(f"{m['label']} ({m['ovr']})" for m in lost[:25]) or "aucun")
    if args.dry_run:
        return
    data = {"season": args.season or repo.season, "update": tab.replace(" Ratings", ""),
            "game": f"Madden NFL {(args.season or repo.season) - 1999}",
            "ratings": {pid: found[pid]["ovr"] for pid in sorted(found)}}
    OUT.write_text(json.dumps(data, separators=(",", ":")).replace('"ratings":', '\n"ratings":') + "\n",
                   encoding="utf-8", newline="\n")
    print(f"{OUT} : {OUT.stat().st_size / 1024:.0f} Ko")


if __name__ == "__main__":
    main()
