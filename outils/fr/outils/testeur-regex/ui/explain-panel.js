/**
 * ui/explain-panel.js — onglet « Explanation » : le motif expliqué en arbre.
 *
 *   const p = createExplainPanel({ container });
 *   p.update({ pattern, flags, ast, parseErrors, findings });
 *     findings : résultats de l'analyse ReDoS si l'onglet ReDoS les a déjà calculés (sinon []) ;
 *     l'explication n'attend jamais l'analyse chronométrée : seule une alerte STRUCTURELLE (sans Worker)
 *     est ajoutée quand un motif suspect est repéré.
 *
 * Accessibilité : arbre ARIA (role=tree / treeitem), navigation au clavier (↑ ↓ Début Fin) avec
 * tabindex itinérant (un seul arrêt de tabulation), le morceau de motif concerné est surligné au
 * survol ET au focus.
 */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory(require("./panel-kit.js"), require("../engine/explainer.js"), require("../engine/analyzer.js"));
  } else {
    root.RegexExplainPanel = factory(root.RegexPanelKit, root.RegexExplainer, root.RegexAnalyzer);
  }
})(typeof window !== "undefined" ? window : globalThis, function (Kit, ExplainerMod, AnalyzerMod) {
  "use strict";

  function createExplainPanel(options) {
    const opts = options || {};
    const container = opts.container;
    if (!container) throw new TypeError('createExplainPanel : "container" est requis.');
    const explain = opts.explain || (ExplainerMod && ExplainerMod.explain);
    const findCandidates = opts.findCandidates || (AnalyzerMod && AnalyzerMod.findStructuralCandidates);
    if (typeof explain !== "function") throw new TypeError("createExplainPanel : le moteur d'explication (engine/explainer.js) est introuvable.");
    const doc = container.ownerDocument || document;
    const kit = Kit.createKit(doc), { mk } = kit;

    container.textContent = "";
    const rootEl = mk("div", "ep-root");
    const patternBox = mk("div", "ep-pattern");
    patternBox.setAttribute("aria-label", "Motif");
    const body = mk("div", "ep-body");
    rootEl.appendChild(patternBox); rootEl.appendChild(body);
    container.appendChild(rootEl);

    let ctx = { pattern: "", flags: "" }, items = [], current = 0, destroyed = false, state = "idle";

    function renderPattern(from, to) {
      patternBox.textContent = "";
      const p = ctx.pattern || "";
      patternBox.appendChild(mk("span", "ep-slash", "/"));
      if (from === undefined || to === undefined || to <= from) patternBox.appendChild(mk("span", "ep-src", p));
      else {
        patternBox.appendChild(mk("span", "ep-src", p.slice(0, from)));
        patternBox.appendChild(mk("mark", "hl", p.slice(from, to)));
        patternBox.appendChild(mk("span", "ep-src", p.slice(to)));
      }
      patternBox.appendChild(mk("span", "ep-slash", "/"));
      patternBox.appendChild(mk("span", "flags", ctx.flags || ""));
    }

    function focusItem(index, doFocus) {
      if (!items.length) return;
      current = Math.max(0, Math.min(items.length - 1, index));
      items.forEach((it, i) => it.el.setAttribute("tabindex", i === current ? "0" : "-1"));
      if (doFocus && typeof items[current].el.focus === "function") items[current].el.focus();
    }

    function buildNode(node, level) {
      const li = mk("li"); li.setAttribute("role", "none");
      const danger = node.danger;
      const el = mk("div", "explain-node" + (danger ? " danger" : ""));
      el.setAttribute("role", "treeitem");
      el.setAttribute("aria-level", String(level));
      el.setAttribute("tabindex", "-1");
      el.setAttribute("data-start", String(node.start)); el.setAttribute("data-end", String(node.end));
      el.setAttribute("aria-label", node.label + (danger ? " — danger : " + (danger.verdict || "suspect") : ""));
      el.appendChild(mk("span", "explain-label", node.label));
      if (danger) el.appendChild(mk("span", "danger-tag", "⚠️ " + (danger.verdict || "suspect")));
      if (node.detail) el.appendChild(mk("div", "detail", node.detail));
      if (danger) el.appendChild(mk("div", "detail danger-detail", danger.proof || danger.description || ""));
      const idx = items.length;
      items.push({ el, node });
      const show = () => renderPattern(node.start, node.end), hide = () => renderPattern();
      el.addEventListener("mouseenter", show); el.addEventListener("mouseleave", hide);
      // Le nœud qui reçoit le focus (clic compris) devient le point d'arrêt de tabulation.
      el.addEventListener("focus", () => { focusItem(idx, false); show(); });
      el.addEventListener("blur", hide);
      li.appendChild(el);
      const kids = (node.children || []).filter(Boolean);
      if (kids.length) {
        const ul = mk("ul"); ul.setAttribute("role", "group");
        kids.forEach((k) => ul.appendChild(buildNode(k, level + 1)));
        li.appendChild(ul);
      }
      return li;
    }

    function render() {
      if (destroyed) return;
      items = []; current = 0;
      body.textContent = "";
      renderPattern();
      if (!ctx.pattern) { state = "empty"; body.appendChild(kit.callout("info", "Aucun motif", "Saisissez un motif pour obtenir son explication.")); return; }
      const errors = ctx.parseErrors || [];
      if (errors.length || !ctx.ast) {
        state = "unavailable";
        const msg = errors.length ? errors.map((e) => e.message + " (position " + e.start + ")").join(" ; ") : "analyse impossible";
        body.appendChild(kit.callout("warn", "Explication indisponible", "Le moteur d'explication ne sait pas lire ce motif : " + msg + ". L'exécution (onglets Matches et Replace) reste fiable."));
        return;
      }
      const findings = ctx.findings || [];
      let tree;
      try { tree = explain(ctx.ast, findings); }
      catch (e) { state = "error"; body.appendChild(kit.callout("fail", "Erreur", "L'explication a échoué : " + ((e && e.message) || e))); return; }
      state = "ok";
      if (!findings.length && typeof findCandidates === "function") {
        let n = 0; try { n = findCandidates(ctx.ast).length; } catch (e) { n = 0; }
        if (n > 0) body.appendChild(kit.callout("warn", "Structure suspecte", "Ce motif contient " + kit.plural(n, "structure", "structures") + " connue(s) pour provoquer un backtracking catastrophique. L'onglet « ReDoS » en donne la preuve chronométrée."));
      }
      const ul = mk("ul", "explain-tree"); ul.setAttribute("role", "tree"); ul.setAttribute("aria-label", "Explication du motif");
      const li = buildNode(tree, 1);
      ul.appendChild(li);
      ul.addEventListener("keydown", (ev) => {
        const k = ev && ev.key;
        let next = null;
        if (k === "ArrowDown") next = current + 1; else if (k === "ArrowUp") next = current - 1; else if (k === "Home") next = 0; else if (k === "End") next = items.length - 1;
        if (next === null) return;
        if (ev.preventDefault) ev.preventDefault();
        focusItem(next, true);
      });
      body.appendChild(ul);
      focusItem(0, false);
    }

    function update(s) { if (destroyed) return; ctx = Object.assign({ pattern: "", flags: "" }, s); render(); }
    function destroy() { destroyed = true; container.textContent = ""; }
    return { update, destroy, getState: () => ({ state, nodeCount: items.length, current }), root: rootEl };
  }

  return { createExplainPanel };
});