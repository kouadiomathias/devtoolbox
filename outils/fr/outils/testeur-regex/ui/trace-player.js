/**
 * ui/trace-player.js
 * Rejoue pas à pas une trace produite par traceMatch() et allume le nœud actif
 * dans l'arbre (ui/tree-renderer.js).
 *
 * Choix validés :
 *  1. Les captures viennent du tracer : chaque étape porte `captures`, et une
 *     étape `group-capture` marque la fermeture d'un groupe capturant.
 *  2. Les lookarounds sont repliés par défaut dans la timeline ; si l'étape
 *     active est dedans, la ligne résumé s'allume en pointillés (◉).
 *  3. En fin de lecture, « play » s'arrête ; relancer depuis la dernière
 *     étape recommence au début. 2 étapes/s à 1×, donc 20/s à 10×.
 *  4. Boutons ↩◀ ↩▶ : saut au retour en arrière précédent / suivant.
 *  5. Raccourcis clavier actifs seulement quand le lecteur a le focus.
 *  6. createTracePlayer({ result, input, pattern, tree, container, onStep }).
 *  7. Bande de position : fenêtre de ±60 caractères autour de la position.
 *
 * Timeline virtualisée : lignes de hauteur fixe, seules celles visibles
 * (+ marge) existent dans le DOM, même pour une trace de 100 000 étapes.
 * Sans dépendance. Styles : ui/tracer-styles.css (partie « tp- »).
 */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory();
  } else {
    root.RegexTracePlayer = factory();
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  const ROW_H = 28, BUFFER = 12, STRIP_HALF = 60, BASE_STEPS_PER_SEC = 2;
  const SPEEDS = [0.5, 1, 2, 5, 10];
  const BACKTRACK_ACTIONS = new Set(["backtrack-branch", "quantifier-give-back", "quantifier-expand"]);
  const KIND_LABELS = {
    "lookahead-positive": "lookahead +", "lookahead-negative": "lookahead −",
    "lookbehind-positive": "lookbehind +", "lookbehind-negative": "lookbehind −",
  };

  // ---------------------------------------------------------------------------
  // Fonctions pures : texte, classes, blocs de lookaround
  // ---------------------------------------------------------------------------

  function vis(s) { return String(s).replace(/ /g, "␣").replace(/\n/g, "↵").replace(/\t/g, "⇥").replace(/\r/g, "␍"); }
  function q(c) { return c === undefined ? "la fin du texte" : "« " + vis(c) + " »"; }
  function plural(n, one, many) { return n + " " + (n > 1 ? many : one); }

  function actionClass(e) {
    switch (e.action) {
      case "match": return "tp-a-match";
      case "fail": return "tp-a-fail";
      case "backtrack-branch": case "quantifier-give-back": case "quantifier-expand": return "tp-a-back";
      case "quantifier-attempt": return "tp-a-attempt";
      case "try-branch": return "tp-a-branch";
      case "lookaround-check": return "tp-a-look";
      case "group-capture": return "tp-a-capture";
      default: return "tp-a-other";
    }
  }

  function badgeText(e) {
    switch (e.action) {
      case "match": return "MATCH";
      case "fail": return "ÉCHEC";
      case "backtrack-branch": case "quantifier-give-back": case "quantifier-expand": return "RETOUR EN ARRIÈRE";
      case "quantifier-attempt": return "TENTATIVE";
      case "try-branch": return "OPTION";
      case "lookaround-check": return "LOOKAROUND";
      case "group-capture": return "CAPTURE";
      default: return String(e.action).toUpperCase();
    }
  }

  function isLookaroundClose(e) {
    return e.nodeType === "Group" && e.zeroWidth === true && (e.action === "match" || e.action === "fail");
  }

  /** Libellé court d'une ligne de la timeline. */
  function shortText(e) {
    switch (e.action) {
      case "match":
        if (e.note) return "match (chaîne vide)";
        if (e.zeroWidth) return "ok (sans consommer)";
        if (e.consumed !== undefined) return "match " + q(e.consumed);
        if (e.found !== undefined) return "match " + q(e.found);
        return "match";
      case "fail":
        if (e.expected !== undefined) return "échec : " + (e.found === undefined ? "fin du texte" : q(e.found)) + " ≠ " + q(e.expected);
        if (e.found === undefined && !e.zeroWidth) return "échec : fin du texte";
        return "échec";
      case "try-branch": return "essai option " + (e.branchIndex + 1);
      case "backtrack-branch": return "option " + (e.branchIndex + 1) + " abandonnée";
      case "quantifier-attempt": return "tentative n°" + e.count;
      case "quantifier-give-back": return "rend 1 répétition → garde " + e.count;
      case "quantifier-expand": return "étend (paresseux)";
      case "lookaround-check": return "vérifie " + (KIND_LABELS[e.kind] || "lookaround");
      case "group-capture": return "capture " + q(e.value) + " → $" + e.groupNumber;
      default: return String(e.action);
    }
  }

  /** Phrase pédagogique pour la carte de l'étape. `snip` = texte du nœud dans le motif. */
  function sentence(e, snip) {
    const p = e.inputPos;
    switch (e.action) {
      case "match":
        if (isLookaroundClose(e)) return "Le " + (KIND_LABELS[e.kind] || "lookaround") + " est satisfait : la position reste " + p + ".";
        if (e.note) return "Le groupe n'a encore rien capturé : le backreference correspond à une chaîne vide.";
        if (e.nodeType === "Backref") return "Le texte capturé " + q(e.expected) + " est retrouvé à la position " + p + ".";
        if (e.zeroWidth) {
          if (e.nodeType === "Anchor") return (snip === "^" ? "Le début du texte (ou de ligne)" : "La fin du texte (ou de ligne)") + " est atteint à la position " + p + " : condition satisfaite, le moteur n'avance pas.";
          return snip + " est satisfait à la position " + p + " (sans consommer de caractère).";
        }
        if (e.nodeType === "Literal") return q(e.consumed) + " trouvé à la position " + p + " : le moteur avance d'un caractère.";
        return q(e.consumed !== undefined ? e.consumed : e.found) + " correspond à " + snip + " à la position " + p + " : le moteur avance d'un caractère.";
      case "fail":
        if (isLookaroundClose(e)) return "Le " + (KIND_LABELS[e.kind] || "lookaround") + " n'est pas satisfait à la position " + p + ".";
        if (e.nodeType === "Backref") return "Le texte capturé " + q(e.expected) + " n'est pas retrouvé : " + q(e.found) + " à la position " + p + ".";
        if (e.nodeType === "Literal") return "Attendu " + q(e.expected) + ", trouvé " + q(e.found) + " à la position " + p + ".";
        if (e.zeroWidth) return snip + " n'est pas satisfait à la position " + p + ".";
        if (e.found === undefined) return "Fin du texte : plus rien à lire pour " + snip + " (position " + p + ").";
        return q(e.found) + " ne correspond pas à " + snip + " à la position " + p + ".";
      case "try-branch": return "Essai de l'option " + (e.branchIndex + 1) + " de l'alternation à la position " + p + ".";
      case "backtrack-branch": return "L'option " + (e.branchIndex + 1) + " a échoué : retour en arrière, le moteur passe à l'option suivante s'il y en a une.";
      case "quantifier-attempt":
        if (e.mode === "lazy") return snip + " (paresseux) : " + plural(e.count, "répétition faite", "répétitions faites") + ", le moteur essaie d'abord la suite du motif.";
        if (e.mode === "possessive") return snip + " (possessif) : " + plural(e.count, "répétition consommée", "répétitions consommées") + ", aucun retour arrière n'est possible.";
        if (e.count === 0) return snip + " : début du quantificateur, le moteur essaie de répéter autant que possible (gourmand).";
        return snip + " : " + plural(e.count, "répétition faite", "répétitions faites") + ", le moteur essaie d'en ajouter une de plus.";
      case "quantifier-give-back": return snip + " rend une répétition (retour arrière) : il en garde " + e.count + " et essaie la suite du motif.";
      case "quantifier-expand": return snip + " (paresseux) : la suite a échoué avec " + plural(e.count, "répétition", "répétitions") + ", il en essaie une de plus.";
      case "lookaround-check": return (KIND_LABELS[e.kind] || "Lookaround") + " " + snip + " : vérification à la position " + p + ", sans consommer de caractère.";
      case "group-capture": {
        const label = e.groupName ? "« " + e.groupName + " » (#" + e.groupNumber + ")" : "#" + e.groupNumber;
        return "Le groupe " + label + " capture " + q(e.value) + " (positions " + e.from + " à " + e.inputPos + ").";
      }
      default: return String(e.action) + " à la position " + p + ".";
    }
  }

  /**
   * Repère les blocs de lookaround : une étape `lookaround-check` ouvre, une
   * étape de fermeture (Group, zeroWidth, même nœud) ferme. Les blocs sont
   * bien imbriqués. Un bloc jamais fermé (trace tronquée) court jusqu'à la fin.
   */
  function scanBlocks(trace) {
    const n = trace.length;
    const blocks = [];
    const stack = [];
    const stepDepth = new Uint8Array(n);
    const blockOfStep = new Int32Array(n).fill(-1);

    for (let i = 0; i < n; i++) {
      const e = trace[i];
      if (e.action === "lookaround-check") {
        const b = { id: blocks.length, open: i, close: -1, kind: e.kind, srcStart: e.srcStart, srcEnd: e.srcEnd, ok: null, openEnded: false, depth: stack.length, parent: stack.length ? stack[stack.length - 1] : -1 };
        blocks.push(b);
        stack.push(b.id);
        blockOfStep[i] = b.id; stepDepth[i] = b.depth;
        continue;
      }
      if (stack.length && isLookaroundClose(e)) {
        const top = blocks[stack[stack.length - 1]];
        if (top.kind === e.kind && top.srcStart === e.srcStart && top.srcEnd === e.srcEnd) {
          top.close = i; top.ok = e.action === "match";
          blockOfStep[i] = top.id; stepDepth[i] = top.depth;
          stack.pop();
          continue;
        }
      }
      if (stack.length) { const t = blocks[stack[stack.length - 1]]; blockOfStep[i] = t.id; stepDepth[i] = t.depth + 1; }
    }
    stack.forEach((id) => { blocks[id].close = n - 1; blocks[id].openEnded = true; });
    return { blocks, stepDepth, blockOfStep };
  }

  function lowerBound(arr, x) { // premier indice dont la valeur est >= x
    let lo = 0, hi = arr.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid] < x) lo = mid + 1; else hi = mid; }
    return lo;
  }

  // ---------------------------------------------------------------------------
  // Lecteur
  // ---------------------------------------------------------------------------

  /**
   * @param {{ result: object, input: string, pattern: string, tree?: object, container: HTMLElement, onStep?: Function }} options
   */
  function createTracePlayer(options) {
    const opts = options || {};
    const result = opts.result, container = opts.container;
    if (!container) throw new TypeError('createTracePlayer : "container" est requis.');
    if (!result || typeof result !== "object") throw new TypeError('createTracePlayer : "result" (sortie de traceMatch) est requis.');
    const input = typeof opts.input === "string" ? opts.input : "";
    const pattern = typeof opts.pattern === "string" ? opts.pattern : "";
    const tree = opts.tree || null;
    const onStep = typeof opts.onStep === "function" ? opts.onStep : null;
    const doc = container.ownerDocument || (typeof document !== "undefined" ? document : null);
    if (!doc) throw new Error("createTracePlayer : aucun document disponible.");

    const trace = Array.isArray(result.trace) ? result.trace : [];
    const n = trace.length;
    const startPos = typeof result.startPos === "number" ? result.startPos : 0;

    function mk(tag, classes, text) {
      const e = doc.createElement(tag);
      if (classes) classes.split(" ").forEach((c) => { if (c) e.classList.add(c); });
      if (text !== undefined) e.textContent = text;
      return e;
    }
    function btn(classes, text, label) {
      const b = mk("button", classes, text);
      b.setAttribute("type", "button");
      b.setAttribute("aria-label", label);
      b.setAttribute("title", label);
      return b;
    }
    function snipOf(e) { return pattern.slice(e.srcStart, e.srcEnd); }

    container.textContent = "";
    const rootEl = mk("div", "tp-root");
    rootEl.setAttribute("role", "region");
    rootEl.setAttribute("aria-label", "Lecteur de trace");
    rootEl.setAttribute("tabindex", "0");
    container.appendChild(rootEl);

    // -- Trace vide : message, API inoffensive ------------------------------------
    if (n === 0) {
      rootEl.appendChild(mk("p", "tp-empty", result.error ? String(result.error) : "Aucune étape à rejouer pour ce motif et ce texte."));
      const noop = () => {};
      return {
        root: rootEl, goTo: noop, next: noop, prev: noop, first: noop, last: noop, play: noop, pause: noop, togglePlay: noop,
        setSpeed: noop, getSpeed: () => 1, nextBacktrack: noop, prevBacktrack: noop, getIndex: () => -1, getStepCount: () => 0,
        isPlaying: () => false, toggleBlock: noop, isBlockCollapsed: () => false, getBlocks: () => [], getRowCount: () => 0,
        destroy: () => { container.textContent = ""; },
      };
    }

    // -- État -------------------------------------------------------------------------
    const state = { index: 0, playing: false, speed: 1, timer: null };
    const scan = scanBlocks(trace);
    const blocks = scan.blocks;
    const collapsed = new Set(blocks.map((b) => b.id)); // repliés par défaut
    const blockOpenAt = new Map(), blockCloseAt = new Map();
    blocks.forEach((b) => { blockOpenAt.set(b.open, b.id); if (!b.openEnded) blockCloseAt.set(b.close, b.id); });
    const backIdx = [];
    trace.forEach((e, i) => { if (BACKTRACK_ACTIONS.has(e.action)) backIdx.push(i); });

    let rows = [];
    let rowOfStep = new Int32Array(n);
    let rowEls = new Map();
    const win = { first: -1, last: -1, dirty: true };

    // -- Barre de contrôle ---------------------------------------------------------------
    const controls = mk("div", "tp-controls");
    const playBtn = btn("tp-btn tp-play", "▶ Lecture", "Lancer la lecture");
    const firstBtn = btn("tp-btn", "⏮", "Première étape");
    const prevBtn = btn("tp-btn", "◀", "Étape précédente");
    const nextBtn = btn("tp-btn", "▶", "Étape suivante");
    const lastBtn = btn("tp-btn", "⏭", "Dernière étape");
    const prevBackBtn = btn("tp-btn", "↩◀", "Retour en arrière précédent");
    const nextBackBtn = btn("tp-btn", "↩▶", "Retour en arrière suivant");
    const slider = mk("input", "tp-slider");
    slider.setAttribute("type", "range"); slider.setAttribute("min", "0"); slider.setAttribute("max", String(n - 1));
    slider.setAttribute("aria-label", "Étape de la trace");
    slider.value = "0";
    const counter = mk("span", "tp-counter", "");
    counter.setAttribute("aria-live", "off");
    [playBtn, firstBtn, prevBtn, nextBtn, lastBtn, prevBackBtn, nextBackBtn, slider, counter].forEach((el) => controls.appendChild(el));
    if (result.truncated) {
      const t = mk("span", "tp-trunc", "⚠ tronquée");
      t.setAttribute("title", "Trace tronquée à " + (result.stepsRecorded || n) + " étapes");
      controls.appendChild(t);
    }
    const speeds = mk("div", "tp-speeds");
    speeds.setAttribute("role", "group"); speeds.setAttribute("aria-label", "Vitesse de lecture");
    speeds.appendChild(mk("span", "tp-speeds-label", "Vitesse"));
    const speedBtns = SPEEDS.map((s) => {
      const b = btn("tp-btn tp-speed", s + "×", "Vitesse " + s + " fois");
      b.setAttribute("aria-pressed", s === state.speed ? "true" : "false");
      b.addEventListener("click", () => setSpeed(s));
      speeds.appendChild(b);
      return b;
    });
    controls.appendChild(speeds);
    rootEl.appendChild(controls);

    // -- Carte de l'étape + bande de position + captures ------------------------------------
    const top = mk("div", "tp-top");
    const main = mk("div", "tp-main");
    const card = mk("div", "tp-card");
    const cardHead = mk("div", "tp-card-head");
    const cardBadge = mk("span", "tp-badge", "");
    const cardNode = mk("code", "tp-card-node", "");
    const cardCtx = mk("span", "tp-card-ctx", "");
    [cardBadge, cardNode, cardCtx].forEach((el) => cardHead.appendChild(el));
    const cardText = mk("p", "tp-sentence", "");
    cardText.setAttribute("role", "status");
    cardText.setAttribute("aria-live", "polite");
    const cardResult = mk("p", "tp-result", "");
    card.appendChild(cardHead); card.appendChild(cardText); card.appendChild(cardResult);
    const strip = mk("div", "tp-strip");
    strip.setAttribute("aria-label", "Position dans le texte");
    main.appendChild(card); main.appendChild(strip);

    const capsBox = mk("div", "tp-caps");
    capsBox.appendChild(mk("div", "tp-caps-title", "Captures"));
    const capsList = mk("div", "tp-caps-list");
    capsBox.appendChild(capsList);
    top.appendChild(main); top.appendChild(capsBox);
    rootEl.appendChild(top);

    // Groupes : depuis l'arbre si disponible, sinon déduits des captures de la trace.
    let groups = [];
    if (tree && tree.model && Array.isArray(tree.model.nodes)) {
      groups = tree.model.nodes.filter((m) => m.groupNumber).map((m) => ({ number: m.groupNumber, label: m.groupLabel, src: m.src }));
      groups.sort((a, b) => a.number - b.number);
    } else {
      let maxN = 0;
      trace.forEach((e) => { if (e.captures && e.captures.length - 1 > maxN) maxN = e.captures.length - 1; });
      for (let g = 1; g <= maxN; g++) groups.push({ number: g, label: "#" + g, src: "" });
    }
    const capEls = groups.map((g) => {
      const row = mk("div", "tp-cap");
      row.appendChild(mk("span", "tp-cap-n", "$" + g.number));
      row.appendChild(mk("span", "tp-cap-label", g.label + (g.src ? " " + g.src : "")));
      const val = mk("code", "tp-cap-val", "");
      row.appendChild(val);
      capsList.appendChild(row);
      return { row, val, number: g.number };
    });
    if (!groups.length) capsList.appendChild(mk("p", "tp-caps-none", "Aucun groupe capturant dans ce motif."));

    // -- Timeline ------------------------------------------------------------------------------
    const tlWrap = mk("div", "tp-timeline-wrap");
    tlWrap.appendChild(mk("div", "tp-timeline-title", "Timeline"));
    const timeline = mk("div", "tp-timeline");
    timeline.setAttribute("role", "list");
    timeline.setAttribute("aria-label", "Étapes de la trace");
    const spacer = mk("div", "tp-spacer");
    const windowEl = mk("div", "tp-window");
    spacer.appendChild(windowEl);
    timeline.appendChild(spacer);
    tlWrap.appendChild(timeline);
    rootEl.appendChild(tlWrap);

    // -- Lignes visibles (accordéon) ---------------------------------------------------------------
    function rebuildRows() {
      rows = []; rowOfStep = new Int32Array(n);
      let i = 0;
      while (i < n) {
        const b = blockOpenAt.get(i);
        if (b !== undefined) {
          const blk = blocks[b];
          rowOfStep[i] = rows.length;
          rows.push({ t: "summary", i, b, depth: blk.depth });
          if (collapsed.has(b)) {
            for (let j = i + 1; j <= blk.close; j++) rowOfStep[j] = rows.length - 1;
            i = blk.close + 1;
            continue;
          }
          i++;
          continue;
        }
        const cb = blockCloseAt.get(i);
        if (cb !== undefined) { rowOfStep[i] = rows.length; rows.push({ t: "end", i, b: cb, depth: blocks[cb].depth }); i++; continue; }
        rowOfStep[i] = rows.length;
        rows.push({ t: "step", i, b: scan.blockOfStep[i], depth: scan.stepDepth[i] });
        i++;
      }
      win.dirty = true;
    }

    function rowState(r) {
      const row = rows[r];
      if (rowOfStep[state.index] !== r) return "";
      if (row.t === "summary" && collapsed.has(row.b) && state.index !== row.i) return "is-current-inside";
      return "is-current";
    }

    function buildRowEl(r) {
      const row = rows[r], e = trace[row.i];
      const el = mk("div", "tp-row " + (row.t === "step" ? actionClass(e) : row.t === "summary" ? "tp-a-look tp-summary" : "tp-end " + (e.action === "match" ? "tp-a-look" : "tp-a-fail")));
      el.setAttribute("role", "listitem");
      el.setAttribute("data-step", String(row.i));
      el.style.height = ROW_H + "px";
      el.style.paddingLeft = (8 + row.depth * 14) + "px";
      const st = rowState(r);
      if (st) { el.classList.add(st); if (st === "is-current") el.setAttribute("aria-current", "step"); }

      if (row.t === "summary") {
        const blk = blocks[row.b];
        const isCollapsed = collapsed.has(row.b);
        const chev = mk("button", "tp-chev", isCollapsed ? "▸" : "▾");
        chev.setAttribute("type", "button");
        chev.setAttribute("aria-expanded", isCollapsed ? "false" : "true");
        chev.setAttribute("aria-label", (isCollapsed ? "Déplier " : "Replier ") + (KIND_LABELS[blk.kind] || "lookaround"));
        chev.addEventListener("click", (ev) => { if (ev && ev.stopPropagation) ev.stopPropagation(); toggleBlock(row.b); });
        el.appendChild(chev);
        el.appendChild(mk("span", "tp-n", String(row.i + 1)));
        el.appendChild(mk("code", "tp-node", pattern.slice(blk.srcStart, blk.srcEnd)));
        const verdict = blk.openEnded ? "interrompu" : blk.ok ? "réussi" : "échoué";
        const count = blk.close - blk.open + 1;
        el.appendChild(mk("span", "tp-act", (KIND_LABELS[blk.kind] || "lookaround") + " : " + verdict + (isCollapsed ? " · " + plural(count, "étape", "étapes") : "")));
        el.appendChild(mk("span", "tp-pos", "pos " + e.inputPos));
      } else if (row.t === "end") {
        const blk = blocks[row.b];
        el.appendChild(mk("span", "tp-chev tp-chev-spacer", ""));
        el.appendChild(mk("span", "tp-n", String(row.i + 1)));
        el.appendChild(mk("span", "tp-act tp-act-end", "── fin du " + (KIND_LABELS[blk.kind] || "lookaround") + " : " + (blk.ok ? "satisfait" : "non satisfait") + " (position inchangée : " + e.inputPos + ")"));
        el.appendChild(mk("span", "tp-pos", "pos " + e.inputPos));
      } else {
        el.appendChild(mk("span", "tp-chev tp-chev-spacer", ""));
        el.appendChild(mk("span", "tp-n", String(row.i + 1)));
        const s = snipOf(e);
        el.appendChild(mk("code", "tp-node", s.length > 14 ? s.slice(0, 13) + "…" : s));
        el.appendChild(mk("span", "tp-act", shortText(e)));
        el.appendChild(mk("span", "tp-pos", "pos " + e.inputPos));
      }
      el.addEventListener("click", () => { userNav(); goTo(row.i); });
      return el;
    }

    function viewportH() { return timeline.clientHeight || 400; }

    function renderWindow(force) {
      const H = viewportH();
      const st = timeline.scrollTop || 0;
      const first = Math.max(0, Math.floor(st / ROW_H) - BUFFER);
      const last = Math.min(rows.length, Math.ceil((st + H) / ROW_H) + BUFFER);
      if (!force && !win.dirty && first === win.first && last === win.last) return;
      win.first = first; win.last = last; win.dirty = false;
      spacer.style.height = rows.length * ROW_H + "px";
      windowEl.style.top = first * ROW_H + "px";
      windowEl.textContent = "";
      rowEls = new Map();
      for (let r = first; r < last; r++) { const el = buildRowEl(r); rowEls.set(r, el); windowEl.appendChild(el); }
    }

    let lastCurrentRow = -1;
    function refreshCurrentRow() {
      const prev = rowEls.get(lastCurrentRow);
      if (prev) { prev.classList.remove("is-current"); prev.classList.remove("is-current-inside"); prev.removeAttribute("aria-current"); }
      const r = rowOfStep[state.index];
      const el = rowEls.get(r);
      if (el) {
        const s = rowState(r);
        if (s) { el.classList.add(s); if (s === "is-current") el.setAttribute("aria-current", "step"); }
      }
      lastCurrentRow = r;
    }

    function ensureVisible(r) {
      const H = viewportH();
      const topPx = r * ROW_H;
      if (topPx < timeline.scrollTop) timeline.scrollTop = topPx;
      else if (topPx + ROW_H > timeline.scrollTop + H) timeline.scrollTop = topPx + ROW_H - H;
    }

    let rafPending = false;
    timeline.addEventListener("scroll", () => {
      if (typeof requestAnimationFrame === "function") {
        if (rafPending) return;
        rafPending = true;
        requestAnimationFrame(() => { rafPending = false; renderWindow(false); refreshCurrentRow(); });
      } else { renderWindow(false); refreshCurrentRow(); }
    });

    // -- Blocs de lookaround ----------------------------------------------------------------------------
    function toggleBlock(id, collapse) {
      if (!blocks[id]) return false;
      const want = collapse === undefined ? !collapsed.has(id) : !!collapse;
      if (want) collapsed.add(id); else collapsed.delete(id);
      rebuildRows();
      renderWindow(true);
      ensureVisible(rowOfStep[state.index]);
      renderWindow(false);
      lastCurrentRow = -1;
      refreshCurrentRow();
      return want;
    }

    // -- Bande de position -----------------------------------------------------------------------------------
    const strip_ = { start: -1, cells: [] };
    function buildStrip(start) {
      const total = input.length + 1; // positions 0..len (la dernière = fin du texte)
      const size = 2 * STRIP_HALF + 1;
      const end = Math.min(total, start + size);
      strip.textContent = "";
      strip_.cells = [];
      strip_.start = start;
      if (start > 0) strip.appendChild(mk("span", "tp-ellipsis", "…"));
      for (let k = start; k < end; k++) {
        const cell = mk("span", "tp-cell");
        const idx = mk("span", "tp-idx", (k % 5 === 0 || total <= 17) ? String(k) : "");
        const ch = mk("span", "tp-ch", k === input.length ? "fin" : vis(input[k]));
        if (k === input.length) cell.classList.add("tp-cell-end");
        const mark = mk("span", "tp-mark", "");
        cell.appendChild(idx); cell.appendChild(ch); cell.appendChild(mark);
        strip.appendChild(cell);
        strip_.cells.push({ k, cell, mark, idx });
      }
      if (end < total) strip.appendChild(mk("span", "tp-ellipsis", "…"));
    }

    function renderStrip(e) {
      const total = input.length + 1, size = 2 * STRIP_HALF + 1;
      const pos = e.inputPos;
      let start = strip_.start;
      if (total <= size) start = 0;
      else if (start < 0 || (pos < start + 10 && start > 0) || (pos > start + size - 11 && start + size < total)) {
        start = Math.max(0, Math.min(pos - STRIP_HALF, total - size));
      }
      if (start !== strip_.start) buildStrip(start);
      const consumes = e.action === "match" && !e.zeroWidth && !e.note && e.nodeType !== "Group" && e.nodeType !== "Backref";
      const fails = e.action === "fail" && !e.zeroWidth && e.nodeType !== "Group";
      strip_.cells.forEach((c) => {
        const cl = c.cell.classList;
        cl.toggle("is-visited", c.k >= startPos && c.k < pos);
        cl.toggle("is-current", c.k === pos);
        cl.toggle("is-consumed", c.k === pos && consumes);
        cl.toggle("is-failed", c.k === pos && fails);
        c.mark.textContent = c.k === pos ? "▲" : "";
      });
    }

    // -- Captures --------------------------------------------------------------------------------------------------
    function renderCaptures(e) {
      const cur = e.captures || [];
      const prev = state.index > 0 ? (trace[state.index - 1].captures || []) : [];
      capEls.forEach((c) => {
        const v = cur[c.number];
        const changed = v !== prev[c.number];
        c.val.textContent = v === undefined ? "non capturé" : "« " + vis(v) + " »";
        c.row.classList.toggle("is-unset", v === undefined);
        c.row.classList.toggle("is-changed", changed);
      });
    }

    // -- Mise à jour complète pour l'étape courante ------------------------------------------------------------------
    function updateControls() {
      counter.textContent = "étape " + (state.index + 1) + " / " + n;
      slider.value = String(state.index);
      firstBtn.disabled = prevBtn.disabled = state.index === 0;
      lastBtn.disabled = state.index === n - 1;
      nextBtn.disabled = state.index === n - 1;
      const hasPrevBack = backIdx.length > 0 && lowerBound(backIdx, state.index) > 0;
      const nb = lowerBound(backIdx, state.index + 1);
      prevBackBtn.disabled = !hasPrevBack;
      nextBackBtn.disabled = nb >= backIdx.length;
    }

    function updateCard(e) {
      const snip = snipOf(e);
      const cls = actionClass(e);
      cardBadge.setAttribute("class", "tp-badge " + cls);
      cardBadge.textContent = badgeText(e);
      cardNode.textContent = isLookaroundClose(e) || e.action === "lookaround-check" ? snip : snip.length > 40 ? snip.slice(0, 39) + "…" : snip;
      const b = scan.blockOfStep[state.index];
      cardCtx.textContent = b >= 0 && blocks[b].open !== state.index ? "dans : " + (KIND_LABELS[blocks[b].kind] || "lookaround") + " " + pattern.slice(blocks[b].srcStart, blocks[b].srcEnd) : "";
      cardText.textContent = sentence(e, snip);
      let res = "";
      if (state.index === n - 1) {
        if (result.truncated) res = "Trace interrompue : budget de " + (result.stepsRecorded || n) + " étapes atteint (probable ReDoS).";
        else if (result.matched === true) res = "Résultat : match " + q(result.match) + " (positions " + result.startPos + " → " + result.endPos + ").";
        else if (result.matched === false) res = "Résultat : aucun match depuis la position " + startPos + ".";
      }
      cardResult.textContent = res;
    }

    function highlightTree(e) {
      if (!tree || typeof tree.setActive !== "function") return;
      const id = typeof tree.resolve === "function" ? tree.resolve(e) : null;
      tree.setActive(id === undefined ? null : id);
    }

    function update() {
      const e = trace[state.index];
      updateControls();
      updateCard(e);
      renderStrip(e);
      renderCaptures(e);
      ensureVisible(rowOfStep[state.index]);
      renderWindow(false);
      refreshCurrentRow();
      highlightTree(e);
      if (onStep) onStep(state.index, e);
    }

    // -- Navigation -----------------------------------------------------------------------------------------------------
    function goTo(i) {
      const t = Math.max(0, Math.min(n - 1, Math.floor(Number(i)) || 0));
      if (t === state.index && state.rendered) return;
      state.index = t;
      state.rendered = true;
      update();
    }
    function userNav() { if (state.playing) pause(); }
    const next = () => { userNav(); goTo(state.index + 1); };
    const prev = () => { userNav(); goTo(state.index - 1); };
    const first = () => { userNav(); goTo(0); };
    const last = () => { userNav(); goTo(n - 1); };
    function nextBacktrack() {
      userNav();
      const k = lowerBound(backIdx, state.index + 1);
      if (k < backIdx.length) goTo(backIdx[k]);
    }
    function prevBacktrack() {
      userNav();
      const k = lowerBound(backIdx, state.index) - 1;
      if (k >= 0) goTo(backIdx[k]);
    }

    // -- Lecture ---------------------------------------------------------------------------------------------------------
    function updatePlayBtn() {
      playBtn.textContent = state.playing ? "⏸ Pause" : "▶ Lecture";
      playBtn.setAttribute("aria-label", state.playing ? "Mettre en pause" : "Lancer la lecture");
      playBtn.setAttribute("title", state.playing ? "Mettre en pause" : "Lancer la lecture");
      cardText.setAttribute("aria-live", state.playing ? "off" : "polite");
    }
    function schedule() { state.timer = setTimeout(tick, 1000 / (BASE_STEPS_PER_SEC * state.speed)); }
    function tick() {
      state.timer = null;
      if (!state.playing) return;
      if (state.index >= n - 1) { pause(); return; }
      goTo(state.index + 1);
      if (state.index >= n - 1) { pause(); return; }
      schedule();
    }
    function play() {
      if (state.playing) return;
      if (state.index >= n - 1) goTo(0);
      state.playing = true;
      updatePlayBtn();
      schedule();
    }
    function pause() {
      state.playing = false;
      if (state.timer !== null) { clearTimeout(state.timer); state.timer = null; }
      updatePlayBtn();
    }
    function togglePlay() { if (state.playing) pause(); else play(); }
    function setSpeed(s) {
      if (SPEEDS.indexOf(s) < 0) return;
      state.speed = s;
      speedBtns.forEach((b, i) => b.setAttribute("aria-pressed", SPEEDS[i] === s ? "true" : "false"));
      if (state.playing) { clearTimeout(state.timer); schedule(); }
    }

    // -- Événements -------------------------------------------------------------------------------------------------------------
    playBtn.addEventListener("click", togglePlay);
    firstBtn.addEventListener("click", first);
    prevBtn.addEventListener("click", prev);
    nextBtn.addEventListener("click", next);
    lastBtn.addEventListener("click", last);
    prevBackBtn.addEventListener("click", prevBacktrack);
    nextBackBtn.addEventListener("click", nextBacktrack);
    slider.addEventListener("input", () => { userNav(); goTo(parseInt(slider.value, 10)); });

    // Raccourcis : seulement quand le focus est dans le lecteur (jamais dans un champ de saisie).
    rootEl.addEventListener("keydown", (ev) => {
      const tag = ev.target && ev.target.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
      const stop = () => { if (ev.preventDefault) ev.preventDefault(); };
      switch (ev.key) {
        case "ArrowRight": stop(); next(); break;
        case "ArrowLeft": stop(); prev(); break;
        case "Home": stop(); first(); break;
        case "End": stop(); last(); break;
        case " ": case "Spacebar":
          if (tag === "BUTTON") return; // le bouton gère déjà sa propre activation
          stop(); togglePlay(); break;
        default: break;
      }
    });

    // -- Démarrage ---------------------------------------------------------------------------------------------------------------
    rebuildRows();
    updatePlayBtn();
    goTo(0);

    function destroy() {
      pause();
      if (tree && typeof tree.setActive === "function") tree.setActive(null);
      rowEls = new Map();
      container.textContent = "";
    }

    return {
      root: rootEl,
      goTo: (i) => { userNav(); goTo(i); }, next, prev, first, last,
      play, pause, togglePlay, setSpeed, getSpeed: () => state.speed,
      nextBacktrack, prevBacktrack,
      getIndex: () => state.index, getStepCount: () => n, isPlaying: () => state.playing,
      toggleBlock, isBlockCollapsed: (id) => collapsed.has(id),
      getBlocks: () => blocks.map((b) => ({ id: b.id, open: b.open, close: b.close, kind: b.kind, ok: b.ok, openEnded: b.openEnded, depth: b.depth })),
      getRowCount: () => rows.length,
      getRenderedRowCount: () => rowEls.size,
      destroy,
    };
  }

  return { createTracePlayer, scanBlocks, sentence, shortText, actionClass };
});