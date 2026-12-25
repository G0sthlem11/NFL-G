// Protection par mot de passe du site déployé sur Vercel (Routing Middleware).
//
// Laisse passer sans authentification UNIQUEMENT : le manifeste, les icônes,
// le favicon et la page de connexion (nécessaire pour que Chrome/Google puissent
// créer l'application installable). Tout le reste, /data/*.json compris, exige
// un cookie de session signé.
//
// Variables d'environnement Vercel (jamais dans le code) :
//   APP_PASSWORD    mot de passe d'accès (12 caractères minimum)
//   SESSION_SECRET  clé de signature des cookies (32 caractères minimum ;
//                   la changer déconnecte tous les appareils)
// S'il en manque une, le site refuse tout (503) au lieu de s'ouvrir.
//   REFRESH_GITHUB_TOKEN  facultatif : jeton GitHub du bouton « Actualiser »
//                   (dépôt NFL-G seul, droit Actions en écriture). Il ne sort
//                   jamais d'ici. Sans lui, seul le bouton est indisponible.
//
// Ce fichier ne sert qu'en ligne : le mode local (FastAPI) n'est pas concerné.
//
// Uniquement des API Web standard (Web Crypto, TextEncoder, btoa/atob) : pas de
// `node:*` ni de `Buffer`, absents du runtime Edge sur lequel Vercel compile ce
// middleware. Le même code tourne sous Node 22 pour les tests.

export const COOKIE_NAME = "gd_session";
export const SESSION_SECONDS = 365 * 24 * 3600; // 1 an : pas de reconnexion dans l'app installée
export const PUBLIC_PATHS = new Set([
  "/manifest.webmanifest",
  "/favicon.svg",
  "/apple-touch-icon.png",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-maskable-512.png",
]);
const LOGIN_PATH = "/login";
const LOGOUT_PATH = "/logout";

// Limite basique contre les essais en boucle : 5 échecs par IP sur 15 min, puis
// refus (429) jusqu'à la fin de la fenêtre, et un délai après chaque échec.
// Le compteur vit dans la mémoire de l'instance : il n'est pas partagé entre
// instances. Le vrai rempart reste un mot de passe long et aléatoire.
export const MAX_FAILURES = 5;
const WINDOW_MS = 15 * 60 * 1000;
const failures = new Map(); // ip -> { count, first }

export function _resetForTests() {
  failures.clear();
}

// --- Signature du cookie (Web Crypto) --------------------------------------
const encoder = new TextEncoder();
const keys = new Map(); // secret -> Promise<CryptoKey>, importée une fois par instance

function hmacKey(secret) {
  if (!keys.has(secret)) {
    keys.set(secret, crypto.subtle.importKey(
      "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"],
    ));
  }
  return keys.get(secret);
}

function b64urlEncode(bytes) {
  let bin = "";
  for (const b of new Uint8Array(bytes)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(text) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(text)) return null;
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  try {
    return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

export async function signSession(secret, nowSeconds = Math.floor(Date.now() / 1000)) {
  const payload = `v1.${nowSeconds + SESSION_SECONDS}`;
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret), encoder.encode(payload));
  return `${payload}.${b64urlEncode(sig)}`;
}

export async function verifySession(token, secret, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (typeof token !== "string") return false;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1" || !/^\d{1,12}$/.test(parts[1])) return false;
  if (Number(parts[1]) <= nowSeconds) return false; // expiré
  const sig = b64urlDecode(parts[2]);
  if (!sig) return false;
  // crypto.subtle.verify compare la signature à durée constante.
  return crypto.subtle.verify("HMAC", await hmacKey(secret), sig, encoder.encode(`${parts[0]}.${parts[1]}`));
}

async function samePassword(input, expected) {
  // Empreintes SHA-256 de même longueur, comparées à durée constante.
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(String(input))),
    crypto.subtle.digest("SHA-256", encoder.encode(String(expected))),
  ]);
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

// --- Petits utilitaires -----------------------------------------------------
function readCookie(header, name) {
  for (const part of (header || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

// Destination après connexion : chemin local uniquement (pas de redirection ouverte).
export function safeNext(next) {
  if (typeof next !== "string" || !next.startsWith("/") || next.startsWith("//") || next.includes("\\")) return "/";
  if (next.startsWith(LOGIN_PATH) || next.startsWith(LOGOUT_PATH)) return "/";
  return next.length > 512 ? "/" : next;
}

// Fragment de l'app (#/game/...) conservé après connexion, s'il est sain.
export function safeHash(hash) {
  return typeof hash === "string" && /^#\/[\w\-/]{0,200}$/.test(hash) ? hash : "";
}

function clientIp(request) {
  const h = request.headers;
  return h.get("x-real-ip") || (h.get("x-forwarded-for") || "").split(",")[0].trim() || "inconnue";
}

function isBlocked(ip, now) {
  const f = failures.get(ip);
  if (!f) return false;
  if (now - f.first > WINDOW_MS) {
    failures.delete(ip);
    return false;
  }
  return f.count >= MAX_FAILURES;
}

function recordFailure(ip, now) {
  const f = failures.get(ip);
  if (!f || now - f.first > WINDOW_MS) failures.set(ip, { count: 1, first: now });
  else f.count += 1;
  if (failures.size > 5000) failures.clear(); // garde-fou mémoire
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const failDelayMs = () => Number(process.env.LOGIN_FAIL_DELAY_MS ?? 1500);

const NO_STORE = { "Cache-Control": "no-store" };

function redirect(location, status = 302, extra = {}) {
  return new Response(null, { status, headers: { Location: location, ...NO_STORE, ...extra } });
}

// --- Page de connexion ------------------------------------------------------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function loginPage({ next = "/", error = "", status = 200 } = {}) {
  const html = `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connexion — NFL Gameday</title>
<meta name="robots" content="noindex">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#F2F2F7" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#000000" media="(prefers-color-scheme: dark)">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="manifest" href="/manifest.webmanifest?v=2" crossorigin="use-credentials">
<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png?v=2">
<style>
:root{--bg:#f2f2f7;--surface:#fff;--text:#1c1c1e;--text-2:#5c5c61;--edge:#8a8a90;--accent:#a84a22;--on-accent:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#000;--surface:#1c1c1e;--text:#f5f5f7;--text-2:#a1a1a6;--edge:#6e6e73;--accent:#ff8f5c;--on-accent:#1c1c1e}}
*{box-sizing:border-box}
body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:24px 24px 12vh;background:var(--bg);color:var(--text);font:1.0625rem/1.45 system-ui,-apple-system,"Segoe UI Variable Text","Segoe UI",Roboto,sans-serif;-webkit-tap-highlight-color:transparent}
main{width:100%;max-width:340px;text-align:center}
svg{display:block;width:88px;height:88px;margin:0 auto 12px}
h1{margin:0;font-size:2.125rem;line-height:1.15;font-weight:750;letter-spacing:-.022em}
.sub{margin:6px 0 28px;color:var(--text-2)}
form{display:grid;gap:12px}
label{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
input[type=password]{width:100%;height:52px;padding:0 16px;border:1px solid var(--edge);border-radius:12px;background:var(--surface);color:var(--text);font:inherit;outline:none}
input[type=password]::placeholder{color:var(--text-2);opacity:1}
input[type=password]:focus{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent)}
button{height:52px;border:0;border-radius:999px;background:var(--accent);color:var(--on-accent);font:inherit;font-weight:650;cursor:pointer;touch-action:manipulation;transition:transform .3s cubic-bezier(.2,.8,.2,1)}
button:active{transform:scale(.97);transition-duration:.08s}
button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.error{margin:0;color:var(--accent);font-weight:550}
@media (prefers-reduced-motion:reduce){button{transition:none}button:active{transform:none;opacity:.7}}
</style>
</head>
<body>
<main>
  <svg viewBox="0 0 100 100" aria-hidden="true"><g fill="currentColor"><rect x="20" y="10" width="6" height="48"/><rect x="74" y="10" width="6" height="48"/><rect x="20" y="52" width="60" height="6"/><rect x="47" y="58" width="6" height="34"/></g><circle cx="50" cy="30" r="7" fill="#B4532A"/></svg>
  <h1>NFL Gameday</h1>
  <p class="sub">Accès privé</p>
  <form method="post" action="${LOGIN_PATH}">
    <label for="password">Mot de passe</label>
    <input id="password" name="password" type="password" placeholder="Mot de passe" autocomplete="current-password" required autofocus${error ? ` aria-describedby="error"` : ""}>
    <input type="hidden" name="next" value="${esc(safeNext(next))}">
    <input type="hidden" name="hash" id="hash" value="">
    ${error ? `<p class="error" id="error" role="alert">${esc(error)}</p>` : ""}
    <button type="submit">Entrer</button>
  </form>
</main>
<script>document.getElementById("hash").value = location.hash;</script>
</body>
</html>`;
  return new Response(html, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", ...NO_STORE, "X-Robots-Tag": "noindex" },
  });
}

function configErrorPage() {
  return new Response(
    "Configuration incomplète : définir APP_PASSWORD (12 caractères min.) et SESSION_SECRET (32 caractères min.) dans Vercel, puis redéployer.",
    { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8", ...NO_STORE } },
  );
}

// --- Bouton « Actualiser » (/api/refresh, session obligatoire) ---------------
// POST lance la GitHub Action de déploiement, GET ?since=... en donne l'état.
// Rien de ce que renvoie GitHub n'est transmis tel quel au navigateur.
const REFRESH_PATH = "/api/refresh";
const WORKFLOW_URL = "https://api.github.com/repos/G0sthlem11/NFL-G/actions/workflows/deploy.yml";
export const REFRESH_PAUSE_MS = 5 * 60 * 1000; // après une actualisation réussie
const LAUNCH_GAP_MS = 30 * 1000; // le temps que GitHub affiche l'exécution lancée
let lastLaunch = null; // { at, since } : dernier lancement de cette instance

export function _resetRefreshForTests() {
  lastLaunch = null;
}

const json = (status, body) => new Response(JSON.stringify(body), {
  status,
  headers: { "Content-Type": "application/json; charset=utf-8", ...NO_STORE },
});

function github(path, token, options = {}) {
  return fetch(WORKFLOW_URL + path, {
    ...options,
    signal: AbortSignal.timeout(8000),
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "gameday-refresh",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
}

// Exécutions récentes, sauf celles d'un push : elles ne retéléchargent rien.
async function recentRuns(token) {
  const res = await github("/runs?per_page=20", token);
  if (!res.ok) throw new Error(`GitHub ${res.status}`);
  const runs = ((await res.json()).workflow_runs || []).filter((r) => r.event !== "push");
  return { runs, now: Date.parse(res.headers.get("date") || "") || Date.now() };
}

async function handleRefresh(request, url) {
  if (request.method !== "GET" && request.method !== "POST") return json(405, { detail: "Méthode refusée" });
  // Un lancement ne peut venir que du site lui-même.
  if (request.method === "POST" && request.headers.get("origin") !== url.origin) return json(403, { detail: "Origine refusée" });
  const token = process.env.REFRESH_GITHUB_TOKEN || "";
  if (!token) return json(503, { detail: "Le bouton n'est pas encore configuré." });
  try {
    const { runs, now } = await recentRuns(token);
    if (request.method === "GET") {
      const since = Date.parse(url.searchParams.get("since") || "");
      if (!since) return json(400, { detail: "Paramètre since invalide" });
      const run = runs.filter((r) => Date.parse(r.created_at) >= since).pop();
      if (!run) return json(200, { status: "queued" });
      return json(200, { status: run.status !== "completed" ? "running" : run.conclusion === "success" ? "success" : "failure" });
    }
    // Une seule actualisation à la fois : on suit celle qui tourne déjà.
    const active = runs.find((r) => r.status !== "completed");
    if (active) return json(202, { since: active.created_at });
    const done = runs.find((r) => r.event === "workflow_dispatch" && r.conclusion === "success");
    if (done && now - Date.parse(done.updated_at) < REFRESH_PAUSE_MS) {
      return json(429, { detail: "Données déjà actualisées il y a moins de 5 minutes." });
    }
    if (lastLaunch && Date.now() - lastLaunch.at < LAUNCH_GAP_MS) return json(202, { since: lastLaunch.since });
    const launch = { at: Date.now(), since: new Date(now - 2000).toISOString() };
    lastLaunch = launch;
    const res = await github("/dispatches", token, { method: "POST", body: JSON.stringify({ ref: "main", inputs: { refresh: "true" } }) });
    if (!res.ok) {
      lastLaunch = null;
      throw new Error(`GitHub ${res.status}`);
    }
    return json(202, { since: launch.since });
  } catch (err) {
    const refused = /GitHub (401|403|404)/.test(err.message);
    return json(502, { detail: refused ? "GitHub refuse le jeton : il a peut-être expiré." : "GitHub ne répond pas. Réessaie dans un instant." });
  }
}

// --- Point d'entrée -----------------------------------------------------------
export default async function middleware(request) {
  const url = new URL(request.url);
  const path = url.pathname;

  // Fichiers publics : on laisse Vercel les servir (ne rien renvoyer = continuer).
  if (PUBLIC_PATHS.has(path)) return undefined;

  const password = process.env.APP_PASSWORD || "";
  const secret = process.env.SESSION_SECRET || "";
  if (password.length < 12 || secret.length < 32) return configErrorPage();

  const authenticated = await verifySession(readCookie(request.headers.get("cookie"), COOKIE_NAME), secret);

  if (path === LOGOUT_PATH) {
    return redirect(LOGIN_PATH, 303, {
      "Set-Cookie": `${COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`,
    });
  }

  if (path === LOGIN_PATH) {
    if (request.method === "POST") return handleLogin(request, password, secret);
    const next = url.searchParams.get("next") || "/";
    if (authenticated) return redirect(safeNext(next));
    return loginPage({ next });
  }

  if (authenticated && path === REFRESH_PATH) return handleRefresh(request, url);
  if (authenticated) return undefined; // session valide : on continue

  // Données : 401 (le front redirige vers la connexion) plutôt qu'une page HTML.
  if (path.startsWith("/data/") || path === REFRESH_PATH) {
    return new Response(JSON.stringify({ detail: "Connexion requise" }), {
      status: 401,
      headers: { "Content-Type": "application/json; charset=utf-8", ...NO_STORE },
    });
  }
  return redirect(`${LOGIN_PATH}?next=${encodeURIComponent(path + url.search)}`);
}

async function handleLogin(request, password, secret) {
  const ip = clientIp(request);
  const now = Date.now();
  let form;
  try {
    form = await request.formData();
  } catch {
    return loginPage({ error: "Requête invalide.", status: 400 });
  }
  const next = form.get("next") || "/";

  if (isBlocked(ip, now)) {
    return loginPage({ next, error: "Trop d'essais. Réessaie dans quelques minutes.", status: 429 });
  }

  if (!(await samePassword(form.get("password") || "", password))) {
    recordFailure(ip, now);
    await sleep(failDelayMs());
    return loginPage({ next, error: "Mot de passe incorrect.", status: 401 });
  }

  failures.delete(ip);
  const cookie = `${COOKIE_NAME}=${await signSession(secret)}; Path=/; Max-Age=${SESSION_SECONDS}; HttpOnly; Secure; SameSite=Lax`;
  return redirect(safeNext(next) + safeHash(form.get("hash")), 303, { "Set-Cookie": cookie });
}
