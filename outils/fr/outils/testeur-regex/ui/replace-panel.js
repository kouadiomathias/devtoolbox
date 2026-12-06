/**
 * ui/replace-panel.js — onglet « Replace » : remplacement (avec détail) puis découpe (split).
 *
 *   const p = createReplacePanel({ container, runner, replacement, forceGlobal, onChange });
 *   p.update({ pattern, flags, input, status, nativeError });
 *   onChange({ replacement, forceGlobal }) est appelé quand l'utilisateur modifie ces deux réglages.
 */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory(require("./panel-kit.js"));
  } else {
    root.RegexReplacePanel = factory(root.RegexPanelKit);
  }
})(typeof window !== "undefined" ? window : globalThis, function (Kit) {
  "use strict";

  function createReplacePanel(options) {
    const opts = options || {};
    const container = opts.container, runner = opts.runner;
    if (!container) throw new TypeError('createReplacePanel : "container" est requis.');
    if (!runner || typeof runner.run !== "function") throw new TypeError('createReplacePanel : "runner" (ui/safe-runner.js) est requis.');
    const doc = container.ownerDocument || document;
    const kit = Kit.createKit(doc), { mk } = kit;
    const maxRows = typeof opts.maxRows === "number" ? opts.maxRows : Kit.LIMITS.MAX_ROWS;
    const debounceMs = typeof opts.debounceMs === "number" ? opts.debounceMs : 150;
    const onChange = typeof opts.onChange === "function" ? opts.onChange : null;

    container.textContent = "";
    const rootEl = mk("div", "rp-root");

    // -- Réglages --------------------------------------------------------------------------------
    const controls = mk("div", "rp-controls");
    const field = mk("div", "rp-field");
    const label = mk("label", "", "Remplacement");
    label.setAttribute("for", "rp-replacement");
    const input = mk("input", "rp-input");
    input.setAttribute("id", "rp-replacement"); input.setAttribute("type", "text");
    input.setAttribute("spellcheck", "false"); input.setAttribute("autocomplete", "off");
    input.setAttribute("aria-describedby", "rp-help");
    input.value = typeof opts.replacement === "string" ? opts.replacement : "";
    field.appendChild(label); field.appendChild(input);
    const help = mk("p", "rp-help", "Références : $1, $2… (groupes), $<nom> (groupe nommé), $& (match entier), $` et $' (avant / après), $$ (un dollar).");
    help.setAttribute("id", "rp-help");
    const checkWrap = mk("label", "rp-check");
    const check = mk("input", "rp-force");
    check.setAttribute("type", "checkbox"); check.checked = opts.forceGlobal !== false;
    checkWrap.appendChild(check); checkWrap.appendChild(mk("span", "", " Remplacer toutes les occurrences (force le flag g)"));
    controls.appendChild(field); controls.appendChild(help); controls.appendChild(checkWrap);

    const replaceBox = mk("div", "rp-replace"); replaceBox.setAttribute("aria-live", "polite");
    const splitHead = mk("h3", "rp-split-title", "Découpe (split)");
    const splitBox = mk("div", "rp-split"); splitBox.setAttribute("aria-live", "polite");
    [controls, replaceBox, splitHead, splitBox].forEach((n) => rootEl.appendChild(n));
    container.appendChild(rootEl);

    let ctx = null, tokenR = 0, tokenS = 0, destroyed = false, timer = null, status = "idle", replacementCount = null, partCount = null;

    function setBody(box, nodes) { box.textContent = ""; nodes.forEach((n) => box.appendChild(n)); }
    function fail(box, res, valid) {
      if (res.timedOut) { setBody(box, [kit.callout("warn", "Exécution interrompue", "Le moteur natif a dépassé le délai sur ce texte : ce motif est probablement catastrophique (ReDoS). L'onglet « ReDoS » en donne la preuve chronométrée.")]); return "timeout"; }
      if (res.workerUnavailable) { setBody(box, [kit.callout("fail", "Exécution impossible", res.error)]); return "unavailable"; }
      if (res.error || !res.result || res.result.error) { setBody(box, [kit.callout("fail", "Erreur", res.error || (res.result && res.result.error) || "Réponse vide du moteur.")]); return "error"; }
      if (valid && !valid(res.result)) { setBody(box, [kit.callout("fail", "Réponse inattendue", "Le moteur d'exécution a renvoyé un résultat de forme inconnue.")]); return "error"; }
      return null;
    }

    function runReplace() {
      const my = ++tokenR;
      if (!ctx || !ctx.pattern) { status = "empty"; setBody(replaceBox, [kit.callout("info", "Aucun motif", "Saisissez un motif pour voir le remplacement.")]); return; }
      if (ctx.nativeError) { status = "invalid"; setBody(replaceBox, [kit.callout("fail", "Motif invalide", ctx.nativeError)]); return; }
      status = "busy"; replaceBox.setAttribute("aria-busy", "true");
      runner.run("runReplace", [ctx.pattern, ctx.flags || "", ctx.input || "", input.value, { forceGlobal: check.checked }]).then((res) => {
        if (my !== tokenR || destroyed) return;
        replaceBox.setAttribute("aria-busy", "false");
        const f = fail(replaceBox, res, (r) => Array.isArray(r.replacements) && typeof r.output === "string"); if (f) { status = f; replacementCount = null; return; }
        const r = res.result, n = r.replacements.length;
        status = "ok"; replacementCount = n;
        const box = mk("div", "response-box");
        box.appendChild(mk("div", "response-status-bar " + (n ? "status-2xx" : "status-4xx"), kit.plural(n, "remplacement", "remplacements")));
        const pre = mk("pre"); pre.appendChild(mk("code", "", r.output)); box.appendChild(pre);
        const nodes = [box];
        if (n) {
          nodes.push(kit.table(["#", "Index", "Texte remplacé", "Remplacé par"], r.replacements.slice(0, maxRows).map((x, i) => [String(i + 1), String(x.index), x.matched === "" ? kit.muted("(vide)") : kit.code(x.matched), x.replacement === "" ? kit.muted("(vide)") : kit.code(x.replacement)])));
          if (n > maxRows) nodes.push(kit.moreNote("Affichage limité aux " + maxRows + " premiers remplacements sur " + n + "."));
        }
        setBody(replaceBox, nodes);
      }).catch((err) => {
        if (my !== tokenR || destroyed) return;
        status = "error"; replaceBox.setAttribute("aria-busy", "false");
        setBody(replaceBox, [kit.callout("fail", "Erreur interne", String((err && err.message) || err))]);
      });
    }

    function runSplit() {
      const my = ++tokenS;
      if (!ctx || !ctx.pattern) { setBody(splitBox, [kit.callout("info", "Aucun motif", "Saisissez un motif pour voir la découpe.")]); return; }
      if (ctx.nativeError) { setBody(splitBox, [kit.callout("fail", "Motif invalide", ctx.nativeError)]); return; }
      splitBox.setAttribute("aria-busy", "true");
      runner.run("runSplit", [ctx.pattern, ctx.flags || "", ctx.input || ""]).then((res) => {
        if (my !== tokenS || destroyed) return;
        splitBox.setAttribute("aria-busy", "false");
        const f = fail(splitBox, res, (r) => Array.isArray(r.parts)); if (f) { partCount = null; return; }
        const parts = res.result.parts; partCount = parts.length;
        const nodes = [kit.chip(kit.plural(parts.length, "partie", "parties"))];
        nodes.push(kit.table(["#", "Valeur"], parts.slice(0, maxRows).map((p, i) => [String(i + 1), p === undefined ? kit.muted("non capturé") : p === "" ? kit.muted("(chaîne vide)") : kit.code(p)])));
        if (parts.length > maxRows) nodes.push(kit.moreNote("Affichage limité aux " + maxRows + " premières parties sur " + parts.length + "."));
        setBody(splitBox, nodes);
      }).catch((err) => {
        if (my !== tokenS || destroyed) return;
        splitBox.setAttribute("aria-busy", "false");
        setBody(splitBox, [kit.callout("fail", "Erreur interne", String((err && err.message) || err))]);
      });
    }

    function emitChange() { if (onChange) onChange({ replacement: input.value, forceGlobal: check.checked }); }
    input.addEventListener("input", () => { emitChange(); if (timer !== null) clearTimeout(timer); timer = setTimeout(() => { timer = null; runReplace(); }, debounceMs); });
    check.addEventListener("change", () => { emitChange(); runReplace(); });

    function update(s) { if (destroyed) return; ctx = Object.assign({}, s); runReplace(); runSplit(); }
    function setReplacement(v) { const next = String(v === undefined || v === null ? "" : v); if (input.value !== next) { input.value = next; if (ctx) runReplace(); } }
    function setForceGlobal(v) { const next = !!v; if (check.checked !== next) { check.checked = next; if (ctx) runReplace(); } }
    function destroy() { destroyed = true; tokenR += 1; tokenS += 1; if (timer !== null) { clearTimeout(timer); timer = null; } container.textContent = ""; }

    return { update, setReplacement, setForceGlobal, destroy, getState: () => ({ status, replacementCount, partCount, replacement: input.value, forceGlobal: check.checked }), root: rootEl, elements: { input, check } };
  }

  return { createReplacePanel };
});