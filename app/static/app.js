// NFL Gameday — front vanilla, routage par hash.
//   #/                 semaine courante
//   #/week/8           semaine
//   #/game/<id>        match
//   #/standings        équipes : classement par division, puis #/roster/HOU (#/rosters y mène aussi)
//   #/standings/conference  équipes : classement par conférence
//   #/rankings/WR      joueurs par poste
//   #/player/<id>      joueur
//   #/best/15          équipe type d'une semaine (#/best : la dernière complète), #/best/season : de la saison
"use strict";

const TZ = "Europe/Paris";
const PLAYOFFS = [
  { week: 19, short: "WC", label: "Wild Card" },
  { week: 20, short: "DIV", label: "Divisional" },
  { week: 21, short: "CONF", label: "Conférence" },
  { week: 22, short: "SB", label: "Super Bowl" },
];

const fmtDay = new Intl.DateTimeFormat("fr-FR", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" });
const fmtTime = new Intl.DateTimeFormat("fr-FR", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
const fmtDayKey = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
const fmtUpdated = new Intl.DateTimeFormat("fr-FR", { timeZone: TZ, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const rtf = new Intl.RelativeTimeFormat("fr", { numeric: "auto" });

const state = { meta: null, teams: new Map(), routeSeq: 0 };
const view = document.getElementById("view");

// --- Utilitaires ------------------------------------------------------
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const dash = (v) => (v === null || v === undefined || v === "" ? "—" : esc(v));
const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// Mode de données, fixé par config.js : "api" (FastAPI, en local) ou
// "static" (export dist/, déployé sur Vercel). Rien à régler à la main.
const MODE = window.GAMEDAY_CONFIG?.mode === "static" ? "static" : "api";

// Seul point d'accès réseau du front. En statique, /api/weeks/8 devient
// /data/weeks/8.json (arborescence miroir produite par py -m app.export).
function dataUrl(path) {
  if (MODE === "api") return path;
  return `/data/${path.replace(/^\/api\//, "")}.json`;
}

// Après une actualisation, le navigateur garde encore 5 minutes les anciens
// fichiers : on lui fait alors tout revérifier.
let revalidate = false;

function api(path, options) {
  return request(dataUrl(path), revalidate ? { cache: "no-cache", ...options } : options);
}

async function request(url, options) {
  const res = await fetch(url, options);
  if (res.status === 401 && MODE === "static") {
    // Session absente ou expirée (protection du site en ligne) : page de
    // connexion, en gardant la page demandée (#/game/...) pour y revenir après.
    location.replace(`/login?next=${encodeURIComponent(location.pathname + location.search)}${location.hash}`);
    return new Promise(() => {}); // la page va changer : on n'affiche pas d'erreur
  }
  if (!res.ok) {
    let detail = res.statusText;
    try { detail = (await res.json()).detail || detail; } catch { /* corps non JSON */ }
    const err = new Error(detail);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

// Réponses gardées 5 minutes : revenir en arrière ou glisser vers la semaine
// voisine n'attend pas le réseau.
const CACHE_MS = 5 * 60 * 1000;
const cache = new Map(); // chemin -> { at, promise, data }

function load(path) {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.promise;
  const entry = { at: Date.now(), data: undefined };
  entry.promise = api(path).then((d) => { entry.data = d; return d; });
  entry.promise.catch(() => { if (cache.get(path) === entry) cache.delete(path); });
  cache.set(path, entry);
  return entry.promise;
}
const loaded = (path) => cache.get(path)?.data;

function relativeTime(date) {
  const minutes = Math.round((date - Date.now()) / 60000);
  if (Math.abs(minutes) < 60) return rtf.format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return rtf.format(hours, "hour");
  return fmtUpdated.format(date);
}

function weekLabel(week) {
  const w = state.meta?.weeks.find((x) => x.week === week);
  if (w) return w.label;
  const p = PLAYOFFS.find((x) => x.week === week);
  return p ? p.label : `Week ${week}`;
}

// Mouvements et gestes (anim.js).
const anim = window.GamedayAnim;

// « Chargement… » différé : l'ancienne page reste affichée tant que les
// données arrivent vite.
let loadingTimer = 0;
function loadingLater(target = view) {
  clearTimeout(loadingTimer);
  const seq = state.routeSeq;
  loadingTimer = setTimeout(() => {
    if (seq !== state.routeSeq) return;
    target.innerHTML = `<p class="state-msg">Chargement…</p>`;
    if (target === view) renderBar();
  }, 300);
}

// Rendu final dans target : la page entière (avec barre, défilement et
// mouvement d'entrée), ou seulement une partie (liste des matchs, tableau).
function paint(html, target = view, { animate = true } = {}) {
  clearTimeout(loadingTimer);
  if (target !== view) {
    target.innerHTML = html;
    if (animate) anim.enter(target, 0);
    settled();
    return;
  }
  const { dir } = nav;
  const leave = dir < 0 ? anim.detach(view) : null;
  view.innerHTML = html;
  renderBar();
  settled();
  anim.enter(view, dir);
  leave?.();
  if (dir) view.focus({ preventScroll: true });
}

function setMessage(text, isError = false) {
  const html = `<p class="state-msg${isError ? " is-error" : ""}">${esc(text)}</p>`;
  if (isError) paint(html);
  else view.innerHTML = html;
}

// --- Navigation -------------------------------------------------------
// Trois onglets. Chaque entrée de l'historique porte son rang (idx) ; stack
// garde pour chacune l'adresse, le titre et la position de défilement.
//   - ouvrir un détail ajoute une étape ;
//   - changer de semaine, de poste ou de vue la remplace ;
//   - Matchs est la racine : depuis un autre onglet, le retour y ramène ;
//   - une feuille ouverte est une étape : le retour la ferme.
const NAV_KEY = "gameday.nav";
const nav = { idx: 0, stack: [], dir: 0, restore: 0, busy: false, sheet: null, after: null };

const currentHash = () => location.hash || "#/";
const isWeekHash = (h) => /^#\/(week\/\d+)?$/.test(h || "#/");
function tabOf(h) {
  if (/^#\/(standings|rosters?)(\/|$)/.test(h)) return "teams";
  if (/^#\/rankings(\/|$)/.test(h)) return "players";
  if (/^#\/best(\/|$)/.test(h)) return "best";
  return isWeekHash(h) ? "week" : null;
}
const isRoot = (h) => tabOf(h) !== null && !/^#\/roster\//.test(h);

// Onglet affiché : celui de la page racine d'où l'on vient.
function activeTab() {
  for (let i = nav.idx; i >= 0; i--) {
    const t = nav.stack[i] && tabOf(nav.stack[i].hash);
    if (t) return t;
  }
  return /^#\/player\//.test(currentHash()) ? "players" : "week";
}

function setNav() {
  const tab = activeTab();
  document.querySelectorAll("[data-tab]").forEach((a) => {
    if (a.dataset.tab === tab) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
}

function saveNav() {
  try { sessionStorage.setItem(NAV_KEY, JSON.stringify(nav.stack)); } catch { /* stockage indisponible */ }
}

function go(hash, { replace = false, dir = replace ? 0 : 1, keepScroll = false, quiet = false } = {}) {
  if (!replace) nav.idx += 1;
  nav.stack.length = nav.idx;
  const y = replace && keepScroll ? window.scrollY : 0;
  nav.stack[nav.idx] = { hash, y };
  history[replace ? "replaceState" : "pushState"]({ idx: nav.idx }, "", hash);
  saveNav();
  nav.dir = dir;
  nav.restore = keepScroll ? null : 0;
  return route(quiet);
}

// Recule de n étapes, puis exécute after (sans afficher la page traversée).
function backThen(n, after) {
  nav.after = after;
  history.go(-n);
}

const toTop = () => window.scrollTo({ top: 0, behavior: anim.reduced() ? "auto" : "smooth" });

function goTab(tab, hash) {
  const here = currentHash();
  if (isRoot(here) && tabOf(here) === tab) {
    // Onglet déjà affiché : semaine courante, puis haut de page.
    const cur = `#/week/${state.meta?.current_week}`;
    if (tab === "week" && here !== "#/" && here !== cur) go("#/", { replace: true });
    else toTop();
    return;
  }
  const base = tab !== "week" && isWeekHash(nav.stack[0]?.hash) ? 1 : 0;
  const root = nav.stack[base];
  const sameTab = root && nav.idx > base && tabOf(root.hash) === tab && isRoot(root.hash);
  if (sameTab) history.go(base - nav.idx);
  else if (nav.idx > base) backThen(nav.idx - base, () => go(hash, { replace: true }));
  else go(hash, { replace: nav.idx === base, dir: 0 });
}

function goBack(fallback) {
  if (nav.idx > 0) history.back();
  else go(fallback, { replace: true, dir: -1 });
}

window.addEventListener("popstate", (e) => {
  const s = e.state;
  const from = nav.stack[nav.idx]?.hash || "#/";
  if (nav.sheet) { // retour avec une feuille ouverte : elle se ferme, la page reste
    const sheet = nav.sheet;
    nav.sheet = null;
    sheet.dismiss();
    if (s?.idx === nav.idx && !s.sheet) { runAfter(); return; }
  }
  if (nav.after) {
    nav.idx = s?.idx ?? 0;
    runAfter();
    return;
  }
  if (typeof s?.idx !== "number") { // adresse saisie à la main
    nav.idx += 1;
    nav.stack.length = nav.idx;
    nav.stack[nav.idx] = { hash: currentHash(), y: 0 };
    history.replaceState({ idx: nav.idx }, "");
    nav.dir = 0;
    nav.restore = 0;
    route();
    return;
  }
  if (s.sheet) { history.back(); return; } // « avancer » vers une feuille refermée
  if (s.idx === nav.idx) return;
  const to = currentHash();
  nav.dir = isRoot(from) && isRoot(to) ? 0 : s.idx < nav.idx ? -1 : 1;
  nav.idx = s.idx;
  nav.stack[nav.idx] ??= { hash: to, y: 0 };
  nav.restore = nav.stack[nav.idx].y || 0;
  route();
});

function runAfter() {
  const f = nav.after;
  nav.after = null;
  f?.();
}

// Position de défilement de la page affichée, relevée au fil de l'eau.
history.scrollRestoration = "manual";
window.addEventListener("scroll", () => {
  if (!nav.busy && nav.stack[nav.idx]) nav.stack[nav.idx].y = window.scrollY;
}, { passive: true });
window.addEventListener("pagehide", saveNav);

// Page prête : position de défilement rétablie, puis relevée à nouveau.
function settled() {
  if (nav.restore !== null) window.scrollTo(0, nav.restore);
  nav.busy = false;
  nav.dir = 0;
  nav.restore = null;
}

// Liens internes : un seul endroit décide s'ils ajoutent une étape.
document.addEventListener("click", (e) => {
  if (e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest('a[href^="#/"]');
  if (!a) return;
  e.preventDefault();
  const to = a.getAttribute("href"), here = currentHash();
  if (a.dataset.tab) { goTab(a.dataset.tab, to); return; }
  if (a.hasAttribute("data-back")) { goBack(to); return; }
  if (to === here) { toTop(); return; }
  if (isWeekHash(to) && isWeekHash(here)) { goWeek(Number(to.split("/")[2])); return; }
  const swap = isRoot(to) && isRoot(here) && tabOf(to) === tabOf(here);
  go(to, { replace: swap, keepScroll: swap && /^#\/rankings/.test(to) });
});

// Retour visuel dès que le doigt se pose (et non au relâchement).
let pressed = null;
const unpress = () => { pressed?.classList.remove("is-pressed"); pressed = null; };
document.addEventListener("pointerdown", (e) => {
  unpress();
  pressed = e.target.closest("a, button:not(:disabled), .pl, tr[data-href]");
  pressed?.classList.add("is-pressed");
}, { passive: true });
["pointerup", "pointercancel", "dragstart"].forEach((t) => document.addEventListener(t, unpress, { passive: true }));

function openSheet(title, html) {
  history.pushState({ idx: nav.idx, sheet: true }, "");
  const s = anim.sheet({
    title, html,
    onClosed: () => { if (nav.sheet === s) { nav.sheet = null; history.back(); } },
  });
  nav.sheet = s;
  return s;
}

// Ferme la feuille, puis agit (l'historique doit d'abord revenir à la page).
function closeSheetThen(f) {
  if (!nav.sheet) { f(); return; }
  nav.after = f;
  history.back();
}

// --- Barre supérieure -------------------------------------------------
// Onglets : le titre de la page est dans la barre, à droite du logo (head, ou
// title), avec ses boutons à droite (actions). Détails : bouton retour (adresse
// de repli dans back), et titre réduit (html) quand le grand est passé dessous.
let bar = {};
const setBar = (b) => { bar = b; };
const topbar = document.getElementById("topbar");
const topbarTitle = document.getElementById("topbar-title");
const barHead = document.getElementById("bar-head");
const barActions = document.getElementById("bar-actions");
const backLink = document.getElementById("back");
const BACK_ICON = `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>`;
let hero = null; // grand titre (ou tableau de score) d'une page de détail

function renderBar() {
  topbarTitle.innerHTML = bar.back ? bar.html || esc(bar.title || "") : "";
  barHead.innerHTML = bar.back ? "" : `<h1 class="page-title">${bar.head || esc(bar.title || "")}</h1>`;
  barActions.innerHTML = bar.actions || "";
  if (nav.stack[nav.idx]) nav.stack[nav.idx].title = bar.title || "";
  backLink.hidden = !bar.back;
  topbar.classList.toggle("has-back", !!bar.back);
  if (bar.back) {
    const label = nav.stack[nav.idx - 1]?.title || bar.back.label;
    backLink.href = bar.back.href;
    backLink.innerHTML = `${BACK_ICON}<span>${esc(label)}</span>`;
    backLink.setAttribute("aria-label", `Retour : ${label}`);
  }
  hero = bar.back ? view.querySelector("[data-hero], .page-title") : null;
  onScrollEdge();
}

// La barre prend sa matière dès que du contenu passe dessous, et son titre
// quand le grand titre a disparu.
function onScrollEdge() {
  topbar.classList.toggle("is-scrolled", window.scrollY > 4);
  const gone = !!hero?.isConnected && hero.getBoundingClientRect().bottom < topbar.offsetHeight + 8;
  topbar.classList.toggle("is-compact", gone);
}
window.addEventListener("scroll", onScrollEdge, { passive: true });
barHead.addEventListener("click", (e) => { if (e.target.closest("[data-weeks]")) openWeeks(); });

// --- Pied de page : données -------------------------------------------
const fmtDataDate = new Intl.DateTimeFormat("fr-FR", { timeZone: TZ, day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });

function renderDataInfo() {
  const m = state.meta;
  document.getElementById("season").textContent = m ? `Saison ${m.season}` : "";
  const updated = document.getElementById("updated");
  if (MODE === "static") {
    const stamp = m?.fetched_at || m?.generated_at;
    updated.textContent = stamp ? `Données du ${fmtDataDate.format(new Date(stamp))}` : "";
    updated.title = m?.generated_at ? `Site généré le ${fmtDataDate.format(new Date(m.generated_at))}` : "";
    return;
  }
  if (m?.fetched_at) {
    const d = new Date(m.fetched_at);
    updated.textContent = `Mis à jour ${relativeTime(d)}`;
    updated.title = fmtUpdated.format(d);
  } else {
    updated.textContent = "";
  }
}

if (MODE === "static") {
  // Version en ligne (protégée par mot de passe) : déconnexion en plus.
  document.querySelector(".foot-actions").insertAdjacentHTML("beforeend", `<a class="text-btn" href="/logout">Se déconnecter</a>`);
}

async function loadMeta() {
  const [meta, teams] = await Promise.all([api("/api/meta"), api("/api/teams")]);
  cache.clear();
  state.meta = meta;
  state.teams = new Map(teams.map((t) => [t.abbr, t]));
  renderDataInfo();
}

// --- Bouton « Actualiser » ---------------------------------
// En local, FastAPI retélécharge les données pendant l'appel. En ligne,
// middleware.js lance la GitHub Action (environ 2 minutes) et on en suit l'état,
// même si l'app a été fermée puis rouverte entre-temps.
const REFRESH_KEY = "gameday.refresh";
const REFRESH_POLL_MS = 10 * 1000;
const REFRESH_MAX_MS = 20 * 60 * 1000;
const refreshBtn = document.getElementById("refresh");

function refreshState(text, busy = false) {
  const info = document.getElementById("refresh-info");
  info.textContent = text;
  info.hidden = !text;
  refreshBtn.disabled = busy;
  refreshBtn.textContent = busy ? "Actualisation…" : "Actualiser";
}

async function showNewData() {
  await loadMeta();
  nav.restore = window.scrollY;
  await route();
}

function pendingRefresh() {
  try {
    const p = JSON.parse(localStorage.getItem(REFRESH_KEY));
    return p && Date.now() - p.at < REFRESH_MAX_MS ? p : null;
  } catch { return null; }
}

async function followRefresh(p) {
  refreshState("Actualisation en cours, environ 2 minutes. Tu peux continuer à utiliser l'app.", true);
  let status = "queued";
  while (Date.now() - p.at < REFRESH_MAX_MS) {
    try {
      ({ status } = await request(`/api/refresh?since=${encodeURIComponent(p.since)}`, { cache: "no-store" }));
    } catch { /* réseau coupé un instant : on réessaie */ }
    if (status === "success" || status === "failure") break;
    await new Promise((r) => setTimeout(r, REFRESH_POLL_MS));
  }
  localStorage.removeItem(REFRESH_KEY);
  revalidate = true;
  // C'est la date des données qui fait foi : l'Action signale aussi en échec un
  // match en retard, alors que le site vient d'être mis à jour.
  const meta = await api("/api/meta");
  if ((meta.fetched_at || meta.generated_at || "") !== p.before) {
    if ((meta.fetched_at || meta.generated_at) !== metaStamp()) await showNewData();
    refreshState("Données actualisées.");
  } else if (status === "success") refreshState("Rien de nouveau : les données étaient déjà à jour.");
  else if (status === "failure") refreshState("L'actualisation a échoué. Le site garde les données précédentes.");
  else refreshState("L'actualisation prend plus de temps que prévu. Reviens voir plus tard.");
}

const refreshFailed = (err) => { console.error(err); refreshState(`Échec : ${err.message}`); };

refreshBtn.addEventListener("click", async () => {
  try {
    if (MODE === "api") {
      refreshState("", true);
      await api("/api/refresh", { method: "POST" });
      await showNewData();
      refreshState("Données actualisées.");
      return;
    }
    refreshState("Lancement de l'actualisation.", true);
    const { since } = await request("/api/refresh", { method: "POST" });
    const p = { since, at: Date.now(), before: metaStamp() };
    localStorage.setItem(REFRESH_KEY, JSON.stringify(p));
    await followRefresh(p);
  } catch (err) { refreshFailed(err); }
});

if (MODE === "static" && pendingRefresh()) followRefresh(pendingRefresh()).catch(refreshFailed);

// Sélecteur segmenté : des boutons, avec un curseur qui glisse.
function segmented(items, current, label) {
  const i = Math.max(0, items.findIndex((x) => x.key === current));
  return `
    <div class="seg" role="group" aria-label="${esc(label)}" style="--n:${items.length};--i:${i}">
      <span class="seg-thumb" aria-hidden="true"></span>
      ${items.map((x) => `<button type="button" data-seg="${esc(x.key)}" aria-pressed="${x.key === current}">${x.html}</button>`).join("")}
    </div>`;
}

// --- Page semaine -----------------------------------------------------
// Couleur d'équipe (barres de comparaison, classe .team-bg) : couleur choisie au build pour chaque thème selon son
// contraste avec le fond (app/data/team_assets.py). Ex. : PIT passe au jaune
// en thème sombre, NO au noir en thème clair.
function teamVars(abbr) {
  const t = state.teams.get(abbr);
  const light = t?.dot_light || t?.color, dark = t?.dot_dark || light;
  return light ? `--team:${esc(light)};--team-dark:${esc(dark)}` : "";
}

// --- Logos d'équipe -----------------------------------------------------
// Un seul composant pour toute l'app. Petits logos (48 px, logos/48/…) à côté
// des abréviations, grands logos (128 px) pour l'en-tête d'un match. La
// variante pour fond sombre (…/dark/…) est choisie par <picture> selon
// prefers-color-scheme.
// Chaque logo est dans une boîte carrée de taille fixe (.logo-box, --logo),
// centré dedans (object-fit: contain) : le texte d'à côté commence toujours au
// même endroit, quelle que soit la forme du logo. Sans logo, ou si l'image ne
// charge pas, la boîte reste, vide : les textes restent alignés.
// alt vide : le texte d'à côté nomme déjà l'équipe, il n'est lu qu'une fois.
function logoImg(src, darkSrc, px, { lazy = true, cls = "team-logo" } = {}) {
  const box = (inner) => `<span class="logo-box ${cls}-wrap${inner ? "" : " is-empty"}" style="--logo:${px}px"${inner ? "" : ' aria-hidden="true"'}>${inner}</span>`;
  if (!src) return box("");
  const dark = darkSrc ? `<source media="(prefers-color-scheme: dark)" srcset="${esc(darkSrc)}">` : "";
  return box(`<picture>${dark}<img class="${cls}" src="${esc(src)}" alt="" width="${px}" height="${px}"${lazy ? ' loading="lazy"' : ""} decoding="async" onerror="this.style.visibility='hidden'"></picture>`);
}

function logoPicture(abbr, px, opts = {}) {
  const t = state.teams.get(abbr);
  const small = px <= 48;
  const src = (small && t?.logo_sm) || t?.logo;
  return logoImg(src, src && ((small && t.logo_sm_dark) || t.logo_dark), px, opts);
}

// Université avec son logo (ESPN, logos/college/), mêmes règles que les logos
// d'équipe. Sans logo : une boîte vide de la même taille, le nom reste aligné.
function collegeBadge(p, size) {
  const logo = logoImg(p.college_logo, p.college_logo_dark, size, { cls: "college-logo" });
  return `<span class="college-badge">${logo}<span class="college-name">${esc(p.college)}</span></span>`;
}

// Logo + abréviation, partout dans l'app (sauf l'en-tête d'un match, qui a
// ses grands logos). Pas de nom en toutes lettres : il apparaît au survol.
// size : 22 px dans les listes, 18 px dans les tableaux, 24 px dans les titres.
// lazy : false pour ce qui est visible dès l'ouverture de la page.
function teamBadge(abbr, { size = 22, lazy = true, cls = "", textCls = "" } = {}) {
  const name = state.teams.get(abbr)?.name;
  return `<span class="team-badge${cls ? ` ${cls}` : ""}"${name ? ` title="${esc(name)}"` : ""}>${logoPicture(abbr, size, { lazy })}<span class="tb-text${textCls ? ` ${textCls}` : ""}">${esc(abbr)}</span></span>`;
}

const CHEVRON = {
  left: `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>`,
  right: `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>`,
  down: `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9.5l6 6 6-6"/></svg>`,
};

// Durée d'un match, coup d'envoi compris : au-delà, un match sans score est
// en attente de publication par nflverse, plus « à venir ».
const GAME_LENGTH_MS = 4 * 3600 * 1000;
const resultPending = (g) => g.status !== "final" && g.kickoff_paris
  && Date.now() - new Date(g.kickoff_paris).getTime() > GAME_LENGTH_MS;

// Classes gagnant / perdant de l'équipe à l'extérieur et à domicile.
function outcomes(g) {
  if (g.status !== "final" || g.away_score === g.home_score) return ["", ""];
  return g.away_score > g.home_score ? ["is-winner", "is-loser"] : ["is-loser", "is-winner"];
}

const teamNick = (abbr) => state.teams.get(abbr)?.nick || state.teams.get(abbr)?.name || abbr;

function gameRow(g, eager = false) {
  const kickoff = g.kickoff_paris ? new Date(g.kickoff_paris) : null;
  const time = kickoff ? fmtTime.format(kickoff) : "—";
  const final = g.status === "final";
  const pending = resultPending(g);
  const [aw, hw] = outcomes(g);
  const line = (abbr, score, cls) => `
    <span class="g-line ${cls}">
      ${logoPicture(abbr, 28, { lazy: !eager })}
      <span class="g-team">${esc(teamNick(abbr))}</span>
      ${final ? `<span class="g-score">${dash(score)}</span>` : ""}
    </span>`;
  const side = final
    ? `<span class="g-state">${g.overtime ? "Final<br>prol." : "Final"}</span><span class="g-note">${g.stats_pending ? "Stats en attente" : esc(time)}</span>`
    : `<span class="g-time">${esc(time)}</span>${pending ? `<span class="g-note">Score en attente</span>` : ""}`;
  const label = final
    ? `${teamNick(g.away_team)} ${g.away_score}, ${teamNick(g.home_team)} ${g.home_score}${g.overtime ? ", après prolongation" : ""}${g.stats_pending ? ", stats en attente" : ""}`
    : `${teamNick(g.away_team)} chez ${teamNick(g.home_team)}, ${time}${pending ? ", score en attente" : ""}`;
  return `
    <a class="game" href="#/game/${esc(g.game_id)}" aria-label="${esc(label)}">
      <span class="g-teams">${line(g.away_team, g.away_score, aw)}${line(g.home_team, g.home_score, hw)}</span>
      <span class="g-side">${side}</span>
    </a>`;
}

function groupByDay(games) {
  const groups = new Map();
  for (const g of games) {
    const d = g.kickoff_paris ? new Date(g.kickoff_paris) : null;
    const key = d ? fmtDayKey.format(d) : "zz";
    if (!groups.has(key)) groups.set(key, { label: d ? capitalize(fmtDay.format(d)) : "Date à confirmer", games: [] });
    groups.get(key).games.push(g);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, v]) => v);
}

const metaStamp = () => state.meta?.fetched_at || state.meta?.generated_at || "";
const weekInfo = (week) => state.meta.weeks.find((w) => w.week === week);
const shownWeek = () => Number(/^#\/week\/(\d+)$/.exec(currentHash())?.[1] ?? state.meta?.current_week ?? 1);

function weekNeighbor(week, dir) {
  const weeks = state.meta.weeks.map((w) => w.week);
  const i = weeks.indexOf(week);
  return i < 0 ? null : weeks[i + dir] ?? null;
}

// Barre de la page Semaine : titre et flèches. Sur mobile, le titre ouvre la
// feuille des semaines ; sur bureau, la bande des semaines est sous la barre.
function weekBar(week) {
  const arrow = (dir) => {
    const w = weekNeighbor(week, dir);
    const icon = dir < 0 ? CHEVRON.left : CHEVRON.right;
    return w === null
      ? `<span class="round-btn is-disabled" aria-hidden="true">${icon}</span>`
      : `<a class="round-btn" href="#/week/${w}" aria-label="${esc(weekLabel(w))}">${icon}</a>`;
  };
  const label = esc(weekLabel(week));
  return {
    title: weekLabel(week),
    head: `<button type="button" class="title-btn" data-weeks aria-haspopup="dialog"><span>${label}</span>${CHEVRON.down}</button><span class="title-txt">${label}</span>`,
    actions: arrow(-1) + arrow(1),
  };
}

function weekStrip(current) {
  const pill = (week, short, title) => (weekInfo(week)
    ? `<a class="pill" href="#/week/${week}" title="${esc(title)}"${week === current ? ' aria-current="page"' : ""}>${esc(short)}</a>`
    : `<span class="pill is-disabled" title="${esc(title)}, pas encore au calendrier">${esc(short)}</span>`);
  const regular = state.meta.weeks.filter((w) => w.week <= 18).map((w) => pill(w.week, String(w.week), w.label));
  return `<nav class="strip week-strip" aria-label="Semaines">${regular.join("")}<span class="strip-gap"></span>${PLAYOFFS.map((p) => pill(p.week, p.short, p.label)).join("")}</nav>`;
}

// Feuille : toutes les semaines, puis les playoffs. pick(semaine) : au choix ;
// playedOnly : seulement les semaines commencées.
function openWeeks(current = shownWeek(), pick = goWeek, playedOnly = false) {
  const cell = (week, short, title) => {
    const info = weekInfo(week);
    const note = !info ? "" : info.finals === info.games ? "Terminé" : info.finals ? "En cours" : "À venir";
    return `<button type="button" class="week-cell" data-week="${week}" aria-label="${esc(title)}${note ? `, ${note}` : ", pas encore au calendrier"}"${week === current ? ' aria-current="true"' : ""}${info && (info.finals || !playedOnly) ? "" : " disabled"}>
      <span class="wc-n">${esc(short)}</span></button>`;
  };
  const regular = state.meta.weeks.filter((w) => w.week <= 18).map((w) => cell(w.week, String(w.week), w.label)).join("");
  const s = openSheet("Semaines", `
    <div class="week-grid">${regular}</div>
    <h3 class="group-label">Playoffs</h3>
    <div class="week-grid">${PLAYOFFS.map((p) => cell(p.week, p.short, p.label)).join("")}</div>`);
  s.body.addEventListener("click", (e) => {
    const b = e.target.closest("[data-week]");
    if (b) closeSheetThen(() => pick(Number(b.dataset.week)));
  });
}

function weekBody(week, games) {
  const playing = new Set(games.flatMap((g) => [g.away_team, g.home_team]));
  const byes = [...state.teams.keys()].filter((t) => !playing.has(t)).sort();
  let shown = 0; // les premiers matchs, visibles à l'ouverture, chargent leurs logos tout de suite
  const days = groupByDay(games).map((d) => `
    <section>
      <h2 class="group-label">${esc(d.label)}</h2>
      <div class="group games">${d.games.map((g) => gameRow(g, shown++ < 6)).join("")}</div>
    </section>`).join("");
  const rest = week <= 18 && byes.length ? `
    <section>
      <h2 class="group-label">Au repos</h2>
      <div class="group byes">${byes.map((t) => teamBadge(t, { size: 24 })).join("")}</div>
    </section>` : "";
  return days + rest;
}

const weekPath = (week) => `/api/weeks/${week}`;
let pager = null;

// Va à une semaine : glissement si c'est la voisine, fondu sinon.
function goWeek(week) {
  pager?.finish();
  const here = shownWeek();
  if (week === here) return;
  const dir = [1, -1].find((d) => weekNeighbor(here, d) === week);
  if (dir && pager && view.querySelector(".week-shell")) pager.go(dir);
  else go(`#/week/${week}`, { replace: isWeekHash(currentHash()) });
}

// Haut de la zone des matchs, sous la barre : là où commence une semaine.
const pagerTop = (root) => Math.max(0, root.getBoundingClientRect().top + window.scrollY - topbar.offsetHeight);

function setupPager(root) {
  const neighborHtml = (dir) => {
    const w = weekNeighbor(shownWeek(), dir);
    if (w === null) return null;
    const games = loaded(weekPath(w));
    if (!games) load(weekPath(w)).then(() => pager?.refresh(), () => {});
    return games ? weekBody(w, games) : `<p class="state-msg">Chargement…</p>`;
  };
  pager = anim.pager(root, {
    neighbor: neighborHtml,
    top: () => Math.max(0, window.scrollY - pagerTop(root)),
    onIntent: (dir) => updateWeekHead(dir ? weekNeighbor(shownWeek(), dir) : shownWeek()),
    onCommit: (dir) => {
      const w = weekNeighbor(shownWeek(), dir);
      const y = Math.min(window.scrollY, pagerTop(root));
      window.scrollTo(0, y);
      go(`#/week/${w}`, { replace: true, keepScroll: true, quiet: true });
    },
  });
}

let headWeek = null;
function updateWeekHead(week) {
  if (headWeek === week) return;
  headWeek = week;
  const focused = barActions.contains(document.activeElement) ? document.activeElement.getAttribute("href") : null;
  const forward = focused && barActions.querySelectorAll("a.round-btn")[0]?.getAttribute("href") !== focused;
  setBar(weekBar(week));
  renderBar();
  if (focused) { // le focus reste sur la même flèche
    const arrows = barActions.querySelectorAll("a.round-btn");
    (forward ? arrows[arrows.length - 1] : arrows[0])?.focus({ preventScroll: true });
  }
  view.querySelectorAll(".week-strip a").forEach((a) => {
    if (a.getAttribute("href") === `#/week/${week}`) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
  document.title = `${weekLabel(week)} — NFL Gameday`;
}

async function renderWeek(week, quiet = false) {
  const info = weekInfo(week);
  // Coquille déjà affichée (on vient d'une autre semaine) : seule la liste
  // change. Sinon (autre page, ou données rafraîchies) : rendu complet.
  let shell = view.querySelector(".week-shell");
  if (shell && shell.dataset.stamp !== metaStamp()) shell = null;
  if (shell) updateWeekHead(week);
  else setBar(weekBar(week));
  const body = shell?.querySelector(".week-body");
  const render = (html) => {
    if (body) {
      paint(html, body, { animate: !quiet });
      if (nav.stack[nav.idx]) nav.stack[nav.idx].title = weekLabel(week);
    } else {
      headWeek = week;
      document.title = `${weekLabel(week)} — NFL Gameday`;
      paint(`
        <div class="week-shell" data-stamp="${esc(metaStamp())}">
          ${weekStrip(week)}
          <div class="week-pager"><div class="week-body">${html}</div></div>
        </div>`);
      setupPager(view.querySelector(".week-pager"));
    }
    // Semaines voisines prêtes avant le premier glissement.
    [1, -1].map((d) => weekNeighbor(week, d)).filter((w) => w !== null).forEach((w) => load(weekPath(w)).catch(() => {}));
  };

  if (!info) {
    render(`<p class="state-msg">Cette semaine n'est pas encore au calendrier.</p>`);
    return;
  }
  loadingLater(body || view);
  const seq = state.routeSeq;
  let games;
  try {
    games = await load(weekPath(week));
  } catch (err) {
    if (seq !== state.routeSeq) return;
    render(`<p class="state-msg is-error">Impossible de charger la semaine : ${esc(err.message)}</p>`);
    return;
  }
  if (seq !== state.routeSeq) return; // l'utilisateur a changé de page entre-temps
  render(weekBody(week, games));
}

// --- Page match ---------------------------------------------------------
const nf1 = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });
const num = (v) => (v === null || v === undefined ? "—" : nf1.format(v));
const ROOF = { outdoors: "En extérieur", dome: "Sous dôme", closed: "Toit fermé", open: "Toit ouvert" };

// Sans aucune stat cette saison, un joueur n'a pas de page : simple nom.
function playerLink(p) {
  if (p.has_page === false) return `<span>${esc(p.name)}</span>`;
  return `<a class="player-link" href="#/player/${encodeURIComponent(p.player_id)}">${esc(p.name)}</a>`;
}

function teamName(abbr) {
  return state.teams.get(abbr)?.name || abbr;
}

function conditions(g) {
  const parts = [];
  if (g.stadium) parts.push(esc(g.stadium));
  if (g.roof) parts.push(esc(ROOF[g.roof] || g.roof));
  if (g.temp_f !== null && g.temp_f !== undefined) parts.push(`${Math.round((g.temp_f - 32) * 5 / 9)} °C`);
  if (g.wind_mph !== null && g.wind_mph !== undefined) parts.push(`vent ${Math.round(g.wind_mph * 1.609)} km/h`);
  return parts.join(" · ");
}

function quarterTable(g) {
  if (!g.quarters.length) return "";
  const head = g.quarters.map((q) => `<th scope="col">${esc(q.period)}</th>`).join("");
  const row = (abbr, side, total) => `
    <tr><th scope="row">${teamBadge(abbr, { size: 22, lazy: false })}</th>${g.quarters.map((q) => `<td>${dash(q[side])}</td>`).join("")}<td class="total">${dash(total)}</td></tr>`;
  return `
    <section>
      <h2 class="group-label">Par quart-temps</h2>
      <div class="group">
        <table class="quarters">
          <thead><tr><th scope="col"><span class="visually-hidden">Équipe</span></th>${head}<th scope="col">Total</th></tr></thead>
          <tbody>${row(g.away_team, "away", g.away_score)}${row(g.home_team, "home", g.home_score)}</tbody>
        </table>
      </div>
    </section>`;
}

// better : "high" (plus grand = mieux), "low", ou null (pas de comparaison)
const TEAM_ROWS = [
  { label: "Yards totaux", get: (s) => s.total_yards, better: "high" },
  { label: "Yards à la passe (nets)", get: (s) => s.net_passing_yards, better: "high" },
  { label: "Yards à la course", get: (s) => s.rushing_yards, better: "high" },
  { label: "Passes complétées", get: (s) => s.completions, fmt: (s) => s.completions == null ? "—" : `${s.completions}/${dash(s.attempts)}`, better: null },
  { label: "Courses", get: (s) => s.carries, better: null },
  { label: "Sacks subis", get: (s) => s.sacks_suffered, better: "low" },
  { label: "Pénalités", get: (s) => s.penalties, better: "low" },
];

// Une ligne par stat : les deux valeurs, et une barre partagée à proportion,
// aux couleurs des équipes. La meilleure valeur est en gras.
function teamStatsTable(g, a, h) {
  if (!a || !h) return "";
  const rows = TEAM_ROWS.map((r) => {
    const va = r.get(a), vh = r.get(h);
    let ca = "", ch = "";
    if (r.better && va != null && vh != null && va !== vh) {
      const aBetter = r.better === "high" ? va > vh : va < vh;
      ca = aBetter ? "is-better" : ""; ch = aBetter ? "" : "is-better";
    }
    const f = r.fmt || ((s) => dash(r.get(s)));
    const wa = Math.max(0, va ?? 0), wh = Math.max(0, vh ?? 0);
    const share = wa + wh ? `<span class="cmp-bar" aria-hidden="true"><i class="team-bg" style="flex-grow:${wa};${teamVars(g.away_team)}"></i><i class="team-bg" style="flex-grow:${wh};${teamVars(g.home_team)}"></i></span>`
      : `<span class="cmp-bar is-empty" aria-hidden="true"><i></i></span>`;
    return `<tr><td class="${ca}">${f(a)}</td><th scope="row">${r.label}${share}</th><td class="${ch}">${f(h)}</td></tr>`;
  }).join("");
  return `
    <section>
      <h2 class="group-label">Statistiques d'équipe</h2>
      <div class="group">
        <table class="cmp">
          <thead><tr><th scope="col">${teamBadge(g.away_team, { size: 22 })}</th><td></td><th scope="col">${teamBadge(g.home_team, { size: 22 })}</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </section>`;
}

function statCells(cells) {
  return `<dl class="stat-cells">${cells.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>`;
}

// --- Portraits -----------------------------------------------------------
// nflverse donne l'original du CDN de la NFL : un PNG de 3400 × 2450 px
// (4 à 6 Mo) au format paysage. Réduit d'un coup à 36 px, il crénelait, et le
// visage n'occupait qu'une petite partie du cercle. On demande au même CDN,
// pour la même image, un carré recadré sur le visage (c_thumb,g_face) à 4 fois
// la taille affichée, en qualité maximale (q_auto:best).
const HEADSHOT_RE = /^(https:\/\/static\.www\.nfl\.com\/image\/(?:upload|private))\/[^/]+\/(league\/[^?#]+)$/;
const HEADSHOT_SIZES = { sm: 44, lg: 84 };

function headshotUrl(url, px) {
  const m = HEADSHOT_RE.exec(url || "");
  return m ? `${m[1]}/c_thumb,g_face,w_${px},h_${px},f_auto,q_auto:best/${m[2]}` : url;
}

// Repli : silhouette neutre, à la même taille que le portrait.
function silhouette(cls) {
  return `<span class="${cls} is-empty" aria-hidden="true"><svg viewBox="0 0 36 36" focusable="false"><circle cx="18" cy="14" r="6.5"/><path d="M5 36c1-8 6.5-12 13-12s12 4 13 12z"/></svg></span>`;
}

function headshotFallback(img) {
  img.outerHTML = silhouette(img.className);
}

function headshot(p, size = "sm") {
  const cls = size === "lg" ? "headshot headshot-lg" : "headshot";
  const dim = HEADSHOT_SIZES[size];
  if (!p?.headshot_url) return silhouette(cls);
  return `<img class="${cls}" src="${esc(headshotUrl(p.headshot_url, dim * 4))}" width="${dim}" height="${dim}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="headshotFallback(this)">`;
}

// --- Joueurs du match (app/data/key_players.py) --------------------------
const made = (m, a) => (a ? `${m ?? 0}/${a}` : "—");

function qbStats(p) {
  // Entré sans tenter de passe : ses courses, ou rien.
  if (!p.attempts) return hasOffense(p) ? offenseStats(p) : "";
  return statCells([
    ["C/A", made(p.completions, p.attempts)], ["Yds", num(p.passing_yards)], ["TD", num(p.passing_tds)],
    ["INT", num(p.interceptions)], ["Sacks", num(p.sacks_suffered)],
    ["Course", p.carries ? (p.rushing_yards < 0 ? `${p.carries} (−${-p.rushing_yards})` : `${p.carries}–${num(p.rushing_yards)}`) : "—"],
  ]);
}

// Seules les stats qui comptent pour ce joueur : course s'il a couru,
// réception s'il a été ciblé, et ses TD.
function offenseStats(p) {
  const cells = [];
  if (p.carries) cells.push(["Courses", num(p.carries)], ["Yds course", num(p.rushing_yards)]);
  if (p.targets || p.receptions) cells.push(["Réc.", made(p.receptions, p.targets)], ["Yds réc.", num(p.receiving_yards)]);
  cells.push(["TD", num((p.rushing_tds || 0) + (p.receiving_tds || 0))]);
  return statCells(cells);
}

function defenseStats(p, withPressures) {
  return statCells([
    ["Plaq.", num(p.tackles)], ["Sacks", num(p.sacks)], ["INT", num(p.def_interceptions)],
    ["PD", num(p.passes_defended)], ["QB hits", num(p.qb_hits)],
    ...(withPressures ? [["Press.", num(p.pressures)]] : []),
  ]);
}

function kickerStats(p) {
  return statCells([["FG", made(p.fg_made, p.fg_att)], ["Long", p.fg_att ? num(p.fg_long) : "—"], ["XP", made(p.pat_made, p.pat_att)]]);
}

// Un joueur qui a joué sans rien au tableau n'affiche pas une ligne de zéros.
const hasOffense = (p) => !!(p.carries || p.targets || p.receptions || p.rushing_yards || p.receiving_yards || p.rushing_tds || p.receiving_tds);
const hasDefense = (p) => !!(p.tackles || p.sacks || p.def_interceptions || p.passes_defended || p.qb_hits || p.pressures);

const posOf = (p, fallback) => esc(p.position || fallback);

const snapText = (n) => (n ? `${n} snap${n > 1 ? "s" : ""}` : "");

// Ligne de joueur : portrait, nom, poste, snaps et stats éventuelles.
// Toute la ligne mène à la page du joueur, s'il en a une.
function playerRow(p, { fallback = "", snaps = "", stats = "", mvp = false }) {
  return `
    <li class="pl">
      ${headshot(p)}
      <div class="pl-main">
        <p class="pl-name">${playerLink(p)}${mvp ? `<span class="mvp-tag">MVP</span>` : ""}</p>
        <p class="pl-meta">${[posOf(p, fallback), snaps].filter(Boolean).join(" · ")}</p>
        ${stats}
      </div>
    </li>`;
}

// Tous les joueurs du match, attaque (avec le kicker) ou défense selon le
// second sélecteur : une colonne par équipe sur bureau, un sélecteur d'équipe sur
// mobile. Les catégories des deux équipes partagent les mêmes rangées.
function keyPlayers(k) {
  if (!k) return "";
  const { away, home } = k;
  const plural = (n, word) => (n > 1 ? `${word}s` : word);
  const most = (key) => Math.max(away[key].length, home[key].length);
  // Le MVP garde sa place dans sa catégorie, en plus de sa carte.
  const isMvp = (p, category) => k.mvp?.category === category && k.mvp.player.player_id === p.player_id;
  const rows = [
    {
      unit: "offense",
      title: plural(most("quarterbacks"), "Quarterback"),
      items: (s) => s.quarterbacks.map((p) => playerRow(p, { fallback: "QB", snaps: snapText(p.offense_snaps), stats: qbStats(p), mvp: isMvp(p, "qb") })),
      empty: "Aucune passe tentée.",
    },
    {
      unit: "offense",
      title: "Coureurs et receveurs",
      items: (s) => s.offense.map(({ player: p }) => playerRow(p, { snaps: snapText(p.offense_snaps), stats: hasOffense(p) ? offenseStats(p) : "", mvp: isMvp(p, "offense") })),
      empty: "Aucun joueur offensif avec des stats.",
    },
    ...(k.snaps_available ? [{
      unit: "offense",
      title: "Ligne offensive",
      items: (s) => s.offensive_line.map((p) => playerRow(p, { snaps: snapText(p.offense_snaps) })),
      empty: "Aucun joueur de ligne.",
    }] : []),
    {
      unit: "defense",
      title: "Défenseurs",
      items: (s) => s.defense.map(({ player: p }) => playerRow(p, {
        snaps: snapText(p.defense_snaps) || (k.snaps_available ? "équipes spéciales" : ""),
        stats: hasDefense(p) ? defenseStats(p, k.pressures_available) : "", mvp: isMvp(p, "defense"),
      })),
      empty: "Aucun joueur défensif avec des stats.",
    },
    {
      unit: "offense",
      title: plural(most("kickers"), "Kicker"),
      items: (s) => s.kickers.map((p) => playerRow(p, { fallback: "K", stats: kickerStats(p), mvp: isMvp(p, "kicker") })),
      empty: "Aucun coup de pied tenté.",
    },
  ];
  const team = (s, side) => `
    <div class="kp-side" data-side="${side}">
      <h3 class="kp-side-name">${teamBadge(s.team, { size: 24 })}</h3>
      ${rows.map((r) => {
        const items = r.items(s);
        return `<h3 class="group-label" data-unit="${r.unit}">${r.title}</h3>
          ${items.length ? `<ul class="group" data-unit="${r.unit}">${items.join("")}</ul>` : `<p class="group group-empty" data-unit="${r.unit}">${r.empty}</p>`}`;
      }).join("")}
    </div>`;
  const side = state.kpSide === "home" ? "home" : "away";
  const unit = state.kpUnit === "defense" ? "defense" : "offense";
  return `
    <section class="kp" data-show="${side}" data-show-unit="${unit}">
      <div class="kp-head">
        <h2 class="section-h">Joueurs</h2>
        ${segmented([away, home].map((s, i) => ({ key: i ? "home" : "away", html: teamBadge(s.team, { size: 22 }) })), side, "Équipe")}
        ${segmented([{ key: "offense", html: "Attaque" }, { key: "defense", html: "Défense" }], unit, "Unité")}
      </div>
      <div class="kp-sides">${team(away, "away")}${team(home, "home")}</div>
    </section>`;
}

function mvpCard(k) {
  if (!k?.mvp) return "";
  const { player: p, category } = k.mvp;
  const stats = { qb: qbStats, offense: offenseStats, kicker: kickerStats, defense: (x) => defenseStats(x, k.pressures_available) }[category](p);
  return `
    <section>
      <h2 class="group-label">MVP du match</h2>
      <div class="group mvp pl">
        <div class="mvp-id">
          ${futCard(p, { rating: rating(p) })}
          <div>
            <p class="mvp-name">${playerLink(p)}</p>
            <p class="pl-meta">${teamBadge(p.team, { size: 20 })}<span>${posOf(p, "")}</span></p>
          </div>
        </div>
        ${stats}
      </div>
    </section>`;
}

view.addEventListener("click", (e) => {
  const b = e.target.closest(".kp [data-seg]");
  if (!b) return;
  if (!pickSegment(b)) return;
  const kp = b.closest(".kp"), key = b.dataset.seg;
  if (key === "offense" || key === "defense") kp.dataset.showUnit = state.kpUnit = key;
  else kp.dataset.show = state.kpSide = key;
  anim.enter(kp.querySelector(".kp-sides"), 0);
});

function scoreboard(g) {
  const final = g.status === "final";
  const kickoff = g.kickoff_paris ? new Date(g.kickoff_paris) : null;
  const [aw, hw] = outcomes(g);
  const team = (abbr) => `
    <a class="sb-team" href="${rosterHref(abbr)}" title="Effectif de ${esc(teamName(abbr))}">
      ${logoPicture(abbr, 72, { lazy: false })}
      <span class="sb-name">${esc(teamNick(abbr))}</span>
    </a>`;
  const status = final ? (g.overtime ? "Final après prolongation" : "Final")
    : resultPending(g) ? "Score en attente de publication par nflverse" : "Heure de Paris";
  const middle = final
    ? `<p class="sb-score" aria-label="${g.away_score} à ${g.home_score}"><span class="${aw}">${dash(g.away_score)}</span><span class="${hw}">${dash(g.home_score)}</span></p>`
    : `<p class="sb-score is-time">${kickoff ? fmtTime.format(kickoff) : "—"}</p>`;
  const when = kickoff ? `${capitalize(fmtDay.format(kickoff))}${final ? `, ${fmtTime.format(kickoff)}` : ""}` : "Date à confirmer";
  return `
    <header class="hero" data-hero>
      <h1 class="visually-hidden">${esc(teamName(g.away_team))} chez ${esc(teamName(g.home_team))}, ${esc(g.week_label)}</h1>
      <div class="scoreboard">${team(g.away_team)}<div class="sb-mid">${middle}<p class="sb-status">${status}</p></div>${team(g.home_team)}</div>
      <p class="sb-when">${esc(when)}</p>
      ${conditions(g) ? `<p class="sb-when">${conditions(g)}</p>` : ""}
    </header>`;
}

// Titre réduit de la barre : les deux logos et le score.
function barScore(g) {
  const logo = (t) => logoPicture(t, 24, { lazy: false });
  const [aw, hw] = outcomes(g);
  const mid = g.status === "final"
    ? `<span class="${aw}">${dash(g.away_score)}</span><span class="${hw}">${dash(g.home_score)}</span>` : "<span>@</span>";
  return `<span class="bar-score">${logo(g.away_team)}${mid}${logo(g.home_team)}</span>`;
}

async function renderGame(gameId) {
  setBar({ title: "Match", back: { href: "#/", label: "Matchs" } });
  loadingLater();
  const seq = state.routeSeq;
  let d;
  try {
    d = await load(`/api/games/${encodeURIComponent(gameId)}`);
  } catch (err) {
    if (seq === state.routeSeq) setMessage(err.status === 404 ? "Match introuvable." : `Erreur : ${err.message}`, true);
    return;
  }
  if (d.key_players?.mvp) await loadRatings();
  if (seq !== state.routeSeq) return;
  const g = d.game;
  document.title = `${g.away_team} – ${g.home_team}, ${g.week_label} — NFL Gameday`;
  setBar({ title: `${g.away_team} – ${g.home_team}`, html: barScore(g), back: { href: `#/week/${g.week}`, label: g.week_label } });
  if (state.kpGame !== g.game_id) { state.kpGame = g.game_id; state.kpSide = "away"; state.kpUnit = "offense"; }
  // Terminé, mais stats des joueurs pas encore publiées : une mention plutôt
  // que des tableaux de « — » et des listes vides.
  const pending = `<p class="group group-empty">Stats en attente de publication. nflverse les publie en général quelques heures après le match ; elles apparaîtront à la prochaine mise à jour.</p>`;
  const body = g.status !== "final" ? ""
    : g.stats_pending ? `${quarterTable(g)}${pending}`
    : `<div class="game-cols"><div>${quarterTable(g)}${mvpCard(d.key_players)}</div>${teamStatsTable(g, d.away_stats, d.home_stats)}</div>
       ${keyPlayers(d.key_players)}`;
  paint(`<article class="match">${scoreboard(g)}${body}</article>`);
}

// --- Conférences : AFC ou NFC sur mobile, les deux sur bureau -------------
state.conf = "AFC";
const confSwitch = () => segmented(["AFC", "NFC"].map((c) => ({ key: c, html: c })), state.conf, "Conférence");

// Fait glisser le curseur d'un sélecteur vers le bouton b.
function pickSegment(b) {
  const seg = b.closest(".seg"), buttons = [...seg.querySelectorAll("[data-seg]")];
  if (b.getAttribute("aria-pressed") === "true") return false;
  seg.style.setProperty("--i", buttons.indexOf(b));
  buttons.forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  return true;
}

view.addEventListener("click", (e) => {
  const b = e.target.closest(".conf-switch [data-seg]");
  if (b && pickSegment(b)) {
    const box = b.closest(".confs");
    box.dataset.conf = state.conf = b.dataset.seg;
    anim.enter(box.querySelector(`[data-c="${state.conf}"]`), 0);
    return;
  }
  const s = e.target.closest(".stand-switch [data-seg]");
  if (s && pickSegment(s)) {
    go(s.dataset.seg === "conference" ? "#/standings/conference" : "#/standings", { replace: true });
    return;
  }
  // Ligne de tableau : toute la ligne mène à la page de son lien.
  const row = e.target.closest("tr[data-href]");
  if (row && !e.target.closest("a, button")) go(row.dataset.href);
});

// --- Classement -------------------------------------------------------
const fmtDiff = (v) => (v > 0 ? `+${v}` : v < 0 ? `−${-v}` : "0");

// Symboles de playoffs (app/data/clinch.py), à droite du nom de l'équipe.
const mark = (path) => `<svg class="mark" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${path}</svg>`;
const MARKS = {
  star: mark(`<path d="M12 2.800l2.850 5.900 6.450.9-4.700 4.500 1.150 6.400L12 17.400l-5.750 3.100 1.150-6.400-4.700-4.500 6.450-.9z"/>`),
  division: mark(`<path d="M7 3h10v7a5 5 0 0 1-10 0z"/><path class="ln" d="M7 5H3.500v1.500A3.500 3.500 0 0 0 7 10M17 5h3.500v1.500A3.500 3.500 0 0 1 17 10M12 15v4"/><rect x="7" y="18.500" width="10" height="2.700" rx="1.200"/>`),
  playoffs: mark(`<rect x="4.500" y="10.500" width="15" height="10.500" rx="2.600"/><path class="ln" d="M8 11V7.500a4 4 0 0 1 8 0V11"/>`),
  out: mark(`<path class="ln" d="M6 6l12 12M18 6L6 18"/>`),
};
const MARK_LABELS = { division: "Division assurée", playoffs: "Qualifiée pour les playoffs", out: "Éliminée" };
const STAR_LABELS = { seed: "Première place de la conférence assurée", champion: "Championne de conférence" };

function standingMarks(r) {
  const one = (icon, label) => `<span class="st-mark" title="${label}">${icon}<span class="visually-hidden">${label}</span></span>`;
  return (r.clinch ? one(MARKS[r.clinch], MARK_LABELS[r.clinch]) : "") + (r.star ? one(MARKS.star, STAR_LABELS[r.star]) : "");
}

// Légende : seulement les symboles présents sur la page.
function marksLegend(divisions) {
  const rows = divisions.flatMap((d) => d.rows);
  const items = ["division", "playoffs", "out"].filter((k) => rows.some((r) => r.clinch === k)).map((k) => [MARKS[k], MARK_LABELS[k]]);
  const star = rows.find((r) => r.star === "champion") || rows.find((r) => r.star);
  if (star) items.push([MARKS.star, STAR_LABELS[star.star]]);
  return items.length ? `<ul class="marks-legend">${items.map(([i, l]) => `<li>${i}${l}</li>`).join("")}</ul>` : "";
}

// ranked : avec le rang de conférence devant chaque équipe.
function standingsTable(d, ranked = false) {
  return `
    <div class="division">
      ${d.name ? `<h3 class="group-label">${esc(d.name)}</h3>` : ""}
      <div class="group">
        <table class="data standings">
          <thead><tr><th scope="col"><span class="visually-hidden">Équipe</span></th><th scope="col" title="Victoires-défaites(-nuls)">Bilan</th><th scope="col" title="Différence de points">Diff.</th></tr></thead>
          <tbody>${d.rows.map((r) => `
            <tr data-href="${rosterHref(r.team)}">
              <th scope="row"><a class="st-team" href="${rosterHref(r.team)}" title="${esc(r.name)}">${ranked ? `<span class="st-rank">${r.conf_rank}</span>` : ""}${logoPicture(r.team, 26)}<span>${esc(teamNick(r.team))}</span>${standingMarks(r)}</a></th>
              <td class="is-strong">${record(r)}</td>
              <td>${fmtDiff(r.diff)}</td>
            </tr>`).join("")}</tbody>
        </table>
      </div>
    </div>`;
}

// Une conférence : toutes ses équipes à la suite, selon leur bilan.
const conferenceTable = (divisions) =>
  standingsTable({ rows: divisions.flatMap((d) => d.rows).sort((a, b) => a.conf_rank - b.conf_rank) }, true);

async function renderStandings(arg) {
  const byConf = arg === "conference";
  document.title = "Équipes — NFL Gameday";
  setBar({ title: "Équipes" });
  loadingLater();
  const seq = state.routeSeq;
  let divisions;
  try {
    divisions = await load("/api/standings");
  } catch (err) {
    if (seq === state.routeSeq) setMessage(`Impossible de charger le classement : ${err.message}`, true);
    return;
  }
  if (seq !== state.routeSeq) return;
  const tables = (list) => (byConf ? conferenceTable(list) : list.map((d) => standingsTable(d)).join(""));
  paint(`
    <div class="stand-switch">${segmented([{ key: "division", html: "Division" }, { key: "conference", html: "Conférence" }], byConf ? "conference" : "division", "Classement")}</div>
    <div class="confs${byConf ? " is-conf" : ""}" data-conf="${state.conf}">
      <div class="conf-switch">${confSwitch()}</div>
      ${["AFC", "NFC"].map((c) => `<section class="conf" data-c="${c}"><h2 class="section-h">${c}</h2><div class="divisions">${tables(divisions.filter((d) => d.conference === c))}</div></section>`).join("")}
    </div>
    ${marksLegend(divisions)}
    <p class="note">Saison régulière ${state.meta.season}, calculée à partir des résultats.</p>`);
}

// --- Stats par poste (fiches joueurs et classements) ---------------------
// Les mêmes colonnes servent au résumé de saison, au tableau match par match
// et à l'onglet Classements. Types : "count" (somme, ou moyenne par match),
// "pct" (ratio, jamais divisé), "made" (réussis/tentés), "max" (plus long FG).
const OFF_POSITIONS = new Set(["RB", "HB", "FB", "WR", "TE"]);
const DEF_POSITIONS = new Set(["DE", "DT", "NT", "DL", "DI", "ED", "EDGE", "LB", "ILB", "MLB", "OLB",
  "CB", "DB", "S", "FS", "SS", "SAF"]);
const col = (k, title, f, type = "count") => ({ k, title, f, type });
const STAT_GROUPS = {
  qb: [
    { label: "Passe", cols: [
      col("Yds", "Yards à la passe", (l) => l.passing_yards),
      col("TD", "TD à la passe", (l) => l.passing_tds),
      col("INT", "Interceptions", (l) => l.interceptions),
      col("Comp.", "Pourcentage de passes complétées", (l) => (l.attempts ? (100 * (l.completions || 0)) / l.attempts : null), "pct"),
    ] },
    { label: "Course", cols: [
      col("Yds", "Yards à la course", (l) => l.rushing_yards),
      col("TD", "TD à la course", (l) => l.rushing_tds),
    ] },
  ],
  offense: [
    { label: "Réception", cols: [
      col("Yds", "Yards en réception", (l) => l.receiving_yards),
      col("TD", "TD en réception", (l) => l.receiving_tds),
    ] },
    { label: "Course", cols: [
      col("Yds", "Yards à la course", (l) => l.rushing_yards),
      col("TD", "TD à la course", (l) => l.rushing_tds),
    ] },
  ],
  defense: [
    { label: "Défense", cols: [
      col("Plaq.", "Plaquages (solo + assistés)", (l) => l.tackles),
      col("Sacks", "Sacks", (l) => l.sacks),
      col("QB hits", "QB hits", (l) => l.qb_hits),
      col("INT", "Interceptions", (l) => l.def_interceptions),
      col("PD", "Passes déviées", (l) => l.passes_defended),
    ] },
  ],
  kicker: [
    { label: "Coups de pied", cols: [
      col("FG", "Field goals réussis / tentés", (l) => [l.fg_made, l.fg_att], "made"),
      col("Long", "Plus long field goal réussi", (l) => l.fg_long, "max"),
      col("XP", "Extra points réussis / tentés", (l) => [l.pat_made, l.pat_att], "made"),
    ] },
  ],
};

// Fiche joueur : type de résumé selon le poste (null : fiche d'origine,
// pour les kickers, punters, joueurs de ligne…).
function statKind(position) {
  if (position === "QB") return "qb";
  if (OFF_POSITIONS.has(position)) return "offense";
  if (DEF_POSITIONS.has(position)) return "defense";
  return null;
}

const nfAvg = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

// Valeur affichée. games : diviseur en mode « moyenne par match » (sinon null).
function statText(c, l, games = null) {
  const v = c.f(l);
  const fmt = (x) => (games ? nfAvg.format(x / games) : nf1.format(x));
  if (c.type === "pct") return v === null || v === undefined ? "—" : `${nfAvg.format(v)} %`;
  if (c.type === "made") return v[1] ? `${fmt(v[0] || 0)}/${fmt(v[1])}` : "—";
  if (c.type === "max") return num(v);
  return v === null || v === undefined ? "—" : fmt(v);
}

function statSortValue(c, l, games = null) {
  let v = c.f(l);
  if (c.type === "made") v = v[0];
  if (v === null || v === undefined) return -Infinity;
  return games && (c.type === "count" || c.type === "made") ? v / games : v;
}


// --- Page joueur --------------------------------------------------------
const CATEGORIES = {
  pass: {
    label: "Passe",
    has: (t) => (t.attempts || 0) > 0,
    cols: [
      ["C/A", (l) => (l.completions == null ? "—" : `${l.completions}/${dash(l.attempts)}`)],
      ["Yds", (l) => num(l.passing_yards)], ["TD", (l) => num(l.passing_tds)],
      ["INT", (l) => num(l.interceptions)], ["Sacks", (l) => num(l.sacks_suffered)],
    ],
  },
  rush: {
    label: "Course",
    has: (t) => (t.carries || 0) > 0,
    cols: [
      ["Courses", (l) => num(l.carries)], ["Yds", (l) => num(l.rushing_yards)],
      ["Moy.", (l) => (l.carries ? num((l.rushing_yards || 0) / l.carries) : "—")], ["TD", (l) => num(l.rushing_tds)],
    ],
  },
  rec: {
    label: "Réception",
    has: (t) => (t.targets || 0) > 0 || (t.receptions || 0) > 0,
    cols: [
      ["Cibles", (l) => num(l.targets)], ["Réc.", (l) => num(l.receptions)],
      ["Yds", (l) => num(l.receiving_yards)], ["TD", (l) => num(l.receiving_tds)],
    ],
  },
  def: {
    label: "Défense",
    has: (t) => (t.tackles || 0) > 0 || (t.sacks || 0) > 0 || (t.def_interceptions || 0) > 0 || (t.passes_defended || 0) > 0,
    cols: [
      ["Plaq.", (l) => num(l.tackles)], ["Sacks", (l) => num(l.sacks)], ["TFL", (l) => num(l.tackles_for_loss)],
      ["QB hits", (l) => num(l.qb_hits)], ["INT", (l) => num(l.def_interceptions)],
      ["PD", (l) => num(l.passes_defended)], ["FF", (l) => num(l.fumbles_forced)],
    ],
  },
};

// Catégories pertinentes selon le poste : un QB qui plaque après une
// interception n'a pas besoin d'une section « Défense », et inversement.
function categoryOrder(position) {
  if (position === "QB") return ["pass", "rush", "rec"];
  if (position === "RB" || position === "FB") return ["rush", "rec", "pass"];
  if (position === "WR" || position === "TE") return ["rec", "rush", "pass"];
  if (!position) return ["pass", "rush", "rec", "def"];
  return ["def"];
}

async function renderPlayer(playerId) {
  setBar({ title: "Joueur", back: { href: "#/rankings", label: "Joueurs" } });
  loadingLater();
  const seq = state.routeSeq;
  let p;
  try {
    p = await load(`/api/players/${encodeURIComponent(playerId)}`);
  } catch (err) {
    if (seq === state.routeSeq) setMessage(err.status === 404 ? "Joueur introuvable." : `Erreur : ${err.message}`, true);
    return;
  }
  await loadRatings();
  if (seq !== state.routeSeq) return;
  document.title = `${p.name} — NFL Gameday`;
  setBar({ title: p.name, back: { href: "#/rankings", label: "Joueurs" } });
  paint(playerPage(p));
}

// Blocs de stats d'un joueur : les stats clés de son poste (QB, offensif,
// défensif), ou toutes ses catégories pour les autres postes. Le tableau
// match par match garde alors les deux principales.
function playerBlocks(p) {
  const kind = statKind(p.position);
  if (kind) {
    const blocks = STAT_GROUPS[kind].map((g) => ({
      label: g.label,
      cols: g.cols.map((c) => ({ k: c.k, title: c.title, text: (l) => statText(c, l) })),
    }));
    return { totals: blocks, log: blocks };
  }
  const blocks = categoryOrder(p.position).filter((c) => CATEGORIES[c].has(p.totals)).map((c) => ({
    label: CATEGORIES[c].label,
    cols: CATEGORIES[c].cols.map(([k, text]) => ({ k, title: k, text })),
  }));
  return { totals: blocks, log: blocks.slice(0, 2) };
}

function playerPage(p) {
  const { totals, log } = playerBlocks(p);
  const multi = log.length > 1;
  const start = (bi, i) => (bi > 0 && i === 0 ? ' class="is-start"' : "");
  const teams = p.teams.map((t) => `<a href="${rosterHref(t)}" title="Effectif de ${esc(teamName(t))}">${teamBadge(t, { size: 22, lazy: false })}</a>`).join("");
  const rows = p.games.map((g) => {
    const label = { V: "Victoire", D: "Défaite", N: "Match nul" }[g.result] || "";
    const href = `#/game/${esc(g.game_id)}`;
    return `
      <tr data-href="${href}">
        <th scope="row"><a class="gl-game" href="${href}"><span class="gl-week">${esc(g.week_label.replace("Week ", "S"))}</span><span class="gl-ha" title="${g.home ? "À domicile" : "À l'extérieur"}">${g.home ? "vs" : "@"}</span>${teamBadge(g.opponent, { size: 20 })}</a></th>
        <td class="gl-res is-${g.result || "none"}"${label ? ` title="${label}"` : ""}>${g.result ? `<b>${g.result}</b> ${dash(g.team_score)}-${dash(g.opponent_score)}` : "—"}</td>
        ${log.flatMap((b, bi) => b.cols.map((c, i) => `<td${start(bi, i)}>${c.text(g.line)}</td>`)).join("")}
      </tr>`;
  }).join("");
  return `
    <header class="player-head has-card">
      ${futCard({ ...p, team: p.teams[p.teams.length - 1] }, { rating: rating(p), position: p.slot || p.position })}
      <div>
        <h1 class="page-title player-name">${esc(p.name)}</h1>
        <p class="player-meta">${p.position ? `<span>${esc(p.slot || p.position)}</span>` : ""}${teams}<span>${p.games_played} match${p.games_played > 1 ? "s" : ""}</span></p>
      </div>
    </header>
    <section>
      <h2 class="group-label">Saison ${state.meta.season}</h2>
      ${totals.length ? `<div class="group totals">${totals.map((b) => `
        <div class="totals-block">
          ${totals.length > 1 ? `<h3>${esc(b.label)}</h3>` : ""}
          ${statCells(b.cols.map((c) => [`<span title="${esc(c.title)}">${c.k === "Yds" ? "Yards" : esc(c.k)}</span>`, c.text(p.totals)]))}
        </div>`).join("")}</div>` : `<p class="group group-empty">Aucune stat enregistrée.</p>`}
    </section>
    <section>
      <h2 class="group-label">Match par match</h2>
      <div class="group table-scroll">
        <table class="data game-log">
          <thead>
            ${multi ? `<tr class="grp-row"><th></th><th></th>${log.map((b, bi) => `<th scope="colgroup" colspan="${b.cols.length}"${start(bi, 0)}>${esc(b.label)}</th>`).join("")}</tr>` : ""}
            <tr><th scope="col">Match</th><th scope="col">Résultat</th>${log.flatMap((b, bi) => b.cols.map((c, i) => `<th scope="col" title="${esc(c.title)}"${start(bi, i)}>${esc(c.k)}</th>`)).join("")}</tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </section>`;
}

// --- Classements par poste (app/data/rankings.py) -------------------------
const RK_TITLES = {
  QB: "Quarterbacks", RB: "Running backs", WR: "Wide receivers", TE: "Tight ends",
  EDGE: "Edge rushers", DT: "Defensive tackles", LB: "Linebackers", CB: "Cornerbacks",
  S: "Safeties", K: "Kickers",
};
// mode : "avg" (moyenne par match, critère du classement) ou "total".
// metric : valeur de la vue simple ("score" ou "g.i"). table : vue détaillée.
// sort : colonne triée de la vue détaillée ("rank", "name", "team", "games",
// "score" ou "g.i").
state.rk = { data: null, stamp: null, mode: "avg", metric: "score", table: false, sort: { key: "rank", desc: false } };

async function loadRankings() {
  if (state.rk.data && state.rk.stamp === metaStamp()) return state.rk.data;
  const d = await load("/api/rankings");
  state.rk.data = d;
  state.rk.stamp = metaStamp();
  return d;
}

const rkScore = (r) => (state.rk.mode === "avg" ? r.score_avg : r.score_total);

// Un pourcentage de passes n'est comparable qu'avec assez de passes : au moins
// 10 tentées par match, sinon le joueur passe en fin de liste.
const MIN_ATTEMPTS = 10;

// Les meilleurs joueurs du poste (state.rk.data.top) pour la valeur triée,
// puis l'ordre d'affichage. Tri par nom, équipe ou matchs : les meilleurs au
// score. r.rk : rang au score. Joueurs sous le minimum de matchs à la fin.
function rkRanked(pos, sort) {
  const top = state.rk.data.top;
  const avg = state.rk.mode === "avg";
  const other = (r) => (avg ? r.score_total : r.score_avg);
  const byScore = [...pos.rows].sort((a, b) => (b.eligible - a.eligible) || rkScore(b) - rkScore(a)
    || other(b) - other(a) || a.name.localeCompare(b.name, "fr"));
  byScore.forEach((r, i) => { r.rk = i + 1; });
  const { key, desc } = sort;
  if (key === "rank" || key === "score") {
    const rows = byScore.slice(0, top);
    return desc === (key === "rank") ? rows.reverse().sort((a, b) => b.eligible - a.eligible) : rows;
  }
  if (["name", "team", "games"].includes(key)) {
    const cmp = (a, b) => (key === "games" ? a.games - b.games : a[key].localeCompare(b[key], "fr"));
    return byScore.slice(0, top).sort((a, b) => (b.eligible - a.eligible) || (desc ? -cmp(a, b) : cmp(a, b)) || a.rk - b.rk);
  }
  const [gi, i] = key.split(".").map(Number);
  const c = STAT_GROUPS[pos.score][gi].cols[i];
  const ok = (r) => r.eligible && (c.type !== "pct" || (r.totals.attempts || 0) >= MIN_ATTEMPTS * r.games);
  const val = (r) => statSortValue(c, r.totals, avg ? r.games : null);
  const rows = byScore.sort((a, b) => (ok(b) - ok(a)) || val(b) - val(a) || a.rk - b.rk).slice(0, top);
  return desc ? rows : rows.sort((a, b) => (ok(b) - ok(a)) || val(a) - val(b) || a.rk - b.rk);
}

// Stats du poste, dans l'ordre des colonnes. Clé "g.i" : bloc, colonne.
function rkStats(pos) {
  return STAT_GROUPS[pos.score].flatMap((g, gi) => g.cols.map((c, i) => ({
    key: `${gi}.${i}`, c, title: c.title, start: gi > 0 && i === 0,
  })));
}
const RK_BY_SCORE = { key: "rank", desc: false };
const rkMetric = (pos) => rkStats(pos).find((s) => s.key === state.rk.metric) || { key: "score", title: "Score" };
const rkValue = (m, r) => (m.c ? statText(m.c, r.totals, state.rk.mode === "avg" ? r.games : null) : nfAvg.format(rkScore(r)));
// Titre court d'une stat : il tient sur une ligne à 360 px.
const rkTitle = (m) => m.title.replace(/ \(.*\)| réussis? ?\/ tentés| réussi$/, "").replace("Pourcentage de passes", "Passes").replace("long field goal", "long FG");
const rkHref = (r) => `#/player/${encodeURIComponent(r.player_id)}`;

// Couronne du premier, en or (couleur dans styles.css).
const CROWN = `<svg class="crown" viewBox="0 0 32 24" aria-hidden="true" focusable="false"><path d="M5.600 18.500 3.200 7.600a.9.9 0 0 1 1.400-.9l6 4.300 4.600-7.700a.95.95 0 0 1 1.600 0l4.600 7.700 6-4.300a.9.9 0 0 1 1.400.9l-2.400 10.900z"/><rect x="5.600" y="20" width="20.800" height="2.600" rx="1.300"/></svg>`;

// Vue simple : podium, puis une ligne par joueur, avec une seule valeur.
// Le rang est celui de la valeur affichée.
function rkSimple(pos) {
  const m = rkMetric(pos);
  const rows = rkRanked(pos, m.c ? { key: m.key, desc: true } : RK_BY_SCORE);
  const top = rows.slice(0, 3).every((r) => r.eligible) && rows.length > 3 ? rows.slice(0, 3) : [];
  return `
    ${top.length ? `<ol class="podium">${top.map((r, i) => `
      <li class="p${i + 1}"><a href="${rkHref(r)}">
        <span class="pod-rank">${i ? `${i + 1}e` : `${CROWN}<span class="visually-hidden">1er</span>`}</span>
        ${futCard(r, { rating: rating(r), position: pos.key })}
        <span class="pod-value">${rkValue(m, r)}</span>
      </a></li>`).join("")}</ol>` : ""}
    <ol class="group rk-list" start="${top.length + 1}">${rows.slice(top.length).map((r, i) => `
      <li class="pl${r.eligible ? "" : " is-low"}">
        <span class="rk-n">${top.length + i + 1}</span>
        ${headshot(r)}
        <div class="pl-main">
          <p class="pl-name"><a class="player-link" href="${rkHref(r)}">${esc(r.name)}</a></p>
          <p class="pl-meta">${teamBadge(r.team, { size: 18 })}${r.eligible ? "" : `<span>${r.games} match${r.games > 1 ? "s" : ""}</span>`}</p>
        </div>
        <b class="rk-value">${rkValue(m, r)}</b>
      </li>`).join("")}</ol>`;
}

function rkTable(pos) {
  const rows = rkRanked(pos, state.rk.sort);
  const { key, desc } = state.rk.sort;
  const avg = state.rk.mode === "avg";
  const groups = STAT_GROUPS[pos.score], stats = rkStats(pos);
  const start = (s) => (s.start ? "is-start" : "");
  const th = (k, label, title, cls = "") => {
    const aria = key === k ? ` aria-sort="${desc ? "descending" : "ascending"}"` : "";
    return `<th scope="col"${cls ? ` class="${cls}"` : ""}${aria}><button type="button" class="rk-sort" data-sort="${k}" title="${esc(title)}">${label}</button></th>`;
  };
  return `
    <div class="group table-scroll">
      <table class="data rankings">
        <thead>
          ${groups.length > 1 ? `<tr class="grp-row"><th class="rk-rank"></th><th></th><th colspan="2"></th>${groups.map((g, gi) => `<th scope="colgroup" colspan="${g.cols.length}"${gi ? ' class="is-start"' : ""}>${esc(g.label)}</th>`).join("")}<th></th></tr>` : ""}
          <tr>
            ${th("rank", "#", "Rang au score", "rk-rank")}
            ${th("name", "Joueur", "Nom", "rk-who")}
            ${th("team", "Équipe", "Équipe", "is-left")}
            ${th("games", "Matchs", "Matchs joués")}
            ${stats.map((s) => th(s.key, esc(s.c.k), s.title, start(s))).join("")}
            ${th("score", "Score", avg ? "Score moyen par match" : "Score total de la saison")}
          </tr>
        </thead>
        <tbody>${rows.map((r) => `
          <tr data-href="${rkHref(r)}"${r.eligible ? "" : ` class="is-low" title="Moins de ${state.rk.data.min_games} matchs joués"`}>
            <td class="rk-rank">${r.rk}</td>
            <th scope="row" class="rk-who"><span class="t-player">${headshot(r)}<a href="${rkHref(r)}">${esc(r.name)}</a></span></th>
            <td class="is-left">${teamBadge(r.team, { size: 22 })}</td>
            <td>${r.games}</td>
            ${stats.map((s) => `<td${s.start ? ' class="is-start"' : ""}>${rkValue(s, r)}</td>`).join("")}
            <td class="is-strong">${rkValue({}, r)}</td>
          </tr>`).join("")}</tbody>
      </table>
    </div>`;
}

function rkBody(pos) {
  if (!pos.rows.length) return `<p class="group group-empty">Aucun joueur.</p>`;
  const { table, mode } = state.rk, m = rkMetric(pos);
  // Un pourcentage ou un plus long field goal ne dépend pas du mode.
  const scope = !table && ["max", "pct"].includes(m.c?.type) ? "Sur la saison" : mode === "avg" ? "Moyenne par match" : "Total de la saison";
  return `
    <div class="rk-head">
      <button type="button" class="rk-metric" data-metric aria-haspopup="dialog">
        <span class="rk-metric-t">${table ? "Toutes les stats" : esc(rkTitle(m))}${CHEVRON.down}</span>
        <span class="rk-metric-s">${scope}</span>
      </button>
      <button type="button" class="text-btn" data-table>${table ? "Vue simple" : "Détails"}</button>
    </div>
    ${table ? rkTable(pos) : rkSimple(pos)}
    <p class="note">Équipe actuelle de chaque joueur. Les stats couvrent toute la saison, y compris avec une autre équipe.${state.rk.data.min_games > 1 ? ` Sous ${state.rk.data.min_games} matchs joués, un joueur est grisé ou absent. Ce minimum monte au fil de la saison.` : ""}${rkMetric(pos).c?.type === "pct" ? ` Pourcentage classé à partir de ${MIN_ATTEMPTS} passes tentées par match.` : ""}</p>`;
}

const rkStrip = (data, current) => `
  <nav class="strip rk-strip" aria-label="Poste">
    ${data.positions.map((p) => `<a class="pill" href="#/rankings/${esc(p.key)}" title="${esc(RK_TITLES[p.key] || p.key)}"${p.key === current ? ' aria-current="page"' : ""}>${esc(p.key)}</a>`).join("")}
  </nav>`;

// Le poste choisi reste visible dans la bande.
function centerPill(strip, smooth) {
  const a = strip?.querySelector("[aria-current]");
  if (!a) return;
  strip.scrollTo({ left: a.offsetLeft - (strip.clientWidth - a.offsetWidth) / 2, behavior: smooth && !anim.reduced() ? "smooth" : "auto" });
}

async function renderRankings(key) {
  setBar({ title: "Joueurs" });
  let shell = view.querySelector(".rk-shell");
  if (shell && shell.dataset.stamp !== metaStamp()) shell = null;
  const body = shell?.querySelector(".rk-body");
  loadingLater(body || view);
  const seq = state.routeSeq;
  let data;
  try {
    [data] = await Promise.all([loadRankings(), loadRatings()]);
  } catch (err) {
    if (seq === state.routeSeq) setMessage(`Impossible de charger les classements : ${err.message}`, true);
    return;
  }
  if (seq !== state.routeSeq) return;
  const pos = data.positions.find((p) => p.key === key) || data.positions[0];
  if (!pos) { setMessage("Classements indisponibles.", true); return; }
  if (state.rk.pos !== pos.key) { state.rk.sort = RK_BY_SCORE; state.rk.metric = "score"; }
  state.rk.pos = pos.key;
  document.title = `Classement des joueurs · ${pos.key} — NFL Gameday`;

  if (body) {
    // Changement de poste : titre et sélecteurs restent en place, seule la
    // liste fait le fondu.
    shell.querySelectorAll(".rk-strip a").forEach((a) => {
      if (a.getAttribute("href") === `#/rankings/${pos.key}`) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
    centerPill(shell.querySelector(".rk-strip"), true);
    paint(rkBody(pos), body);
    return;
  }
  paint(`
    <div class="rk-shell" data-stamp="${esc(metaStamp())}">
      ${rkStrip(data, pos.key)}
      <div class="rk-body">${rkBody(pos)}</div>
    </div>`);
  centerPill(view.querySelector(".rk-strip"), false);
}

// Tri et interrupteur : la liste est redessinée sur place, sans animation.
function redrawRankings() {
  const body = view.querySelector(".rk-shell .rk-body");
  const pos = state.rk.data?.positions.find((p) => p.key === state.rk.pos);
  if (!body || !pos) return;
  const scroll = body.querySelector(".table-scroll")?.scrollLeft || 0;
  body.innerHTML = rkBody(pos);
  const ts = body.querySelector(".table-scroll");
  if (ts) ts.scrollLeft = scroll;
}

// Premier choix : croissant pour le rang, le nom et l'équipe, décroissant
// sinon. Le même choix une seconde fois inverse l'ordre.
function setRkSort(k) {
  const cur = state.rk.sort;
  state.rk.sort = cur.key === k ? { key: k, desc: !cur.desc } : { key: k, desc: !["rank", "name", "team"].includes(k) };
  redrawRankings();
}

// Feuille : moyenne ou total, puis la valeur à classer.
function openMetrics() {
  const pos = state.rk.data.positions.find((p) => p.key === state.rk.pos);
  const current = rkMetric(pos).key;
  const s = openSheet(state.rk.table ? "Affichage" : "Classer par", `
    ${segmented([{ key: "avg", html: "Par match" }, { key: "total", html: "Total saison" }], state.rk.mode, "Valeurs affichées")}
    ${state.rk.table ? "" : `<ul class="options">${[{ key: "score", title: "Score" }, ...rkStats(pos)].map((o) => `
      <li><button type="button" class="option" data-key="${o.key}"${o.key === current ? ' aria-current="true"' : ""}>${esc(o.title)}</button></li>`).join("")}</ul>`}`);
  s.body.addEventListener("click", (e) => {
    const seg = e.target.closest("[data-seg]");
    if (seg && pickSegment(seg)) { state.rk.mode = seg.dataset.seg; redrawRankings(); return; }
    const b = e.target.closest("[data-key]");
    if (b) closeSheetThen(() => { state.rk.metric = b.dataset.key; redrawRankings(); });
  });
}

view.addEventListener("click", (e) => {
  if (!e.target.closest(".rk-shell")) return;
  if (e.target.closest("[data-metric]")) { openMetrics(); return; }
  if (e.target.closest("[data-table]")) {
    state.rk.table = !state.rk.table;
    // Le tableau s'ouvre trié sur la valeur que l'on regardait.
    if (state.rk.table) state.rk.sort = state.rk.metric === "score" ? RK_BY_SCORE : { key: state.rk.metric, desc: true };
    redrawRankings();
    anim.enter(view.querySelector(".rk-body"), 0);
    view.querySelector("[data-table]").focus({ preventScroll: true });
    return;
  }
  const sort = e.target.closest(".rk-sort");
  if (sort) {
    setRkSort(sort.dataset.sort);
    view.querySelector(`.rk-sort[data-sort="${sort.dataset.sort}"]`)?.focus({ preventScroll: true });
  }
});

// --- Effectifs (app/data/rosters.py) --------------------------------------
const fmtRosterDate = new Intl.DateTimeFormat("fr-FR", { timeZone: TZ, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const nf2 = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rosterHref = (abbr) => `#/roster/${encodeURIComponent(abbr)}`;

function record(t) {
  if (t.wins === null || t.wins === undefined) return "";
  return `${t.wins}-${t.losses}${t.ties ? `-${t.ties}` : ""}`;
}

function rosterStamp(d) {
  const parts = [];
  if (d.roster_week) parts.push(`Effectif : ${esc(weekLabel(d.roster_week))}`);
  if (d.depth_chart_at) parts.push(`depth chart du ${esc(fmtRosterDate.format(new Date(d.depth_chart_at)))}`);
  return parts.join(" · ");
}

// Âge au jour de la consultation (la date de naissance vient des données).
function age(birth) {
  if (!birth) return null;
  const [y, m, d] = birth.split("-").map(Number);
  const now = new Date();
  let a = now.getFullYear() - y;
  if (now.getMonth() + 1 < m || (now.getMonth() + 1 === m && now.getDate() < d)) a -= 1;
  return a;
}

const height = (p) => (p.height_in ? `${nf2.format(p.height_in * 0.0254)} m` : null);
const weight = (p) => (p.weight_lb ? `${Math.round(p.weight_lb * 0.45359237)} kg` : null);
const usSize = (p) => [p.height_in ? `${Math.floor(p.height_in / 12)}′${p.height_in % 12}″` : "", p.weight_lb ? `${p.weight_lb} lb` : ""].filter(Boolean).join(" · ");
// Draft : année et rang du choix au total (« 2018, 7e choix »).
function draftText(p) {
  if (p.draft_pick === null || p.draft_pick === undefined) return "Non drafté";
  const pick = p.draft_pick === 1 ? "1er" : `${p.draft_pick}e`;
  return `${p.draft_year ? `${p.draft_year}, ` : ""}${pick} choix`;
}

function rosterName(p) {
  const tag = p.status_label ? `<span class="tag">${esc(p.status_label)}</span>` : "";
  return `${playerLink(p)}${p.starter ? `<span class="dot" title="Titulaire au depth chart"></span>` : ""}${tag}`;
}

// Mobile : le nom et le poste, puis l'état civil, puis l'université et la draft.
function rosterItem(p) {
  const a = age(p.birth_date);
  const list = (...x) => x.filter(Boolean).join(" · ");
  const first = list(p.jersey !== null && p.jersey !== undefined ? `N° ${p.jersey}` : null, a !== null ? `${a} ans` : null);
  return `
    <li class="fut-cell">
      ${futCard({ ...p, team: state.rt.team }, { rating: rating(p), href: p.has_page ? rkHref(p) : null })}
      <div class="fut-sub rt-sub">
        ${p.status_label ? `<span class="tag">${esc(p.status_label)}</span>` : ""}
        <span>${first}${p.starter ? `<span class="dot" title="Titulaire au depth chart"></span>` : ""}</span>
        <span>${list(height(p), weight(p))}</span>
        ${p.college ? collegeBadge(p, 18) : ""}
        <span>${draftText(p)}</span>
      </div>
    </li>`;
}

function rosterRow(p) {
  const a = age(p.birth_date), us = usSize(p);
  const title = us ? ` title="${esc(us)}"` : "";
  return `
    <tr${p.has_page ? ` data-href="#/player/${encodeURIComponent(p.player_id)}"` : ""}>
      <th scope="row"><span class="t-player">${headshot(p)}<span>${rosterName(p)}</span></span></th>
      <td>${p.jersey ?? "—"}</td>
      <td>${dash(p.position)}</td>
      <td>${a ?? "—"}</td>
      <td${title}>${height(p) ?? "—"}</td>
      <td${title}>${weight(p) ?? "—"}</td>
      <td class="is-left"${p.colleges.length > 1 ? ` title="${esc(p.colleges.join(", "))}"` : ""}>${p.college ? collegeBadge(p, 22) : "—"}</td>
      <td class="is-left">${draftText(p)}</td>
    </tr>`;
}

function rosterGroup(g) {
  return `
    <section>
      <h2 class="group-label">${esc(g.label)} <span class="count">${g.players.length}</span></h2>
      <ul class="fut-grid only-m">${g.players.map(rosterItem).join("")}</ul>
      <div class="group table-scroll only-d">
        <table class="data roster">
          <colgroup><col><col style="width:64px"><col style="width:76px"><col style="width:64px"><col style="width:88px"><col style="width:88px"><col style="width:220px"><col style="width:172px"></colgroup>
          <thead><tr>
            <th scope="col">Joueur</th><th scope="col" title="Numéro">N°</th><th scope="col">Poste</th><th scope="col">Âge</th>
            <th scope="col">Taille</th><th scope="col">Poids</th><th scope="col" class="is-left">Université</th><th scope="col" class="is-left">Draft</th>
          </tr></thead>
          <tbody>${g.players.map(rosterRow).join("")}</tbody>
        </table>
      </div>
    </section>`;
}

const UNIT_SHORT = { offense: "Attaque", defense: "Défense", special: "Spéciales", out: "Réserve" };

function rosterUnits(d) {
  const units = d.units.map((u, i) => ({ key: u.key, short: UNIT_SHORT[u.key] || (i === 2 ? UNIT_SHORT.special : u.label), groups: u.groups }));
  if (d.out.some((g) => g.players.length)) units.push({ key: "out", short: UNIT_SHORT.out, groups: d.out });
  return units;
}

function rosterBody(d) {
  const units = rosterUnits(d);
  const u = units.find((x) => x.key === state.rtUnit) || units[0];
  if (!u) return `<p class="group group-empty">Effectif indisponible pour le moment.</p>`;
  const starters = u.groups.some((g) => g.players.some((p) => p.starter));
  const legend = starters ? `<p class="legend"><span class="dot" aria-hidden="true"></span>Titulaire au depth chart</p>`
    : u.key === "out" ? `<p class="legend">Blessés et autres réserves, équipe d'entraînement.</p>` : "";
  return `${legend}${u.groups.filter((g) => g.players.length).map(rosterGroup).join("")}`;
}

async function renderRoster(abbr) {
  setBar({ title: "Effectif", back: { href: "#/standings", label: "Équipes" } });
  loadingLater();
  const seq = state.routeSeq;
  let d;
  try {
    d = await load(`/api/rosters/${encodeURIComponent(abbr)}`);
  } catch (err) {
    if (seq === state.routeSeq) setMessage(err.status === 404 ? "Équipe introuvable." : `Erreur : ${err.message}`, true);
    return;
  }
  await loadRatings();
  if (seq !== state.routeSeq) return;
  if (state.rt?.team !== d.team) state.rtUnit = null;
  state.rt = d;
  document.title = `Effectif ${d.name} — NFL Gameday`;
  setBar({ title: teamNick(d.team), back: { href: "#/standings", label: "Équipes" } });
  const units = rosterUnits(d);
  const current = units.some((u) => u.key === state.rtUnit) ? state.rtUnit : units[0]?.key;
  paint(`
    <header class="player-head">
      ${logoPicture(d.team, 84, { lazy: false })}
      <div>
        <h1 class="page-title player-name">${esc(d.name)}</h1>
        <p class="player-meta">${[d.division, record(d)].filter(Boolean).map((x) => `<span>${esc(x)}</span>`).join("")}</p>
      </div>
    </header>
    ${units.length > 1 ? `<div class="rt-switch">${segmented(units.map((u) => ({ key: u.key, html: esc(u.short) })), current, "Unité")}</div>` : ""}
    <div class="rt-body">${rosterBody(d)}</div>
    <p class="note">${rosterStamp(d)}</p>`);
}

view.addEventListener("click", (e) => {
  const b = e.target.closest(".rt-switch [data-seg]");
  if (!b || !pickSegment(b)) return;
  state.rtUnit = b.dataset.seg;
  paint(rosterBody(state.rt), view.querySelector(".rt-body"));
});

// --- Carte joueur « Ultimate Team » ----------------------------------------
// Drapeau américain par défaut, exceptions dans flags.js (FUT_FLAGS).

// Portrait entier (épaules comprises), sans le recadrage visage de headshotUrl().
function futPortraitUrl(url) {
  const m = HEADSHOT_RE.exec(url || "");
  return m ? `${m[1]}/f_auto,q_auto:best,w_800/${m[2]}` : url;
}

// Notes Madden (app/data/madden.json) : { player_id: note }. Un joueur absent
// n'a pas de note, et les pages s'affichent sans si elles ne chargent pas.
state.madden = new Map();
async function loadRatings() {
  try {
    const d = await load("/api/madden");
    state.madden = new Map(Object.entries(d.ratings));
    document.getElementById("ratings").textContent = d.update ? `Notes des cartes : ${d.game}, ${d.update.replace("Week", "semaine").replace("Launch", "sortie du jeu")}. ` : "";
  } catch { /* cartes sans note */ }
}
const rating = (p) => state.madden.get(p.player_id) ?? null;

// Couleur du haut des cartes. Les couleurs officielles se confondent (quatre
// équipes ont le même bleu nuit, Browns et Chiefs tiraient toutes deux vers le
// rouge) : chaque équipe a donc une nuance à elle, tirée de ses couleurs.
const FUT_COLORS = {
  ARI: "#8C1540", ATL: "#720A08", BAL: "#531FAA", BUF: "#0034BF", CAR: "#0067A0", CHI: "#1F2444",
  CIN: "#E87A14", CLE: "#F2581A", DAL: "#62728A", DEN: "#B8480A", DET: "#1C78CC", GB: "#0B3A20",
  HOU: "#17323F", IND: "#234F96", JAX: "#006C76", KC: "#D4061C", LA: "#2C58D6", LAC: "#0AA2DA",
  LV: "#575757", MIA: "#00A89F", MIN: "#7338A6", NE: "#00265D", NO: "#8A7634", NYG: "#1B1F8A",
  NYJ: "#157230", PHI: "#005451", PIT: "#BE9400", SEA: "#4A9A1C", SF: "#A80012", TB: "#C4204F",
  TEN: "#6193CC", WAS: "#4C110C",
};
const futColor = (team) => FUT_COLORS[team?.abbr] || team?.color || "#3a3a3c";

// ``unit`` : carte d'équipe (« Ligne offensive »), avec le logo à la place du
// portrait et le nom de l'unité à la place du drapeau.
function futCard(p, { rating = null, position = p.position, href = null, unit = null } = {}) {
  const t = state.teams.get(p.team);
  const space = p.name.indexOf(" ");
  const last = space < 0 ? p.name : p.name.slice(space + 1);
  const flag = FUT_FLAGS[p.player_id] || "us";
  const tag = href ? "a" : "div";
  return `
    <${tag} class="fut"${href ? ` href="${esc(href)}"` : ' role="img"'} style="--team-card:${esc(futColor(t))};--n:${last.length}" aria-label="${esc([unit || p.name, unit ? null : position, rating, t?.name].filter(Boolean).join(", "))}">
      <div class="fut-in">
        <div class="fut-bg">${unit ? `<img class="fut-crest" src="${esc(t?.logo || "")}" alt="">` : p.headshot_url
          ? `<img class="fut-face" src="${esc(futPortraitUrl(p.headshot_url))}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="headshotFallback(this)">`
          : silhouette("fut-face")}</div>
        <div class="fut-top"><span class="fut-ovr">${rating ?? ""}</span><span class="fut-pos">${esc(position || "")}</span></div>
        <div class="fut-name">${esc(last)}</div>
        <div class="fut-badges">${unit ? `<span class="fut-unit">${esc(unit)}</span>` : `
          <img class="fut-flag" src="flags/${esc(flag)}.svg" alt="">
          ${t?.logo ? `<img class="fut-logo" src="${esc(t.logo)}" alt="">` : ""}`}
        </div>
      </div>
    </${tag}>`;
}

// --- Équipe type (app/data/best.py) ---------------------------------------
state.bestUnit = "offense";
state.bestAt = {}; // carte affichée : { "adresse|unité": rang }
state.bestFlipped = {}; // cartes retournées : { "adresse|unité": Set de rangs }

// Semaine proposée à l'ouverture : la dernière dont tous les matchs sont joués.
function bestDefaultWeek() {
  const weeks = state.meta.weeks.filter((w) => w.finals);
  return (weeks.filter((w) => w.finals === w.games).pop() || weeks.pop())?.week ?? null;
}

const playerCard = (p) => futCard(p, { rating: rating(p), position: p.slot });

// La ligne offensive : une carte d'équipe. Madden ne note pas une ligne : la
// carte n'a pas de note.
const lineCard = (l) => futCard({ name: teamNick(l.team), team: l.team }, {
  position: "OL", unit: "Ligne offensive",
});

const bestStats = (d, unit, p) => (unit === "defense" ? defenseStats(p, d.pressures) : p.slot === "QB" ? qbStats(p) : offenseStats(p));
const lineStats = (l) => statCells([["Yds course", num(l.rushing_yards)], ["Sacks subis", num(l.sacks)], ["QB hits subis", num(l.qb_hits)]]);

// Dos d'une carte : même fond, assombri, avec les stats.
const cardBack = (p, sub, stats) => {
  const t = state.teams.get(p.team);
  return `
    <div class="fut" style="--team-card:${esc(futColor(t))}"><div class="fut-in"><div class="fut-bg card-back">
      <p class="card-back-name">${esc(p.name)}</p>
      <p class="card-back-sub">${t?.logo ? `<img class="fut-logo" src="${esc(t.logo)}" alt="">` : ""}<span>${sub}</span></p>
      ${stats}
    </div></div></div>`;
};

// Slider : défilement natif, une carte à la fois, les voisines dépassent.
// Toucher une carte la retourne : portrait devant, stats au dos.
const bestKey = (unit) => `${currentHash()}|${unit}`;
function bestCards(d, unit) {
  const cards = d[unit].map((p) => [playerCard(p), cardBack(p, `${esc(p.slot)} · score ${num(p.score)}`, bestStats(d, unit, p))]);
  if (unit === "offense" && d.line) cards.push([lineCard(d.line), cardBack({ name: teamNick(d.line.team), team: d.line.team }, `Ligne offensive${d.week ? "" : "<br>moyennes par match"}`, lineStats(d.line))]);
  const flipped = state.bestFlipped[bestKey(unit)];
  return `<div class="cards" data-unit="${unit}">
    <ul class="card-track">${cards.map(([front, back], i) => {
      const on = !!flipped?.has(i);
      return `<li><button type="button" class="card-btn${on ? " is-flipped" : ""}"><span class="card-flip">
        <span class="card-face" aria-hidden="${on}">${front}</span><span class="card-face is-back" aria-hidden="${!on}">${back}</span>
      </span></button></li>`;
    }).join("")}</ul>
    <div class="card-nav">
      <button type="button" class="round-btn" data-card-step="-1" aria-label="Carte précédente">${CHEVRON.left}</button>
      <span class="card-count" aria-live="polite">1 / ${cards.length}</span>
      <button type="button" class="round-btn" data-card-step="1" aria-label="Carte suivante">${CHEVRON.right}</button>
    </div>
  </div>`;
}

const cardKey = (track) => bestKey(track.closest(".cards").dataset.unit);
const cardStep = (track) => (track.children.length > 1 ? track.children[1].offsetLeft - track.children[0].offsetLeft : 1);
const cardAt = (track) => Math.max(0, Math.min(track.children.length - 1, Math.round(track.scrollLeft / cardStep(track))));

function showCard(track, i, smooth = true) {
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  track.scrollTo({ left: i * cardStep(track), behavior: smooth && !calm ? "smooth" : "instant" });
}

function syncCardNav(track) {
  const i = cardAt(track), n = track.children.length, box = track.closest(".cards");
  const text = `${i + 1} / ${n}`, count = box.querySelector(".card-count");
  if (count.textContent !== text) count.textContent = text;
  box.querySelector('[data-card-step="-1"]').disabled = i === 0;
  box.querySelector('[data-card-step="1"]').disabled = i === n - 1;
}

// Retourne la carte touchée ; une voisine vient en même temps au centre.
function tapCard(track, i) {
  const btn = track.children[i].firstElementChild, on = btn.classList.toggle("is-flipped");
  btn.querySelectorAll(".card-face").forEach((f) => f.setAttribute("aria-hidden", String(f.classList.contains("is-back") !== on)));
  const flipped = (state.bestFlipped[cardKey(track)] ??= new Set());
  if (on) flipped.add(i); else flipped.delete(i);
  if (i !== cardAt(track)) showCard(track, i);
}

// Remet chaque slider visible sur la carte quittée (retour depuis une fiche,
// passage Attaque / Défense).
function restoreCards() {
  view.querySelectorAll(".card-track").forEach((track) => {
    if (!track.offsetParent) return;
    showCard(track, state.bestAt[cardKey(track)] || 0, false);
    syncCardNav(track);
  });
}

view.addEventListener("scroll", (e) => {
  const track = e.target;
  if (!track.classList?.contains("card-track") || !track.offsetParent) return;
  state.bestAt[cardKey(track)] = cardAt(track);
  syncCardNav(track);
}, { capture: true, passive: true });

function bestUnits(d) {
  return [["offense", "Attaque"], ["defense", "Défense"]].map(([unit, label]) => `
    <section class="best-unit" data-unit="${unit}">
      <h2 class="section-h">${label}</h2>
      ${bestCards(d, unit)}
    </section>`).join("");
}

async function renderBest(arg) {
  const season = arg === "season";
  const week = season ? null : /^\d+$/.test(arg || "") ? Number(arg) : bestDefaultWeek();
  if (week) state.bestWeek = week;
  const info = week ? weekInfo(week) : null;
  document.title = "Équipe type — NFL Gameday";
  setBar({ title: "Équipe type" });
  const shell = (sub, body) => paint(`
    <div class="best-switch">${segmented([{ key: "week", html: "Semaine" }, { key: "season", html: "Saison" }], season ? "season" : "week", "Période")}</div>
    <div class="best-head">
      ${season
        ? `<div class="rk-metric"><span class="rk-metric-t">Saison ${state.meta.season}</span><span class="rk-metric-s">${sub}</span></div>`
        : `<button type="button" class="rk-metric" data-best-weeks aria-haspopup="dialog"><span class="rk-metric-t">${week ? esc(weekLabel(week)) : "Semaine"}${CHEVRON.down}</span><span class="rk-metric-s">${sub}</span></button>`}
    </div>
    ${body}`);
  const played = info ? (info.finals === info.games ? `${info.games} matchs joués` : `${info.finals} match${info.finals > 1 ? "s" : ""} joué${info.finals > 1 ? "s" : ""} sur ${info.games}`) : "";
  if (!season && !info?.finals) {
    shell(info ? "À venir" : "", `<p class="state-msg">L'équipe type apparaîtra après les premiers matchs${info ? " de la semaine" : ""}.</p>`);
    return;
  }
  loadingLater(view);
  const seq = state.routeSeq;
  let d;
  try {
    [d] = await Promise.all([load(`/api/best/${season ? "season" : week}`), loadRatings()]);
  } catch (err) {
    if (seq === state.routeSeq) shell(played, `<p class="state-msg is-error">Impossible de charger l'équipe type : ${esc(err.message)}</p>`);
    return;
  }
  if (seq !== state.routeSeq) return;
  if (!d.defense.length) {
    shell(played, `<p class="state-msg">Stats en attente de publication.</p>`);
    return;
  }
  shell(season ? `Moyenne par match${d.min_games > 1 ? `, ${d.min_games} matchs joués au minimum` : ""}` : played, `
    <div class="best" data-show-unit="${state.bestUnit}">
      <div class="best-side">${segmented([{ key: "offense", html: "Attaque" }, { key: "defense", html: "Défense" }], state.bestUnit, "Unité")}</div>
      <div class="best-units">${bestUnits(d)}</div>
    </div>
    <p class="note">Les meilleurs de chaque poste, avec le même score que la page Joueurs. La ligne offensive est notée en bloc : yards à la course, moins les sacks et les QB hits concédés.${season ? " Les stats affichées sont les totaux de la saison." : ""}${d.pressures ? "" : " Les pressions ne sont pas encore publiées pour tous les matchs : elles ne comptent pas."}</p>`);
  restoreCards();
}

view.addEventListener("click", (e) => {
  const step = e.target.closest("[data-card-step]");
  if (step) {
    const track = step.closest(".cards").querySelector(".card-track");
    showCard(track, cardAt(track) + Number(step.dataset.cardStep));
    return;
  }
  const li = e.target.closest(".card-track > li");
  if (li) {
    tapCard(li.parentElement, [...li.parentElement.children].indexOf(li));
    return;
  }
  if (e.target.closest("[data-best-weeks]")) {
    openWeeks(state.bestWeek, (w) => go(`#/best/${w}`, { replace: true }), true);
    return;
  }
  const b = e.target.closest(".best-switch [data-seg], .best-side [data-seg]");
  if (!b || !pickSegment(b)) return;
  if (b.closest(".best-switch")) {
    go(`#/best/${b.dataset.seg === "season" ? "season" : state.bestWeek ?? ""}`, { replace: true });
    return;
  }
  const best = b.closest(".best");
  best.dataset.showUnit = state.bestUnit = b.dataset.seg;
  restoreCards();
  anim.enter(best.querySelector(".best-units"), 0);
});

// --- Routage ----------------------------------------------------------
async function route(quiet = false) {
  state.routeSeq += 1;
  nav.busy = true;
  setNav();
  if (!quiet) pager = null;
  const [page, arg] = currentHash().replace(/^#\/?/, "").split("/").filter(Boolean);
  if (page === "week" && /^\d+$/.test(arg || "")) return renderWeek(Number(arg), quiet);
  if (page === "game" && arg) return renderGame(decodeURIComponent(arg));
  if (page === "standings" || page === "rosters") return renderStandings(arg);
  if (page === "rankings") return renderRankings(arg ? decodeURIComponent(arg).toUpperCase() : null);
  if (page === "best") return renderBest(arg);
  if (page === "player" && arg) return renderPlayer(decodeURIComponent(arg));
  if (page === "roster" && arg) return renderRoster(decodeURIComponent(arg).toUpperCase());
  return renderWeek(state.meta.current_week ?? 1, quiet);
}

// Flèches gauche/droite : semaine précédente/suivante (page semaine uniquement).
document.addEventListener("keydown", (e) => {
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || nav.sheet) return;
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  if (e.target.closest("input, textarea, select, [contenteditable]") || !isWeekHash(currentHash())) return;
  pager?.finish();
  const w = weekNeighbor(shownWeek(), e.key === "ArrowLeft" ? -1 : 1);
  if (w !== null) goWeek(w);
});

(async function init() {
  // Rechargement : on retrouve l'historique de la session et sa position.
  const s = history.state;
  let restore = 0;
  if (typeof s?.idx === "number") {
    try { nav.stack = JSON.parse(sessionStorage.getItem(NAV_KEY)) || []; } catch { /* absent ou illisible */ }
    nav.idx = s.idx;
    if (nav.stack[nav.idx]?.hash === currentHash()) restore = nav.stack[nav.idx].y || 0;
    if (s.sheet) history.back(); // la feuille n'est plus là : son étape non plus
  } else {
    history.replaceState({ idx: 0 }, "");
  }
  nav.stack[nav.idx] ??= { hash: currentHash(), y: 0 };
  setNav();
  setMessage("Chargement des données…");
  try {
    await loadMeta();
  } catch (err) {
    setMessage(`Impossible de charger les données : ${err.message}`, true);
    return;
  }
  nav.restore = restore;
  route();
  setInterval(renderDataInfo, 60000);
})();
