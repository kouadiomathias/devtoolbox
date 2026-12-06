/**
 * ui/tracer-panel.js
 * Assemble l'arbre (tree-renderer), le lecteur (trace-player) et la saisie du
 * texte à tester : [arbre à gauche | trace à droite | saisie en bas].
 *
 * Comportement validé : à chaque modification, la trace est recalculée et le
 * lecteur repart de l'étape 1 (choix B). Les modifications sont regroupées par
 * un anti-rebond (300 ms par défaut).
 *
 * Bandeaux :
 *  - trace tronquée (budget de pas atteint) ;
 *  - motif invalide (l'arbre affiche quand même les nœuds Error) ;
 *  - texte trop long, ou pile d'appels dépassée (le traceur est récursif).
 *
 * Dépend de : engine/parser.js, engine/tracer.js, ui/tree-renderer.js,
 * ui/trace-player.js. Styles : ui/tracer-styles.css (partie « tpn- »).
 */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory(require("../engine/parser.js"), require("../engine/tracer.js"), require("./tree-renderer.js"), require("./trace-player.js"));
  } else {
    root.RegexTracerPanel = factory(root.RegexParser, root.RegexTracer, root.RegexTreeRenderer, root.RegexTracePlayer);
  }
})(typeof window !== "undefined" ? window : globalThis, function (ParserMod, TracerMod, TreeMod, PlayerMod) {
  "use strict";

  const DEFAULT_DEBOUNCE_MS = 300;
  const DEFAULT_MAX_INPUT = 1000;
  const DEFAULT_MAX_STEPS = 100000;

  /**
   * @param {{ container: HTMLElement, pattern?: string, flags?: string, input?: string, startPos?: number,
   *   debounceMs?: number, maxSteps?: number, maxInputLength?: number, onChange?: Function,
   *   embedded?: boolean }} options
   *   embedded : le texte de test est fourni par l'application (setInput) ; la zone de saisie du texte
   *   est alors masquée et seule la position de départ reste modifiable dans le panneau.
   */
  function createTracerPanel(options) {
    const opts = options || {};
    const container = opts.container;
    if (!container) throw new TypeError('createTracerPanel : "container" est requis.');
    const doc = container.ownerDocument || (typeof document !== "undefined" ? document : null);
    if (!doc) throw new Error("createTracerPanel : aucun document disponible.");

    const debounceMs = typeof opts.debounceMs === "number" ? opts.debounceMs : DEFAULT_DEBOUNCE_MS;
    const maxSteps = typeof opts.maxSteps === "number" ? opts.maxSteps : DEFAULT_MAX_STEPS;
    const maxInputLength = typeof opts.maxInputLength === "number" ? opts.maxInputLength : DEFAULT_MAX_INPUT;
    const onChange = typeof opts.onChange === "function" ? opts.onChange : null;

    const cfg = {
      pattern: typeof opts.pattern === "string" ? opts.pattern : "",
      flags: typeof opts.flags === "string" ? opts.flags : "",
      input: typeof opts.input === "string" ? opts.input : "",
      startPos: Math.max(0, parseInt(opts.startPos, 10) || 0),
    };
    const live = { tree: null, player: null, result: null, timer: null, lastKey: null, destroyed: false };

    function mk(tag, classes, text) {
      const e = doc.createElement(tag);
      if (classes) classes.split(" ").forEach((c) => { if (c) e.classList.add(c); });
      if (text !== undefined) e.textContent = text;
      return e;
    }

    // -- Squelette : bandeaux, grille [arbre | lecteur], saisie ---------------------------
    container.textContent = "";
    const rootEl = mk("div", "tpn-root");
    rootEl.setAttribute("role", "region");
    rootEl.setAttribute("aria-label", "Debug pas-à-pas");

    const banners = mk("div", "tpn-banners");
    banners.setAttribute("role", "status");
    banners.setAttribute("aria-live", "polite");

    const grid = mk("div", "tpn-grid");
    const treeCard = mk("section", "tpn-card tpn-tree-card");
    treeCard.appendChild(mk("h3", "tpn-title", "Arbre du motif"));
    const treeBox = mk("div", "tpn-tree");
    treeCard.appendChild(treeBox);
    const playerCard = mk("section", "tpn-card tpn-player-card");
    playerCard.appendChild(mk("h3", "tpn-title", "Trace d'exécution"));
    const playerBox = mk("div", "tpn-player");
    playerCard.appendChild(playerBox);
    grid.appendChild(treeCard); grid.appendChild(playerCard);

    const inputCard = mk("section", "tpn-card tpn-input-card");
    const inputRow = mk("div", "tpn-input-row");
    const textField = mk("div", "tpn-field tpn-field-text");
    const textLabel = mk("label", "tpn-label", "Texte à tester");
    const textarea = mk("textarea", "tpn-input");
    textarea.setAttribute("rows", "2");
    textarea.setAttribute("spellcheck", "false");
    textarea.setAttribute("autocomplete", "off");
    textarea.setAttribute("aria-label", "Texte à tester");
    textarea.value = cfg.input;
    textLabel.setAttribute("for", "tpn-input-" + Math.random().toString(36).slice(2, 8));
    textarea.setAttribute("id", textLabel.getAttribute("for"));
    textField.appendChild(textLabel); textField.appendChild(textarea);

    const startField = mk("div", "tpn-field tpn-field-start");
    const startLabel = mk("label", "tpn-label", "Position de départ");
    const startInput = mk("input", "tpn-start");
    startInput.setAttribute("type", "number"); startInput.setAttribute("min", "0");
    startInput.setAttribute("id", "tpn-start-" + Math.random().toString(36).slice(2, 8));
    startLabel.setAttribute("for", startInput.getAttribute("id"));
    startInput.value = String(cfg.startPos);
    startField.appendChild(startLabel); startField.appendChild(startInput);
    const embedded = !!opts.embedded;
    if (!embedded) inputRow.appendChild(textField); // en mode embarqué : le textarea existe (état) mais n'est pas affiché
    inputRow.appendChild(startField);

    const meta = mk("div", "tpn-meta");
    const counter = mk("span", "tpn-counter", "");
    const hint = mk("span", "tpn-hint", embedded ? "Le texte est celui de la zone « Texte de test ». La trace repart de l'étape 1 à chaque modification." : "La trace est recalculée " + Math.round(debounceMs) + " ms après la dernière frappe et repart de l'étape 1.");
    meta.appendChild(counter); meta.appendChild(hint);
    inputCard.appendChild(inputRow); inputCard.appendChild(meta);

    if (embedded) rootEl.classList.add("tpn-embedded");
    rootEl.appendChild(banners); rootEl.appendChild(grid); rootEl.appendChild(inputCard);
    container.appendChild(rootEl);

    // -- Aides ----------------------------------------------------------------------------------
    function updateCounter() {
      const n = textarea.value.length;
      counter.textContent = n + " / " + maxInputLength + " caractères";
      counter.classList.toggle("is-over", n > maxInputLength);
    }

    function setBanners(list) {
      banners.textContent = "";
      list.forEach((b) => {
        const el = mk("div", "tpn-banner tpn-banner-" + b.kind);
        el.appendChild(mk("strong", "tpn-banner-title", b.title));
        if (b.text) el.appendChild(mk("span", "tpn-banner-text", " " + b.text));
        banners.appendChild(el);
      });
    }

    function effectiveStart() { return Math.min(cfg.startPos, cfg.input.length); }

    function destroyCurrent() {
      if (live.player) { live.player.destroy(); live.player = null; }
      if (live.tree) { live.tree.destroy(); live.tree = null; }
    }

    function keyOf() { return [cfg.pattern, cfg.flags, cfg.input, effectiveStart()].join("\u0000"); }

    // -- Calcul : arbre + trace + lecteur --------------------------------------------------------
    function compute(force) {
      if (live.destroyed) return;
      const key = keyOf();
      if (!force && key === live.lastKey) return;
      live.lastKey = key;

      destroyCurrent();
      const parsed = ParserMod.parse(cfg.pattern);
      live.tree = TreeMod.renderTree({ ast: parsed.ast, pattern: cfg.pattern, container: treeBox });

      let result;
      try {
        result = TracerMod.traceMatch(cfg.pattern, cfg.flags, cfg.input, effectiveStart(), { maxSteps, maxInputLength });
      } catch (e) {
        result = { matched: null, error: "Erreur inattendue du traceur : " + (e && e.message ? e.message : e), trace: [] };
      }
      live.result = result;

      const list = [];
      let playerResult = result;
      if (result.parseErrors && result.parseErrors.length) {
        const msg = result.parseErrors.map((e) => e.message + " (position " + e.start + ")").join(" ; ");
        list.push({ kind: "fail", title: "Motif invalide :", text: msg });
        playerResult = { error: "Motif invalide : " + msg };
      } else if (result.stackOverflow) {
        list.push({ kind: "warn", title: "Pile d'appels dépassée.", text: "Le traceur est récursif : ce texte est trop long pour ce motif dans votre navigateur. Raccourcissez le texte de test (quelques centaines de caractères suffisent pour comprendre)." });
        playerResult = { error: result.error };
      } else if (result.error) {
        list.push({ kind: "warn", title: "Trace impossible :", text: result.error });
        playerResult = { error: result.error };
      } else if (result.truncated) {
        list.push({ kind: "warn", title: "Trace tronquée à " + result.stepsRecorded + " étapes — motif potentiellement dangereux.", text: "Le backtracking explose (voir l'analyse ReDoS)." });
      }
      setBanners(list);

      live.player = PlayerMod.createTracePlayer({ result: playerResult, input: cfg.input, pattern: cfg.pattern, tree: live.tree, container: playerBox });
      if (onChange) onChange(getState());
    }

    function schedule() {
      if (live.destroyed) return;
      if (live.timer !== null) clearTimeout(live.timer);
      live.timer = setTimeout(() => { live.timer = null; compute(false); }, debounceMs);
    }

    function flushNow(force) {
      if (live.timer !== null) { clearTimeout(live.timer); live.timer = null; }
      compute(!!force);
    }

    // -- État / API --------------------------------------------------------------------------------
    function getState() {
      const r = live.result;
      return {
        pattern: cfg.pattern, flags: cfg.flags, input: cfg.input, startPos: cfg.startPos, effectiveStartPos: effectiveStart(),
        result: r, stepCount: r && Array.isArray(r.trace) ? r.trace.length : 0,
        truncated: !!(r && r.truncated), stackOverflow: !!(r && r.stackOverflow), error: r && r.error ? r.error : null,
        pending: live.timer !== null,
      };
    }

    /** Change le motif (et les flags) ; recalcul après l'anti-rebond, ou tout de suite avec { immediate: true }. */
    function setPattern(pattern, o) {
      const options2 = o || {};
      const flags = typeof options2.flags === "string" ? options2.flags : cfg.flags;
      if (pattern === cfg.pattern && flags === cfg.flags) return;
      cfg.pattern = String(pattern); cfg.flags = flags;
      if (options2.immediate) flushNow(false); else schedule();
    }
    function setFlags(flags, o) { setPattern(cfg.pattern, { flags: String(flags), immediate: o && o.immediate }); }
    function setInput(text, o) {
      const t = String(text);
      textarea.value = t; cfg.input = t; updateCounter();
      if (o && o.immediate) flushNow(false); else schedule();
    }
    function setStartPos(n, o) {
      cfg.startPos = Math.max(0, parseInt(n, 10) || 0);
      startInput.value = String(cfg.startPos);
      if (o && o.immediate) flushNow(false); else schedule();
    }
    /** Force un recalcul immédiat (même si rien n'a changé). */
    function refresh() { flushNow(true); }

    // -- Événements ------------------------------------------------------------------------------------
    textarea.addEventListener("input", () => { cfg.input = textarea.value; updateCounter(); schedule(); });
    startInput.addEventListener("input", () => { cfg.startPos = Math.max(0, parseInt(startInput.value, 10) || 0); schedule(); });

    function destroy() {
      live.destroyed = true;
      if (live.timer !== null) { clearTimeout(live.timer); live.timer = null; }
      destroyCurrent();
      container.textContent = "";
    }

    updateCounter();
    compute(true);

    return {
      root: rootEl,
      setPattern, setFlags, setInput, setStartPos, refresh, getState,
      getPlayer: () => live.player, getTree: () => live.tree,
      destroy,
    };
  }

  return { createTracerPanel, DEFAULT_DEBOUNCE_MS, DEFAULT_MAX_INPUT };
});