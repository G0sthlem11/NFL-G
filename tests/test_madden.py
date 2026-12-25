"""Import des notes Madden (scripts/import_madden.py)."""
import zipfile
from xml.sax.saxutils import escape

from scripts.import_madden import birth, latest, match, norm


def ea(name, born, team="Bears", ovr=80):
    return {"name": norm(name), "last": norm(name.split(" ", 1)[1]), "birth": born, "team": team, "ovr": ovr}


def nfl(pid, name, born, team="Bears"):
    return {"gsis_id": pid, "name": norm(name), "last": norm(name.split(" ", 1)[1]), "birth": born, "team": team}


def ids(madden, players):
    return {pid: m["ovr"] for pid, m in match(madden, players)[0].items()}


def test_birth_formats():
    assert birth("1996-05-21 00:00:00") == birth("5/21/96") == birth("35206.0") == "1996-05-21"
    assert birth("") is None


def test_names_ignore_suffix_accents_and_punctuation():
    assert norm("Ja'Marr Chase") == norm("JaMarr Chase")
    assert norm("Marvin Harrison Jr.") == norm("Marvin Harrison")


def test_namesakes_are_told_apart_by_birth_date():
    madden = [ea("Michael Carter", "1999-05-07", "Titans", 71), ea("Michael Carter II", "1999-03-08", "Eagles", 74)]
    players = [nfl("A", "Michael Carter II", "1999-03-08", "Eagles"), nfl("B", "Michael Carter", "1999-05-07", "Titans")]
    assert ids(madden, players) == {"A": 74, "B": 71}


def test_typo_in_birth_date_and_nickname():
    assert ids([ea("Bryce Young", "2001-07-05")], [nfl("A", "Bryce Young", "2001-07-25")]) == {"A": 80}
    assert ids([ea("Cam Heyward", "1989-05-06", "Bears")], [nfl("A", "Cameron Heyward", "1989-05-06", None)]) == {"A": 80}


def test_same_birth_date_and_last_name_is_not_enough():
    players = [nfl("A", "Jayson Jones", "2001-07-15", "Lions")]
    assert ids([ea("Logan Jones", "2001-07-15")], players) == {}


def test_ambiguous_names_get_no_rating():
    players = [nfl("A", "Josh Allen", None, None), nfl("B", "Josh Allen", None, None)]
    assert ids([ea("Josh Allen", "1996-05-21")], players) == {}


def test_latest_rating_across_tabs(tmp_path):
    ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    cols = ["id", "firstName", "lastName", "birthdate", "overallRating", "team/label"]

    def sheet(*rows):
        body = "".join("<row>" + "".join(f'<c r="{"ABCDEF"[i]}{n}" t="inlineStr"><is><t>{escape(v)}</t></is></c>'
                                         for i, v in enumerate(r)) + "</row>" for n, r in enumerate((cols, *rows), 1))
        return f"<worksheet {ns}><sheetData>{body}</sheetData></worksheet>"

    path = tmp_path / "m.xlsx"
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("xl/workbook.xml", f'<workbook {ns} xmlns:r="{rel}"><sheets><sheet name="Week 2 Ratings" r:id="r1"/>'
                                      '<sheet name="Launch Ratings" r:id="r2"/></sheets></workbook>')
        z.writestr("xl/_rels/workbook.xml.rels", '<Relationships><Relationship Id="r1" Target="worksheets/a.xml"/>'
                                                 '<Relationship Id="r2" Target="worksheets/b.xml"/></Relationships>')
        z.writestr("xl/worksheets/a.xml", sheet(["1.0", "Al", "One", "2000-01-02 00:00:00", "91.0", "NY Jets"]))
        z.writestr("xl/worksheets/b.xml", sheet(["1.0", "Al", "One", "1/2/00", "88.0", "NY Jets"],
                                                ["2.0", "Bo", "Two", "3/4/01", "70.0", "NY Jets"]))
    tab, rows = latest(path)
    assert tab == "Week 2 Ratings"
    assert {r["label"]: (r["ovr"], r["team"]) for r in rows} == {"Al One": (91, "Jets"), "Bo Two": (70, "Jets")}
