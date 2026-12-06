/**
 * ui/redos-panel.js — onglet « ReDoS » : analyse du risque de backtracking catastrophique,
 * avec mesures chronométrées (Worker) quand une structure suspecte est trouvée.
 *
 *   const p = createRedosPanel({ container, onResult });
 *   p.update({ pattern, flags, nativeError });
 *   onResult({ key, pattern, flags, findings, parseErrors }) : appelé à chaque résultat affiché
 *   (nouveau ou tiré du cache) ; l'application le dépose dans l'état partagé pour l'onglet Explanation.
 */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory(require("./panel-kit.js"), require("../engine/analyzer.js"));
  } else {
    root.RegexRedosPanel = factory(root.RegexPanelKit, root.RegexAnalyzer);
  }
})(typeof window !== "undefined" ? window : globalThis, function (Kit, AnalyzerMod) {
  "use strict";

  const VERDICTS = {
    "confirmed-catastrophic": { text: "Confirmé catastrophique", cls: "badge-fail" },
    "confirmed-polynomial": { text: "Confirmé polynomial", cls: "badge-fail" },
  };

  function createRedosPanel(options) {
    const opts = options || {};
    const container = opts.container;
    if (!container) throw new TypeError('createRedosPanel : "container" est requis.');
    const analyze = opts.analyze || (AnalyzerMod && AnalyzerMod.analyzeRedos);
    if (typeof analyze !== "function") throw new TypeError("createRedosPanel : le moteur d'analyse (engine/analyzer.js) est introuvable.");
    const onResult = typeof opts.onResult === "function" ? opts.onResult : null;
    const cacheSize = typeof opts.cacheSize === "number" ? opts.cacheSize : 20;
    const doc = container.ownerDocument || document;
    const kit = Kit.createKit(doc), { mk } = kit;

    container.textContent = "";
    const rootEl = mk("div", "rd-root");
    rootEl.setAttribute("aria-live", "polite");
    container.appendChild(rootEl);

    const cache = new Map(); // clé -> résultat d'analyse
    let token = 0, destroyed = false, state = "idle", lastKey = null;

    function setBody(nodes) { rootEl.textContent = ""; nodes.forEach((n) => rootEl.appendChild(n)); }
    function remember(key, r) { cache.set(key, r); if (cache.size > cacheSize) cache.delete(cache.keys().next().value); }

    function renderFindings(r) {
      if (r.parseErrors && r.parseErrors.length) {
        state = "unavailable";
        setBody([kit.callout("warn", "Analyse indisponible", "Le moteur d'analyse ne sait pas lire ce motif : " + r.parseErrors.map((e) => e.message).join(" ; "))]);
        return;
      }
      if (!r.findings.length) {
        state = "safe";
        setBody([kit.callout("pass", "Aucun danger détecté", "Aucune structure connue de backtracking catastrophique dans ce motif.")]);
        return;
      }
      state = "findings";
      setBody(r.findings.map((f) => {
        const v = VERDICTS[f.verification && f.verification.verdict] || { text: "Suspect, non confirmé", cls: "badge-warn" };
        const card = mk("div", "finding-card");
        const head = mk("div"); head.appendChild(mk("span", "badge " + v.cls, v.text)); card.appendChild(head);
        card.appendChild(mk("p", "finding-desc", f.description));
        card.appendChild(mk("div", "proof-line", "Preuve : " + (f.verification ? f.verification.proof : "—")));
        const meas = ((f.verification && f.verification.measurements) || []).map((m) => m.length + " car. = " + (m.timedOut ? "TIMEOUT" : m.elapsedMs.toFixed(2) + " ms")).join(", ");
        card.appendChild(mk("div", "proof-line", "Mesures : " + (meas || "—")));
        return card;
      }));
    }

    function emit(key, ctx, r) { if (onResult) { try { onResult({ key, pattern: ctx.pattern, flags: ctx.flags || "", findings: r.findings || [], parseErrors: r.parseErrors || [] }); } catch (e) { /* un abonné défaillant ne doit rien casser */ } } }

    function update(s) {
      if (destroyed) return;
      const ctx = s || {};
      const my = ++token;
      rootEl.setAttribute("aria-busy", "false");
      if (!ctx.pattern) { state = "empty"; lastKey = null; setBody([kit.callout("info", "Aucun motif", "Saisissez un motif pour analyser son risque ReDoS.")]); return; }
      if (ctx.nativeError) { state = "invalid"; lastKey = null; setBody([kit.callout("fail", "Motif invalide", ctx.nativeError)]); return; }
      const key = ctx.pattern + "\u0000" + (ctx.flags || "");
      lastKey = key;
      if (cache.has(key)) { const r = cache.get(key); renderFindings(r); emit(key, ctx, r); return; }
      state = "busy";
      rootEl.setAttribute("aria-busy", "true");
      setBody([mk("p", "loading-note", "⏳ Mesures chronométrées en cours (jusqu'à ~2 s)…")]);
      Promise.resolve().then(() => analyze(ctx.pattern, ctx.flags || "")).then((r) => {
        if (my !== token || destroyed) return; // périmé : un autre motif a été demandé entre-temps
        rootEl.setAttribute("aria-busy", "false");
        remember(key, r);
        renderFindings(r);
        emit(key, ctx, r);
      }).catch((err) => {
        if (my !== token || destroyed) return;
        rootEl.setAttribute("aria-busy", "false");
        state = "error";
        setBody([kit.callout("fail", "Mesures indisponibles", String((err && err.message) || err) + " — les mesures chronométrées utilisent un Worker : l'outil doit être servi en http(s).")]);
      });
    }

    function destroy() { destroyed = true; token += 1; cache.clear(); container.textContent = ""; }
    return { update, destroy, getState: () => ({ state, key: lastKey, cached: cache.size }), root: rootEl };
  }

  return { createRedosPanel, VERDICTS };
});