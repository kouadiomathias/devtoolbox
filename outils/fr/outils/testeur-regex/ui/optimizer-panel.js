/**
 * ui/optimizer-panel.js
 * Atelier d'optimisation : liste les suggestions de engine/optimizer.js, les montre
 * en diff, et les applique une à une ou en point fixe.
 *
 * Choix validés :
 *  1. L'éditeur principal est mis à jour par le callback onApply(nouveauMotif, infos),
 *     fourni par la page ; le panneau expose setPattern() pour la synchronisation inverse.
 *  2. « Tout appliquer » s'exécute tout de suite (point fixe, correctif ReDoS d'abord) et
 *     affiche un résumé ; « Motif d'origine » annule.
 *  3. Le compteur de session compte les applications depuis la dernière modification MANUELLE
 *     du motif, qui remet le compteur à zéro et fixe un nouvel « original ».
 *  4. Les suggestions rejetées sont listées, repliées par défaut, avec leur contre-exemple.
 *  5. Chaque application est vérifiée contre l'ORIGINAL de la session, jamais contre un état
 *     intermédiaire.
 *
 * Dépend de : engine/optimizer.js. Styles : ui/optimizer-styles.css.
 */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory(require("../engine/optimizer.js"));
  } else {
    root.RegexOptimizerPanel = factory(root.RegexOptimizer);
  }
})(typeof window !== "undefined" ? window : globalThis, function (OptimizerMod) {
  "use strict";

  const DEFAULT_DEBOUNCE_MS = 300;
  const DEFAULT_MAX_ITERATIONS = 10;

  const RULE_LABELS = {
    "collapse-nested-quantifier": "Quantificateurs imbriqués",
    "char-class-shorthand": "Raccourci de classe",
    "negated-class-shorthand": "Classe niée ou raccourci",
    "simplify-quantifier-bounds": "Bornes de quantificateur",
    "alternation-to-char-class": "Alternation → classe",
    "factor-alternation": "Préfixe commun factorisé",
    "merge-quantifier-ranges": "Plages fusionnées",
    "redundant-anchor": "Parenthèses inutiles",
    "redundant-lookahead": "Lookahead redondant",
  };

  const STOP_REASONS = {
    converged: "Point fixe atteint",
    maxIterations: "Arrêt : limite d'itérations atteinte",
    "no-valid-suggestion": "Arrêt : aucune suggestion valide contre le motif d'origine",
    cycle: "Arrêt : cycle détecté",
    "parse-error": "Arrêt : motif invalide",
  };

  // ---------------------------------------------------------------------------
  // Fonctions pures de mise en forme
  // ---------------------------------------------------------------------------

  function fmtInt(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, "\u202f"); }
  function plural(n, one, many) { return n + " " + (n > 1 ? many : one); }
  function quote(s) { return "« " + String(s).replace(/ /g, "␣").replace(/\n/g, "↵").replace(/\t/g, "⇥") + " »"; }

  /** Texte du gain de backtracking : { text, kind: "gain" | "none" | "worse" }. */
  function formatSteps(g) {
    if (!g) return null;
    const before = fmtInt(g.before) + (g.truncatedBefore ? "+" : ""), after = fmtInt(g.after) + (g.truncatedAfter ? "+" : "");
    let kind = "gain", note = "";
    if (g.delta === 0 && !g.lowerBound) { kind = "none"; note = " (aucun gain)"; }
    else if (g.delta < 0) { kind = "worse"; note = " (" + plural(-g.delta, "étape de plus", "étapes de plus") + ")"; }
    return { text: before + " → " + after + note, kind };
  }

  /** Temps ReDoS avant → après, en clair. */
  function formatTiming(p) {
    if (!p) return null;
    const f = (v) => (/TIMEOUT/.test(String(v)) ? "300 ms (délai dépassé)" : String(v).replace(/ms$/, " ms").replace(".", ","));
    return f(p.before) + " → " + f(p.after);
  }

  function describeMatch(m) { return m ? quote(m.match) : "aucun match"; }

  // ---------------------------------------------------------------------------
  // Panneau
  // ---------------------------------------------------------------------------

  /**
   * @param {{ container: HTMLElement, pattern?: string, flags?: string, onApply?: Function,
   *   maxIterations?: number, debounceMs?: number, optimizer?: object, verify?: Function }} options
   */
  function createOptimizerPanel(options) {
    const opts = options || {};
    const container = opts.container;
    if (!container) throw new TypeError('createOptimizerPanel : "container" est requis.');
    const Optimizer = opts.optimizer || OptimizerMod;
    if (!Optimizer || typeof Optimizer.optimize !== "function" || typeof Optimizer.optimizeToFixpoint !== "function") {
      throw new TypeError('createOptimizerPanel : le moteur d\'optimisation (engine/optimizer.js) est introuvable.');
    }
    const doc = container.ownerDocument || (typeof document !== "undefined" ? document : null);
    if (!doc) throw new Error("createOptimizerPanel : aucun document disponible.");

    const verifyFn = opts.verify || Optimizer.verifyCandidate;
    const maxIterations = typeof opts.maxIterations === "number" ? opts.maxIterations : DEFAULT_MAX_ITERATIONS;
    const debounceMs = typeof opts.debounceMs === "number" ? opts.debounceMs : DEFAULT_DEBOUNCE_MS;
    const onApply = typeof opts.onApply === "function" ? opts.onApply : null;

    const cfg = { pattern: typeof opts.pattern === "string" ? opts.pattern : "", flags: typeof opts.flags === "string" ? opts.flags : "" };
    const session = { original: cfg.pattern, applied: 0, history: [] };
    const live = { token: 0, timer: null, result: null, loading: false, busy: false, destroyed: false, lastRun: null, notice: null, error: null, rejectedOpen: false };

    function mk(tag, classes, text) {
      const e = doc.createElement(tag);
      if (classes) classes.split(" ").forEach((c) => { if (c) e.classList.add(c); });
      if (text !== undefined) e.textContent = text;
      return e;
    }
    function btn(classes, text, label) {
      const b = mk("button", classes, text);
      b.setAttribute("type", "button");
      if (label) { b.setAttribute("aria-label", label); b.setAttribute("title", label); }
      return b;
    }

    // -- Squelette ------------------------------------------------------------------------
    container.textContent = "";
    const rootEl = mk("div", "opt-root");
    rootEl.setAttribute("role", "region");
    rootEl.setAttribute("aria-label", "Atelier d'optimisation");

    const head = mk("div", "opt-head");
    const patternLine = mk("div", "opt-pattern");
    patternLine.appendChild(mk("span", "opt-label", "Motif : "));
    const patternCode = mk("code", "opt-pattern-src", "");
    patternLine.appendChild(patternCode);
    const sessionLine = mk("div", "opt-session", "");
    const actions = mk("div", "opt-actions");
    const applyAllBtn = btn("opt-btn opt-btn-primary", "⚡ Tout appliquer", "Tout appliquer : point fixe, correctif ReDoS d'abord");
    const resetBtn = btn("opt-btn", "↩ Motif d'origine", "Revenir au motif d'origine de la session");
    actions.appendChild(applyAllBtn); actions.appendChild(resetBtn);
    head.appendChild(patternLine); head.appendChild(sessionLine); head.appendChild(actions);

    const status = mk("div", "opt-status", "");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    const banners = mk("div", "opt-banners");
    const summary = mk("div", "opt-summary");
    const list = mk("div", "opt-list");
    const rejected = mk("div", "opt-rejected");
    [head, status, banners, summary, list, rejected].forEach((el) => rootEl.appendChild(el));
    container.appendChild(rootEl);

    // -- Rendu -----------------------------------------------------------------------------
    function banner(kind, title, text) {
      const el = mk("div", "opt-banner opt-banner-" + kind);
      el.appendChild(mk("strong", "opt-banner-title", title));
      if (text) el.appendChild(mk("span", "opt-banner-text", " " + text));
      return el;
    }

    function diffRow(kind, pattern, span, replacement) {
      const row = mk("div", "opt-diff-row opt-diff-" + kind);
      row.appendChild(mk("span", "opt-sign", kind === "del" ? "−" : "+"));
      const code = mk("code", "opt-diff-code");
      if (span) {
        code.appendChild(mk("span", "opt-ctx", pattern.slice(0, span.start)));
        if (kind === "del") code.appendChild(mk("del", "opt-del", pattern.slice(span.start, span.end)));
        else {
          const ins = mk("ins", "opt-ins" + (replacement === "" ? " opt-ins-empty" : ""), replacement === "" ? "∅" : replacement);
          if (replacement === "") ins.setAttribute("title", "supprimé");
          code.appendChild(ins);
        }
        code.appendChild(mk("span", "opt-ctx", pattern.slice(span.end)));
      } else {
        code.appendChild(mk(kind === "del" ? "del" : "ins", kind === "del" ? "opt-del" : "opt-ins", replacement));
      }
      row.appendChild(code);
      return row;
    }

    function buildCard(s, index) {
      const card = mk("article", "opt-card" + (s.isRedosFix ? " opt-card-redos" : ""));
      card.setAttribute("data-index", String(index));

      const top = mk("div", "opt-card-head");
      top.appendChild(mk("span", "opt-num", String(index + 1)));
      if (s.isRedosFix) {
        const ok = s.redosProof && s.redosProof.confirmed;
        top.appendChild(mk("span", "opt-badge opt-badge-redos", "ReDoS fix"));
        top.appendChild(mk("span", "opt-badge " + (ok ? "opt-badge-pass" : "opt-badge-warn"), ok ? "confirmé" : "non confirmé"));
      }
      top.appendChild(mk("span", "opt-rule", RULE_LABELS[s.ruleId] || s.ruleId));
      top.appendChild(mk("code", "opt-rule-id", s.ruleId));
      card.appendChild(top);

      const diff = mk("div", "opt-diff");
      diff.appendChild(diffRow("del", cfg.pattern, s.span, s.before));
      diff.appendChild(diffRow("ins", s.rewrittenPattern, s.span ? { start: s.span.start, end: s.span.start + s.afterText.length } : null, s.afterText));
      card.appendChild(diff);

      card.appendChild(mk("p", "opt-reason", s.reason));

      const facts = mk("div", "opt-facts");
      facts.appendChild(mk("span", "opt-fact opt-fact-equiv", "✅ Équivalent sur " + fmtInt(s.equivalence.samplesTested) + " chaînes"));
      const timing = formatTiming(s.redosProof);
      if (timing) facts.appendChild(mk("span", "opt-fact opt-fact-timing", "⏱ " + timing));
      const gain = s.gainMetrics ? formatSteps(s.gainMetrics.backtrackingSteps) : null;
      if (gain) {
        const g = mk("span", "opt-fact opt-fact-steps opt-steps-" + gain.kind, "📉 étapes : " + gain.text);
        const bs = s.gainMetrics.backtrackingSteps;
        g.setAttribute("title", "Étapes du traceur pédagogique (pas de V8) sur la chaîne témoin " + quote(bs.witness.length > 40 ? bs.witness.slice(0, 40) + "…" : bs.witness) + (bs.lowerBound ? " ; valeur tronquée à " + fmtInt(bs.maxSteps) + " (borne basse)" : ""));
        facts.appendChild(g);
      }
      card.appendChild(facts);

      const foot = mk("div", "opt-card-foot");
      const b = btn("opt-btn opt-btn-apply", "Appliquer", "Appliquer la suggestion " + (index + 1) + " : " + (RULE_LABELS[s.ruleId] || s.ruleId));
      b.addEventListener("click", () => applySuggestion(index));
      foot.appendChild(b);
      card.appendChild(foot);
      return card;
    }

    function renderSummary() {
      summary.textContent = "";
      const run = live.lastRun;
      if (!run) return;
      const ok = run.reason === "converged";
      const box = mk("div", "opt-banner opt-banner-" + (ok ? "pass" : "warn"));
      box.appendChild(mk("strong", "opt-banner-title", (ok ? "✔ " : "⚠ ") + (STOP_REASONS[run.reason] || run.reason)));
      box.appendChild(mk("span", "opt-banner-text", " — " + plural(run.iterations, "itération", "itérations") + " (" + plural(run.passes, "passe", "passes") + ")"));
      const chain = mk("div", "opt-chain");
      chain.appendChild(mk("code", "opt-chain-step", run.original));
      run.steps.forEach((st) => { chain.appendChild(mk("span", "opt-chain-arrow", " → ")); chain.appendChild(mk("code", "opt-chain-step", st.after)); });
      box.appendChild(chain);
      const gain = run.gainMetrics ? formatSteps(run.gainMetrics.backtrackingSteps) : null;
      if (gain) box.appendChild(mk("div", "opt-chain-gain", "Gain global : " + gain.text));
      summary.appendChild(box);
    }

    function renderRejected() {
      rejected.textContent = "";
      const items = live.result && live.result.rejected ? live.result.rejected : [];
      if (!items.length) return;
      const toggle = btn("opt-rejected-toggle", (live.rejectedOpen ? "▾ " : "▸ ") + plural(items.length, "suggestion rejetée", "suggestions rejetées") + " (non équivalente" + (items.length > 1 ? "s" : "") + ")");
      toggle.setAttribute("aria-expanded", live.rejectedOpen ? "true" : "false");
      toggle.addEventListener("click", () => { live.rejectedOpen = !live.rejectedOpen; renderRejected(); });
      rejected.appendChild(toggle);
      if (!live.rejectedOpen) return;
      items.forEach((r) => {
        const box = mk("div", "opt-rej");
        const h = mk("div", "opt-rej-head");
        h.appendChild(mk("span", "opt-rule", RULE_LABELS[r.ruleId] || r.ruleId));
        h.appendChild(mk("code", "opt-rej-pattern", r.before + " → " + (r.afterText === "" ? "∅" : r.afterText)));
        box.appendChild(h);
        if (r.counterExample) {
          const c = r.counterExample;
          box.appendChild(mk("p", "opt-rej-why", "Sur le texte " + quote(c.input) + " : l'original donne " + describeMatch(c.original) + ", la version réécrite donne " + describeMatch(c.rewritten) + "."));
          if (c.reason) box.appendChild(mk("p", "opt-rej-reason", c.reason + "."));
        } else if (r.error) {
          box.appendChild(mk("p", "opt-rej-why", r.error));
        }
        rejected.appendChild(box);
      });
    }

    function render() {
      if (live.destroyed) return;
      patternCode.textContent = cfg.pattern === "" ? "(vide)" : cfg.pattern;
      sessionLine.textContent = "Session : " + plural(session.applied, "application", "applications") + (session.applied > 0 ? " · original : " + session.original : "");

      const res = live.result;
      const hasSuggestions = !!(res && res.suggestions && res.suggestions.length);
      applyAllBtn.disabled = live.busy || live.loading || !hasSuggestions;
      resetBtn.disabled = live.busy || session.applied === 0;
      status.textContent = live.busy ? "⏳ Application en cours…" : live.loading ? "⏳ Analyse en cours…" : "";

      banners.textContent = "";
      if (live.error) banners.appendChild(banner("fail", "Analyse impossible :", live.error));
      if (res && res.parseErrors && res.parseErrors.length) {
        banners.appendChild(banner("fail", "Motif invalide :", res.parseErrors.map((e) => e.message + " (position " + e.start + ")").join(" ; ")));
      }
      if (live.notice) banners.appendChild(banner(live.notice.kind, live.notice.title, live.notice.text));

      renderSummary();

      list.textContent = "";
      if (res && !live.loading) {
        if (hasSuggestions) res.suggestions.forEach((s, i) => list.appendChild(buildCard(s, i)));
        else if (!(res.parseErrors && res.parseErrors.length)) {
          list.appendChild(banner("info", "Rien à optimiser", "Aucune réécriture vérifiée pour ce motif" + (res.rejectedCount ? " (" + plural(res.rejectedCount, "candidate rejetée", "candidates rejetées") + ")." : ".")));
        }
      }
      renderRejected();
    }

    // -- Calcul ------------------------------------------------------------------------------------
    async function runOptimize() {
      const token = ++live.token;
      live.loading = true; live.error = null;
      render();
      let res;
      try { res = await Optimizer.optimize(cfg.pattern, cfg.flags); }
      catch (e) {
        if (token !== live.token || live.destroyed) return;
        live.loading = false; live.result = null; live.error = e && e.message ? e.message : String(e);
        render();
        return;
      }
      if (token !== live.token || live.destroyed) return; // résultat périmé : un autre calcul a démarré
      live.result = res; live.loading = false;
      render();
    }

    function notifyHost(mode, extra) {
      if (!onApply) return;
      try { onApply(cfg.pattern, Object.assign({ mode, original: session.original, applied: session.applied, flags: cfg.flags }, extra)); }
      catch (e) { live.notice = { kind: "warn", title: "Le callback onApply a échoué :", text: e && e.message ? e.message : String(e) }; }
    }

    function verifyAgainstSession(candidate) {
      try { return verifyFn(session.original, candidate, cfg.flags); }
      catch (e) { return { equivalent: false, counterExample: null, error: "Vérification impossible : " + (e && e.message ? e.message : e) }; }
    }

    async function applySuggestion(index) {
      if (live.busy || live.loading || live.destroyed) return;
      const s = live.result && live.result.suggestions ? live.result.suggestions[index] : null;
      if (!s) return;
      live.busy = true; live.notice = null; live.lastRun = null;
      const eq = verifyAgainstSession(s.rewrittenPattern);
      if (!eq.equivalent) {
        const c = eq.counterExample;
        live.notice = { kind: "fail", title: "Réécriture refusée :", text: "elle ne se comporte pas comme le motif d'origine" + (c ? " (sur " + quote(c.input) + " : " + describeMatch(c.original) + " contre " + describeMatch(c.rewritten) + ")." : (eq.error ? " — " + eq.error : ".")) };
        live.busy = false;
        render();
        return;
      }
      const from = cfg.pattern;
      cfg.pattern = s.rewrittenPattern;
      session.applied += 1;
      session.history.push({ from, to: cfg.pattern, ruleId: s.ruleId });
      live.result = null; // les anciennes cartes ne correspondent plus au motif
      notifyHost("single", { ruleId: s.ruleId, isRedosFix: !!s.isRedosFix, from, to: cfg.pattern, equivalence: { comparedTo: "original", original: session.original, samplesTested: eq.samplesTested } });
      await runOptimize();
      live.busy = false;
      render();
    }

    async function applyAll() {
      if (live.busy || live.loading || live.destroyed) return;
      if (!live.result || !live.result.suggestions || !live.result.suggestions.length) return;
      live.busy = true; live.notice = null; live.lastRun = null;
      live.token += 1; // invalide tout calcul en cours
      render();
      const from = cfg.pattern;
      let run;
      try {
        run = await Optimizer.optimizeToFixpoint(from, cfg.flags, {
          maxIterations,
          verify: (o, candidate) => verifyAgainstSession(candidate), // toujours contre l'ORIGINAL de la session
        });
      } catch (e) {
        if (live.destroyed) return;
        live.busy = false; live.error = e && e.message ? e.message : String(e);
        render();
        return;
      }
      if (live.destroyed) return;
      if (cfg.pattern !== from) { // le motif a été modifié à la main pendant le calcul : ce résultat est périmé
        live.busy = false;
        render();
        return;
      }
      if (run.iterations > 0) {
        cfg.pattern = run.final;
        session.applied += run.iterations;
        run.steps.forEach((st) => session.history.push({ from: st.before, to: st.after, ruleId: st.ruleId }));
        live.lastRun = run;
        live.result = null;
        notifyHost("all", { iterations: run.iterations, passes: run.passes, reason: run.reason, steps: run.steps.map((st) => ({ ruleId: st.ruleId, before: st.before, after: st.after })), from, to: cfg.pattern });
        await runOptimize();
      } else {
        live.notice = { kind: "info", title: "Rien à appliquer :", text: STOP_REASONS[run.reason] || run.reason };
      }
      live.busy = false;
      render();
    }

    async function reset() {
      if (live.busy || live.destroyed || session.applied === 0) return;
      live.busy = true; live.notice = null; live.lastRun = null;
      const from = cfg.pattern;
      cfg.pattern = session.original;
      session.applied = 0; session.history = [];
      live.result = null;
      notifyHost("reset", { from, to: cfg.pattern });
      await runOptimize();
      live.busy = false;
      render();
    }

    // -- Modification manuelle du motif (depuis la page) ----------------------------------------------
    function schedule() {
      if (live.timer !== null) clearTimeout(live.timer);
      live.timer = setTimeout(() => { live.timer = null; runOptimize(); }, debounceMs);
    }

    /**
     * La page signale un motif. Identique au motif courant (écho d'un onApply) : sans effet.
     * Différent : modification manuelle -> nouvelle session, nouvel « original ».
     */
    function setPattern(pattern, o) {
      const options2 = o || {};
      const flags = typeof options2.flags === "string" ? options2.flags : cfg.flags;
      const p = String(pattern);
      if (p === cfg.pattern && flags === cfg.flags) return;
      cfg.pattern = p; cfg.flags = flags;
      session.original = p; session.applied = 0; session.history = [];
      live.lastRun = null; live.notice = null; live.result = null; live.loading = true; live.token += 1;
      render();
      if (options2.immediate) { if (live.timer !== null) { clearTimeout(live.timer); live.timer = null; } runOptimize(); }
      else schedule();
    }
    function setFlags(flags, o) { setPattern(cfg.pattern, Object.assign({}, o, { flags: String(flags) })); }
    function refresh() { if (live.timer !== null) { clearTimeout(live.timer); live.timer = null; } return runOptimize(); }

    function getState() {
      const res = live.result;
      return {
        pattern: cfg.pattern, flags: cfg.flags, original: session.original, applied: session.applied, history: session.history.slice(),
        suggestions: res && res.suggestions ? res.suggestions.length : 0, rejected: res && res.rejected ? res.rejected.length : 0,
        loading: live.loading, busy: live.busy, pending: live.timer !== null, lastRun: live.lastRun, error: live.error,
      };
    }

    function destroy() {
      live.destroyed = true;
      live.token += 1;
      if (live.timer !== null) { clearTimeout(live.timer); live.timer = null; }
      container.textContent = "";
    }

    applyAllBtn.addEventListener("click", applyAll);
    resetBtn.addEventListener("click", reset);

    render();
    runOptimize();

    return { root: rootEl, setPattern, setFlags, refresh, applySuggestion, applyAll, reset, getState, destroy };
  }

  return { createOptimizerPanel, formatSteps, formatTiming, RULE_LABELS, DEFAULT_DEBOUNCE_MS };
});