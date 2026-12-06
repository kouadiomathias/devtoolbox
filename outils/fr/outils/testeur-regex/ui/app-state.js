/**
 * ui/app-state.js
 * Bus d'événements minimal + état partagé de l'application.
 *
 * Principe : le motif n'est analysé (parse) qu'UNE fois par modification, ici, et tous les
 * panneaux lisent le résultat. Les résultats dérivés lourds (trace, suggestions, ReDoS) sont
 * calculés par les panneaux quand leur onglet est actif, puis déposés dans l'état avec
 * setDerived(), qui refuse un résultat devenu périmé.
 *
 * Événements émis (bus.on(nom, fn)) :
 *   "change:pattern" | "change:flags" | "change:input" | "change:tab" | "change:replacement" | "change:forceGlobal"
 *      -> { value, previous }
 *   "ast"      -> { ast, parseErrors, nativeError }   (après chaque changement de motif ou de flags)
 *   "derived:trace" | "derived:suggestions" | "derived:redos" -> { value }
 *   "change"   -> { changed: [...], state }           (une fois par appel de set(), à la fin)
 */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory(require("../engine/parser.js"));
  } else {
    root.RegexAppState = factory(root.RegexParser);
  }
})(typeof window !== "undefined" ? window : globalThis, function (ParserMod) {
  "use strict";

  const TABS = ["matches", "explanation", "optimizer", "redos", "tracer", "replace"];
  const FLAG_ORDER = "gimsuy";
  const DERIVED = ["trace", "suggestions", "redos"];

  /** Garde uniquement g i m s u y, sans doublon, dans l'ordre canonique. */
  function normalizeFlags(flags) {
    const s = String(flags === undefined || flags === null ? "" : flags);
    let out = "";
    for (const f of FLAG_ORDER) if (s.indexOf(f) >= 0) out += f;
    return out;
  }

  // ---------------------------------------------------------------------------
  // Bus
  // ---------------------------------------------------------------------------

  /** Un abonné qui plante n'empêche jamais les autres de recevoir l'événement. */
  function createBus(options) {
    const onError = (options && options.onError) || ((err, evt) => { if (typeof console !== "undefined") console.error("[bus] erreur dans un abonné de « " + evt + " » :", err); });
    const handlers = new Map();
    function off(evt, fn) {
      const list = handlers.get(evt);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    }
    function on(evt, fn) {
      if (typeof fn !== "function") throw new TypeError("bus.on : le second argument doit être une fonction.");
      if (!handlers.has(evt)) handlers.set(evt, []);
      handlers.get(evt).push(fn);
      return () => off(evt, fn);
    }
    function once(evt, fn) {
      const unsub = on(evt, (payload) => { unsub(); fn(payload); });
      return unsub;
    }
    function emit(evt, payload) {
      const list = handlers.get(evt);
      if (!list) return 0;
      let n = 0;
      list.slice().forEach((fn) => { n += 1; try { fn(payload); } catch (err) { onError(err, evt); } });
      return n;
    }
    function count(evt) { const l = handlers.get(evt); return l ? l.length : 0; }
    return { on, off, once, emit, count };
  }

  // ---------------------------------------------------------------------------
  // État
  // ---------------------------------------------------------------------------

  function countCapturingGroups(ast) {
    let n = 0;
    (function walk(node) {
      if (!node) return;
      if (node.type === "Group" && (node.kind === "capturing" || node.kind === "named-capturing")) n += 1;
      const kids = node.type === "Sequence" ? node.elements : node.type === "Alternation" ? node.branches : node.type === "Group" ? [node.body] : node.type === "Quantified" ? [node.element] : [];
      kids.forEach(walk);
    })(ast);
    return n;
  }

  /**
   * @param {{ initial?: object, bus?: object, parse?: Function }} options
   */
  function createStore(options) {
    const opts = options || {};
    const parse = opts.parse || (ParserMod && ParserMod.parse);
    if (typeof parse !== "function") throw new TypeError("createStore : une fonction parse est requise (engine/parser.js).");
    const bus = opts.bus || createBus();

    const state = {
      pattern: "", flags: "", input: "", replacement: "", forceGlobal: true, tab: "matches",
      // dérivés rapides, recalculés ici à chaque changement de motif ou de flags
      ast: null, parseErrors: [], nativeError: null, groupCount: 0, status: "empty",
      // dérivés lourds, déposés par les panneaux (null = pas encore calculé ou périmé)
      trace: null, suggestions: null, redos: null,
    };
    const derivedKeys = { trace: null, suggestions: null, redos: null };
    let parseCount = 0;

    function reparse() {
      parseCount += 1;
      let parsed;
      try { parsed = parse(state.pattern); }
      catch (e) { parsed = { ast: null, errors: [{ message: "Erreur interne d'analyse : " + (e && e.message ? e.message : e), start: 0, end: 0 }] }; }
      state.ast = parsed.ast || null;
      state.parseErrors = parsed.errors || [];
      state.groupCount = countCapturingGroups(state.ast);
      let nativeError = null;
      try { new RegExp(state.pattern, state.flags); } catch (e) { nativeError = e && e.message ? e.message : String(e); }
      state.nativeError = nativeError;
      state.status = state.pattern === "" ? "empty" : nativeError ? "invalid" : "valid";
    }

    function clearDerived(names) {
      names.forEach((n) => { if (state[n] !== null) { state[n] = null; } derivedKeys[n] = null; });
    }

    /**
     * Applique un changement partiel. Ignore les valeurs de mauvais type (jamais d'exception).
     * @returns {string[]} la liste des clés réellement modifiées
     */
    function set(patch) {
      const p = patch || {};
      const changed = [];
      const previous = {};
      const take = (key, value) => { if (state[key] !== value) { previous[key] = state[key]; state[key] = value; changed.push(key); } };

      if (typeof p.pattern === "string") take("pattern", p.pattern);
      if (typeof p.flags === "string") take("flags", normalizeFlags(p.flags));
      if (typeof p.input === "string") take("input", p.input);
      if (typeof p.replacement === "string") take("replacement", p.replacement);
      if (typeof p.forceGlobal === "boolean") take("forceGlobal", p.forceGlobal);
      if (typeof p.tab === "string" && TABS.indexOf(p.tab) >= 0) take("tab", p.tab);
      if (!changed.length) return changed;

      const analysisChanged = changed.indexOf("pattern") >= 0 || changed.indexOf("flags") >= 0;
      if (analysisChanged) {
        reparse();
        clearDerived(DERIVED);
      } else if (changed.indexOf("input") >= 0) {
        clearDerived(["trace"]);
      }

      changed.forEach((key) => bus.emit("change:" + key, { value: state[key], previous: previous[key] }));
      if (analysisChanged) bus.emit("ast", { ast: state.ast, parseErrors: state.parseErrors, nativeError: state.nativeError });
      bus.emit("change", { changed, state });
      return changed;
    }

    /** Clé qui identifie « ce pour quoi » un résultat dérivé a été calculé. */
    function keyFor(name) {
      if (name === "trace") return state.pattern + "\u0000" + state.flags + "\u0000" + state.input;
      return state.pattern + "\u0000" + state.flags;
    }

    /**
     * Dépose un résultat dérivé. `forKey` = keyFor(name) au moment où le calcul a démarré ;
     * si l'état a bougé depuis, le résultat est périmé et refusé.
     * @returns {boolean} true si accepté
     */
    function setDerived(name, value, forKey) {
      if (DERIVED.indexOf(name) < 0) throw new RangeError("setDerived : nom inconnu « " + name + " ».");
      if (forKey !== undefined && forKey !== keyFor(name)) return false;
      state[name] = value;
      derivedKeys[name] = keyFor(name);
      bus.emit("derived:" + name, { value });
      return true;
    }

    /** Sous-ensemble persisté (localStorage) ; l'URL n'en porte qu'une partie. */
    function snapshot() {
      return { pattern: state.pattern, flags: state.flags, input: state.input, replacement: state.replacement, forceGlobal: state.forceGlobal, tab: state.tab };
    }

    // Valeurs initiales : un seul parse, aucun événement (personne n'est encore abonné).
    if (opts.initial) {
      const i = opts.initial;
      if (typeof i.pattern === "string") state.pattern = i.pattern;
      if (typeof i.flags === "string") state.flags = normalizeFlags(i.flags);
      if (typeof i.input === "string") state.input = i.input;
      if (typeof i.replacement === "string") state.replacement = i.replacement;
      if (typeof i.forceGlobal === "boolean") state.forceGlobal = i.forceGlobal;
      if (typeof i.tab === "string" && TABS.indexOf(i.tab) >= 0) state.tab = i.tab;
    }
    reparse();

    return { state, bus, set, setDerived, keyFor, snapshot, getParseCount: () => parseCount };
  }

  return { createBus, createStore, normalizeFlags, countCapturingGroups, TABS, FLAG_ORDER };
});