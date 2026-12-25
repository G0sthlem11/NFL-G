// NFL Gameday — mouvements et gestes (Motion, https://motion.dev, vendor/motion.js).
//
// Principes : tout part de la position affichée, garde la vitesse du doigt et
// peut être interrompu. Ressorts sans rebond ; léger rebond seulement après un
// geste lancé. Avec prefers-reduced-motion (ou sans Motion), plus aucun
// déplacement : un fondu court, ou rien.
//
// API exposée à app.js (window.GamedayAnim) :
//   enter(el, dir)    entrée d'une page (1 : détail, -1 : retour, 0 : fondu)
//   detach(el)        retour : l'ancienne page repart vers la droite
//   pager(el, opts)   glissement horizontal entre deux semaines
//   sheet(opts)       feuille qui monte du bas (panneau centré sur bureau)
"use strict";

(function () {
  const M = window.Motion;
  const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
  const wide = window.matchMedia("(min-width: 800px)");
  const reduced = () => !M || mq.matches;

  const EDGE = 24;   // bords laissés au geste retour d'Android
  const SLOP = 10;   // déplacement avant de choisir une direction

  // --- Outils -----------------------------------------------------------
  // Ressort sur un nombre. velocity : px/s, repris du geste.
  function spring(from, to, { velocity = 0, bounce = 0, duration = 0.35, onUpdate, onComplete }) {
    if (reduced() || Math.abs(from - to) < 0.5) {
      onUpdate(to);
      onComplete?.();
      return null; // déjà arrivé : rien à interrompre
    }
    return M.animate(from, to, { type: "spring", bounce, duration, velocity, onUpdate, onComplete });
  }

  const fadeIn = (el, ms = 180) => el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms, easing: "ease-out" });

  // Point d'arrivée d'un geste lancé (décélération du défilement).
  const project = (v, d = 0.998) => (v / 1000) * d / (1 - d);
  // Résistance progressive au-delà d'une limite.
  const rubber = (over, size, c = 0.55) => (over * size * c) / (size + c * Math.abs(over));

  // Vitesse sur les 100 dernières millisecondes.
  function tracker() {
    let pts = [];
    return {
      add(p) {
        const t = performance.now();
        pts.push({ p, t });
        pts = pts.filter((q) => t - q.t < 100);
      },
      velocity() {
        const now = performance.now();
        const live = pts.filter((q) => now - q.t < 100);
        if (live.length < 2) return 0;
        const a = live[0], b = live[live.length - 1];
        return b.t > a.t ? ((b.p - a.p) / (b.t - a.t)) * 1000 : 0;
      },
    };
  }

  // Après un geste, le clic émis par le navigateur ne doit pas ouvrir la ligne.
  function swallowClick() {
    const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
    window.addEventListener("click", stop, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", stop, { capture: true }), 60);
  }

  // --- Pages --------------------------------------------------------------
  function enter(el, dir = 0) {
    if (reduced() || !dir) { fadeIn(el); return; }
    el.animate(
      [{ opacity: 0, transform: `translateX(${dir > 0 ? 40 : -16}px)` }, { opacity: 1, transform: "none" }],
      { duration: 320, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
    );
  }

  // Sort le contenu actuel de el dans un calque fixe ; la fonction renvoyée le
  // fait glisser vers la droite, d'où il était arrivé.
  function detach(el) {
    if (reduced() || !el.childElementCount) return null;
    const r = el.getBoundingClientRect();
    const layer = document.createElement("div");
    layer.className = "page-exit";
    layer.inert = true;
    layer.setAttribute("aria-hidden", "true");
    Object.assign(layer.style, { top: `${r.top}px`, left: `${r.left}px`, width: `${r.width}px` });
    layer.append(...el.childNodes);
    document.body.append(layer);
    return () => {
      layer.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateX(35%)" }],
        { duration: 260, easing: "cubic-bezier(0.3, 0, 0.6, 1)", fill: "forwards" })
        .finished.then(() => layer.remove(), () => layer.remove());
    };
  }

  // --- Semaines : glissement --------------------------------------------
  // root contient la page courante (.week-body). Pendant le geste, la semaine
  // voisine est posée à côté (ghost) et suit le doigt avec elle.
  //   neighbor(dir)  HTML de la voisine (dir 1 : suivante), ou null au bout
  //   onIntent(dir)  destination choisie (0 : on revient), avant l'arrivée
  //   onCommit(dir)  arrivée : la voisine est devenue la page courante
  //   top()          haut de page visible, pour aligner la voisine
  function pager(root, { neighbor, onIntent, onCommit, top }) {
    const page = root.querySelector(".week-body");
    let x = 0, ghost = null, run = null, target = 0, drag = null;
    const width = () => root.clientWidth;

    function drop() { ghost?.el.remove(); ghost = null; }

    function setGhost(dir) {
      if (ghost?.dir === dir) return;
      drop();
      const html = neighbor(dir);
      if (html === null) return;
      const el = document.createElement("div");
      el.className = "week-body is-ghost";
      el.inert = true;
      el.setAttribute("aria-hidden", "true");
      el.style.top = `${top()}px`;
      el.innerHTML = html;
      root.append(el);
      ghost = { dir, el };
    }

    function setX(v) {
      x = v;
      if (v) setGhost(v < 0 ? 1 : -1);
      page.style.transform = v ? `translateX(${v}px)` : "";
      if (ghost) ghost.el.style.transform = `translateX(${v + ghost.dir * width()}px)`;
    }

    function rest() { setX(0); drop(); run = null; target = 0; }

    function commit() {
      const dir = target;
      const html = ghost?.el.innerHTML;
      if (html !== undefined) page.innerHTML = html;
      rest();
      onCommit(dir);
      if (reduced()) fadeIn(page);
    }

    function settle(dir, velocity = 0) {
      target = dir;
      onIntent(dir);
      run = spring(x, -dir * width(), {
        velocity, onUpdate: setX, onComplete: () => (dir ? commit() : rest()),
      });
    }

    // Une arrivée en cours est terminée tout de suite avant la suivante.
    function finish() {
      if (!run) return;
      run.stop();
      if (target) commit(); else rest();
    }

    root.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "mouse" || !e.isPrimary) return;
      if (e.clientX < EDGE || e.clientX > window.innerWidth - EDGE) return;
      drag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, base: x, track: tracker(), locked: false };
      if (run) { // page attrapée en plein mouvement : elle s'arrête sous le doigt
        run.stop();
        run = null;
        drag.locked = true;
        root.setPointerCapture(e.pointerId);
      }
      drag.track.add(e.clientX);
    });

    root.addEventListener("pointermove", (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      drag.track.add(e.clientX);
      if (!drag.locked) {
        const dx = Math.abs(e.clientX - drag.x0), dy = Math.abs(e.clientY - drag.y0);
        if (dy > SLOP && dy >= dx) { drag = null; return; }
        if (dx < SLOP) return;
        drag.locked = true;
        drag.x0 = e.clientX; // le mouvement commence ici, sans saut
        root.setPointerCapture(e.pointerId);
      }
      const v = drag.base + e.clientX - drag.x0;
      const end = v && neighbor(v < 0 ? 1 : -1) === null;
      setX(end ? rubber(v, width()) : v);
    });

    const release = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const { locked, track } = drag;
      drag = null;
      if (!locked) return;
      if (e.type === "pointerup") swallowClick();
      const v = e.type === "pointerup" ? track.velocity() : 0;
      const land = x + project(v);
      let dir = 0;
      if (Math.sign(land) === Math.sign(x) && Math.abs(land) > width() * 0.4) dir = x < 0 ? 1 : -1;
      if (dir && neighbor(dir) === null) dir = 0;
      settle(dir, v);
    };
    root.addEventListener("pointerup", release);
    root.addEventListener("pointercancel", release);

    return {
      go(dir) {
        finish();
        if (neighbor(dir) !== null) settle(dir);
      },
      finish,
      // Données de la voisine arrivées pendant le geste.
      refresh() { if (ghost) { const h = neighbor(ghost.dir); if (h !== null) ghost.el.innerHTML = h; } },
    };
  }

  // --- Feuille ------------------------------------------------------------
  // onClosed : appelé quand elle s'est refermée d'elle-même (geste, voile,
  // bouton, Échap), pour que app.js remette l'historique en phase.
  function sheet({ title, html, onClosed }) {
    const opener = document.activeElement;
    const root = document.createElement("div");
    root.className = "sheet-root";
    root.innerHTML = `
      <div class="scrim"></div>
      <section class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title" tabindex="-1">
        <div class="sheet-grab" aria-hidden="true"></div>
        <header class="sheet-head"><h2 id="sheet-title"></h2><button type="button" class="text-btn" data-close>Fermer</button></header>
        <div class="sheet-body">${html}</div>
      </section>`;
    root.querySelector("h2").textContent = title;
    const behind = [...document.body.children].filter((el) => !el.inert && el.tagName !== "SCRIPT");
    behind.forEach((el) => { el.inert = true; });
    document.body.append(root);
    const panel = root.querySelector(".sheet"), scrim = root.querySelector(".scrim"), body = root.querySelector(".sheet-body");
    const centered = wide.matches || reduced();
    const H = panel.offsetHeight;
    let y = H, run = null, gone = false, popped = false, drag = null;

    const setY = (v) => {
      y = v;
      panel.style.transform = centered ? "" : `translateY(${v}px)`;
      scrim.style.opacity = String(Math.max(0, Math.min(1, 1 - v / H)));
    };

    function remove() {
      if (gone) return;
      gone = true;
      root.remove();
      release();
      if (!popped) { popped = true; onClosed(); }
    }
    let released = false;
    function release() { // la page derrière redevient utilisable
      if (released) return;
      released = true;
      behind.forEach((el) => { el.inert = false; });
      document.removeEventListener("keydown", onKey);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    }

    function open(velocity = 0, bounce = 0) {
      run?.stop();
      if (centered) {
        setY(0);
        fadeIn(scrim);
        if (reduced()) fadeIn(panel);
        else panel.animate([{ opacity: 0, transform: "scale(0.96)" }, { opacity: 1, transform: "none" }], { duration: 260, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
        return;
      }
      run = spring(y, 0, { velocity, bounce, onUpdate: setY, onComplete: () => { run = null; } });
    }

    function close(velocity = 0) {
      run?.stop();
      if (centered) {
        const o = { duration: 160, easing: "ease-in", fill: "forwards" };
        scrim.animate([{ opacity: 1 }, { opacity: 0 }], o);
        panel.animate([{ opacity: 1 }, { opacity: 0 }], o).finished.then(remove, remove);
        return;
      }
      run = spring(y, H, { velocity, duration: 0.3, onUpdate: setY, onComplete: remove });
    }

    const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); close(); } };
    document.addEventListener("keydown", onKey);
    scrim.addEventListener("click", () => close());
    root.querySelector("[data-close]").addEventListener("click", () => close());

    // Tirer vers le bas : toute la feuille si son contenu tient, sinon l'en-tête.
    const fits = body.scrollHeight <= body.clientHeight + 1;
    panel.classList.toggle("is-fixed", fits);
    panel.addEventListener("pointerdown", (e) => {
      if (centered || e.pointerType === "mouse" && e.button !== 0) return;
      if (!fits && body.contains(e.target)) return;
      drag = { id: e.pointerId, y0: e.clientY, base: y, track: tracker(), locked: false };
      if (run) { run.stop(); run = null; drag.locked = true; panel.setPointerCapture(e.pointerId); }
      drag.track.add(e.clientY);
    });
    panel.addEventListener("pointermove", (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      drag.track.add(e.clientY);
      if (!drag.locked) {
        if (Math.abs(e.clientY - drag.y0) < SLOP) return;
        drag.locked = true;
        drag.y0 = e.clientY;
        panel.setPointerCapture(e.pointerId);
      }
      const v = drag.base + e.clientY - drag.y0;
      setY(v < 0 ? rubber(v, H) : v);
    });
    const up = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const { locked, track } = drag;
      drag = null;
      if (!locked) return;
      if (e.type === "pointerup") swallowClick();
      const v = e.type === "pointerup" ? track.velocity() : 0;
      if (y + project(v) > H / 2) close(v);
      else open(v, Math.abs(v) > 200 ? 0.2 : 0);
    };
    panel.addEventListener("pointerup", up);
    panel.addEventListener("pointercancel", up);

    setY(H);
    open();
    panel.focus({ preventScroll: true });
    return {
      body,
      // Fermeture demandée par le bouton retour : l'historique est déjà à jour,
      // et la page derrière est utilisable sans attendre la fin du mouvement.
      dismiss() { if (popped) return; popped = true; release(); root.classList.add("is-leaving"); close(); },
    };
  }

  window.GamedayAnim = { enter, detach, pager, sheet, reduced };
})();
