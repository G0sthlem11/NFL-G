// Tests du middleware de protection (node --test tests/js/). Aucune dépendance.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

import middleware, {
  COOKIE_NAME, MAX_FAILURES, PUBLIC_PATHS, SESSION_SECONDS,
  _resetForTests, _resetRefreshForTests, safeHash, safeNext, signSession, verifySession,
} from "../../middleware.js";

const PASSWORD = "mot-de-passe-de-test-assez-long";
const SECRET = "secret-de-test-0123456789abcdef0123456789";
const BASE = "https://nfl-g.vercel.app";

beforeEach(() => {
  process.env.APP_PASSWORD = PASSWORD;
  process.env.SESSION_SECRET = SECRET;
  process.env.LOGIN_FAIL_DELAY_MS = "0";
  _resetForTests();
});

const get = (path, cookie) =>
  middleware(new Request(BASE + path, { headers: cookie ? { cookie: `${COOKIE_NAME}=${cookie}` } : {} }));

const login = (fields, ip = "203.0.113.7") =>
  middleware(new Request(BASE + "/login", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-real-ip": ip },
    body: new URLSearchParams(fields).toString(),
  }));

test("manifeste, icônes et favicon passent sans cookie", async () => {
  for (const path of PUBLIC_PATHS) assert.equal(await get(path), undefined, path);
  assert.equal(await get("/manifest.webmanifest?v=2"), undefined);
});

test("liste publique limitée au strict nécessaire", () => {
  assert.deepEqual([...PUBLIC_PATHS].sort(), [
    "/apple-touch-icon.png", "/favicon.svg", "/icon-192.png", "/icon-512.png",
    "/icon-maskable-512.png", "/manifest.webmanifest",
  ]);
});

test("pages sans cookie : redirection vers la connexion", async () => {
  for (const path of ["/", "/index.html", "/app.js", "/styles.css", "/config.js", "/inconnu"]) {
    const r = await get(path);
    assert.equal(r.status, 302, path);
    assert.equal(r.headers.get("location"), `/login?next=${encodeURIComponent(path)}`);
    assert.equal(r.headers.get("cache-control"), "no-store");
  }
});

test("données sans cookie : 401 JSON, jamais le contenu", async () => {
  const r = await get("/data/meta.json");
  assert.equal(r.status, 401);
  assert.match(r.headers.get("content-type"), /application\/json/);
  assert.equal((await r.json()).detail, "Connexion requise");
});

test("effectifs sans cookie : 401 aussi (aucune exception pour les nouvelles routes)", async () => {
  for (const path of ["/data/rosters.json", "/data/rosters/HOU.json"]) {
    const r = await get(path);
    assert.equal(r.status, 401, path);
  }
  const token = await signSession(SECRET);
  assert.equal(await get("/data/rosters/HOU.json", token), undefined);
});

test("cookie valide : la requête continue", async () => {
  const token = await signSession(SECRET);
  assert.equal(await get("/", token), undefined);
  assert.equal(await get("/data/games/2026_08_CAR_GB.json", token), undefined);
});

test("logos d'équipe : privés, servis avec une session", async () => {
  const token = await signSession(SECRET);
  for (const path of ["/logos/KC.png", "/logos/dark/KC.png", "/logos/48/KC.png", "/logos/48/dark/KC.png"]) {
    assert.equal((await get(path)).status, 302, path);
    assert.equal(await get(path, token), undefined, path);
  }
});

test("cookie falsifié, mal formé, expiré ou signé avec un autre secret : refusé", async () => {
  const now = Math.floor(Date.now() / 1000);
  const good = await signSession(SECRET);
  const [v, exp, sig] = good.split(".");
  const bad = [
    `${v}.${Number(exp) + 999}.${sig}`,                  // expiration modifiée
    `${v}.${exp}.${sig.slice(0, -2)}AA`,                 // signature modifiée
    await signSession("un-autre-secret-0123456789abcdefghij"), // autre secret
    await signSession(SECRET, now - SESSION_SECONDS - 10),     // expiré
    "n'importe-quoi", "", "v1.123", "v2.9999999999.abc",
  ];
  for (const token of bad) {
    assert.equal(await verifySession(token, SECRET), false, token);
    const r = await get("/data/meta.json", token);
    assert.equal(r.status, 401, token);
  }
});

test("connexion réussie : cookie signé HttpOnly Secure SameSite=Lax d'un an", async () => {
  const r = await login({ password: PASSWORD, next: "/", hash: "#/game/2026_08_CAR_GB" });
  assert.equal(r.status, 303);
  assert.equal(r.headers.get("location"), "/#/game/2026_08_CAR_GB");
  const cookie = r.headers.get("set-cookie");
  for (const attr of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/", `Max-Age=${SESSION_SECONDS}`]) {
    assert.ok(cookie.includes(attr), attr);
  }
  const token = cookie.split(";")[0].split("=").slice(1).join("=");
  assert.ok(await verifySession(token, SECRET));
  assert.equal(await get("/", token), undefined);
});

test("mauvais mot de passe : 401, pas de cookie", async () => {
  const r = await login({ password: "faux", next: "/" });
  assert.equal(r.status, 401);
  assert.equal(r.headers.get("set-cookie"), null);
  assert.match(await r.text(), /Mot de passe incorrect/);
});

test("trop d'essais depuis la même IP : 429, même avec le bon mot de passe", async () => {
  for (let i = 0; i < MAX_FAILURES; i++) assert.equal((await login({ password: "faux" })).status, 401);
  assert.equal((await login({ password: PASSWORD })).status, 429);
  assert.equal((await login({ password: PASSWORD }, "198.51.100.9")).status, 303); // autre IP
});

test("page de connexion servie sans cookie, et déjà connecté -> redirection", async () => {
  const r = await get("/login?next=%2F");
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, /type="password"/);
  assert.match(html, /Accès privé/);
  assert.ok(!/https?:\/\//.test(html), "aucune ressource externe");
  assert.ok(!html.includes(PASSWORD));
  const again = await get("/login?next=%2F", await signSession(SECRET));
  assert.equal(again.status, 302);
  assert.equal(again.headers.get("location"), "/");
});

test("pas de redirection ouverte après connexion", () => {
  for (const evil of ["https://evil.example", "//evil.example", "/\\evil", "javascript:alert(1)", "/login", "/logout"]) {
    assert.equal(safeNext(evil), "/", evil);
  }
  assert.equal(safeNext("/?x=1"), "/?x=1");
  assert.equal(safeHash("#/player/00-0036264"), "#/player/00-0036264");
  assert.equal(safeHash("#<script>"), "");
});

test("déconnexion : cookie effacé", async () => {
  const r = await get("/logout", await signSession(SECRET));
  assert.equal(r.status, 303);
  assert.match(r.headers.get("set-cookie"), /Max-Age=0/);
});

test("variables absentes ou trop courtes : tout est refusé (503), sauf les icônes", async () => {
  for (const [pw, sec] of [["", SECRET], [PASSWORD, ""], ["court", SECRET], [PASSWORD, "court"]]) {
    process.env.APP_PASSWORD = pw;
    process.env.SESSION_SECRET = sec;
    assert.equal((await get("/")).status, 503);
    assert.equal((await get("/data/meta.json")).status, 503);
    assert.equal((await get("/login")).status, 503);
    assert.equal(await get("/icon-512.png"), undefined);
  }
});

test("compatible runtime Edge : aucun module node:, ni Buffer, ni require", async () => {
  const { readFile } = await import("node:fs/promises");
  const src = await readFile(new URL("../../middleware.js", import.meta.url), "utf8");
  const code = src.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n"); // hors commentaires
  assert.doesNotMatch(code, /from\s+["']node:/);
  assert.doesNotMatch(code, /import\s*\(\s*["']node:/);
  assert.doesNotMatch(code, /\bBuffer\b/);
  assert.doesNotMatch(code, /\brequire\s*\(/);
});

test("un cookie quelconque ne donne jamais accès aux pages", async () => {
  for (const token of ["x", "v1.9999999999.AAAA", await signSession("autre-secret-0123456789abcdefghijkl")]) {
    const r = await get("/", token);
    assert.equal(r?.status, 302, token);
  }
});

// --- Bouton « Actualiser » (/api/refresh) ---
const TOKEN = "jeton-github-de-test";
const run = (o) => ({ event: "workflow_dispatch", status: "completed", conclusion: "success", ...o });
const ago = (s) => new Date(Date.now() - s * 1000).toISOString();

// Remplace GitHub : enregistre les appels, aucun accès réseau.
function fakeGithub(t, runs = [], { list = 200, dispatch = 204 } = {}) {
  const calls = [];
  process.env.REFRESH_GITHUB_TOKEN = TOKEN;
  _resetRefreshForTests();
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || "GET", options });
    if (options.method === "POST") return new Response(null, { status: dispatch });
    return new Response(JSON.stringify({ workflow_runs: runs, secret: "détail GitHub" }), { status: list });
  });
  t.after(() => { delete process.env.REFRESH_GITHUB_TOKEN; });
  return { calls, launches: () => calls.filter((c) => c.method === "POST") };
}
const refresh = async (method = "POST", { cookie, origin = BASE, query = "" } = {}) =>
  middleware(new Request(`${BASE}/api/refresh${query}`, {
    method,
    headers: { cookie: `${COOKIE_NAME}=${cookie ?? await signSession(SECRET)}`, ...(origin ? { origin } : {}) },
  }));

test("actualiser : refusé sans session valide, GitHub n'est jamais appelé", async (t) => {
  const gh = fakeGithub(t);
  for (const cookie of ["", "x", await signSession("autre-secret-0123456789abcdefghijkl")]) {
    for (const method of ["GET", "POST"]) assert.equal((await refresh(method, { cookie })).status, 401);
  }
  assert.equal(gh.calls.length, 0);
});

test("actualiser : refusé depuis un autre site", async (t) => {
  const gh = fakeGithub(t);
  for (const origin of ["https://evil.example", "null", ""]) assert.equal((await refresh("POST", { origin })).status, 403);
  assert.equal(gh.calls.length, 0);
});

test("actualiser : sans jeton, seul le bouton est indisponible", async (t) => {
  const gh = fakeGithub(t);
  delete process.env.REFRESH_GITHUB_TOKEN;
  assert.equal((await refresh()).status, 503);
  assert.equal(await get("/", await signSession(SECRET)), undefined);
  assert.equal(gh.calls.length, 0);
});

test("actualiser : lance l'Action sur main, une seule fois malgré deux appuis", async (t) => {
  const gh = fakeGithub(t, [run({ created_at: ago(7200), updated_at: ago(7100) })]);
  const first = await refresh(), second = await refresh();
  assert.equal(first.status, 202);
  assert.equal((await second.json()).since, (await first.json()).since);
  assert.equal(gh.launches().length, 1);
  assert.match(gh.launches()[0].url, /repos\/G0sthlem11\/NFL-G\/actions\/workflows\/deploy\.yml\/dispatches$/);
  assert.deepEqual(JSON.parse(gh.launches()[0].options.body), { ref: "main", inputs: { refresh: "true" } });
});

test("actualiser : suit l'actualisation déjà en cours, ignore un simple push", async (t) => {
  const created_at = ago(40);
  const gh = fakeGithub(t, [run({ event: "schedule", status: "in_progress", conclusion: null, created_at })]);
  assert.equal((await (await refresh()).json()).since, created_at);
  assert.equal(gh.launches().length, 0);
  t.mock.restoreAll();
  const push = fakeGithub(t, [run({ event: "push", status: "in_progress", conclusion: null, created_at })]);
  assert.equal((await refresh()).status, 202);
  assert.equal(push.launches().length, 1);
});

test("actualiser : pause de 5 minutes après une réussite, pas après un échec", async (t) => {
  const recent = { created_at: ago(150), updated_at: ago(60) };
  const gh = fakeGithub(t, [run(recent)]);
  assert.equal((await refresh()).status, 429);
  assert.equal(gh.launches().length, 0);
  t.mock.restoreAll();
  const runs = [];
  fakeGithub(t, runs);
  assert.equal((await refresh()).status, 202);
  runs.push(run({ created_at: ago(1), updated_at: ago(0) })); // lancée puis finie aussitôt
  assert.equal((await refresh()).status, 429);
  t.mock.restoreAll();
  fakeGithub(t, [run({ ...recent, conclusion: "failure" })]);
  assert.equal((await refresh()).status, 202);
});

test("actualiser : état de l'exécution demandée", async (t) => {
  const since = ago(100), query = `?since=${encodeURIComponent(since)}`;
  const old = run({ created_at: ago(9000) });
  for (const [runs, expected] of [
    [[old], "queued"],
    [[run({ created_at: ago(90), status: "in_progress", conclusion: null }), old], "running"],
    [[run({ created_at: ago(90) }), old], "success"],
    [[run({ created_at: ago(90), conclusion: "failure" }), old], "failure"],
  ]) {
    fakeGithub(t, runs);
    assert.deepEqual(await (await refresh("GET", { query })).json(), { status: expected });
    t.mock.restoreAll();
  }
  fakeGithub(t);
  assert.equal((await refresh("GET", { query: "?since=x" })).status, 400);
});

test("actualiser : panne ou refus de GitHub, sans jamais montrer le jeton", async (t) => {
  for (const o of [{ list: 401 }, { list: 500 }, { dispatch: 403 }]) {
    fakeGithub(t, [], o);
    const r = await refresh(), text = await r.text();
    assert.equal(r.status, 502);
    assert.ok(!text.includes(TOKEN) && !text.includes("détail GitHub"));
    t.mock.restoreAll();
  }
});
