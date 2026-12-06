/**
 * ui/matches-panel.js — onglet « Matches » : texte surligné + tableau des correspondances.
 * L'exécution passe par le lanceur sécurisé (Worker jetable, délai maximal).
 *
 *   const p = createMatchesPanel({ container, runner });
 *   p.update({ pattern, flags, input, status, nativeError });   // appelé à chaque changement utile
 */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory(require("./panel-kit.js"));
  } else {
    root.RegexMatchesPanel = factory(root.RegexPanelKit);
  }
})(typeof window !== "undefined" ? window : globalThis, function (Kit) {
  "use strict";

  function createMatchesPanel(options) {
    const opts = options || {};
    const container = opts.container, runner = opts.runner;
    if (!container) throw new TypeError('createMatchesPanel : "container" est requis.');
    if (!runner || typeof runner.run !== "function") throw new TypeError('createMatchesPanel : "runner" (ui/safe-runner.js) est requis.');
    const doc = container.ownerDocument || document;
    const kit = Kit.createKit(doc);
    const maxRows = typeof opts.maxRows === "number" ? opts.maxRows : Kit.LIMITS.MAX_ROWS;
    const maxHighlights = typeof opts.maxHighlights === "number" ? opts.maxHighlights : Kit.LIMITS.MAX_HIGHLIGHTS;
    const { mk } = kit;

    container.textContent = "";
    const rootEl = mk("div", "mp-root");
    rootEl.setAttribute("aria-live", "polite");
    container.appendChild(rootEl);

    let token = 0, destroyed = false, status = "idle", matchCount = null;

    function setBody(nodes) { rootEl.textContent = ""; nodes.forEach((n) => rootEl.appendChild(n)); }

    function renderHighlighted(text, matches) {
      const box = mk("div", "hl-box");
      box.setAttribute("aria-label", "Texte avec les correspondances surlignées");
      if (!text) { box.appendChild(mk("span", "muted", "Le texte de test est vide.")); return box; }
      let pos = 0;
      matches.slice(0, maxHighlights).forEach((m, i) => {
        if (m.index < pos) return;
        if (m.index > pos) box.appendChild(mk("span", "hl-text", text.slice(pos, m.index)));
        if (m.match === "") {
          const e = mk("span", "hl-empty"); e.setAttribute("title", "Match vide à l'index " + m.index); box.appendChild(e);
        } else {
          const mark = mk("mark", "hl-" + (i % 2 ? "b" : "a"), m.match);
          mark.setAttribute("title", "Match n°" + (i + 1) + " (index " + m.index + ")");
          box.appendChild(mark);
        }
        pos = m.index + m.match.length;
      });
      if (pos < text.length) box.appendChild(mk("span", "hl-text", text.slice(pos)));
      return box;
    }

    function groupsCell(m) {
      const cell = mk("div", "groups-cell");
      if (!m.groups || !m.groups.length) { cell.appendChild(kit.muted("—")); return cell; }
      m.groups.forEach((g, i) => {
        const row = mk("div"); row.appendChild(mk("span", "g-idx", "$" + (i + 1))); row.appendChild(mk("span", "", " "));
        row.appendChild(g === undefined ? kit.muted("non capturé") : kit.code(g)); cell.appendChild(row);
      });
      return cell;
    }
    function namedCell(m) {
      const cell = mk("div", "groups-cell");
      const keys = m.namedGroups ? Object.keys(m.namedGroups) : [];
      if (!keys.length) { cell.appendChild(kit.muted("—")); return cell; }
      keys.forEach((k) => {
        const v = m.namedGroups[k], row = mk("div");
        row.appendChild(mk("span", "g-idx", k)); row.appendChild(mk("span", "", " "));
        row.appendChild(v === undefined ? kit.muted("non capturé") : kit.code(v)); cell.appendChild(row);
      });
      return cell;
    }

    function renderResult(s, matches) {
      const nodes = [kit.chip(kit.plural(matches.length, "match", "matchs"))];
      nodes.push(renderHighlighted(s.input, matches));
      if (matches.length > maxHighlights && s.input) nodes.push(kit.moreNote("Surlignage limité aux " + maxHighlights + " premiers matchs."));
      if (!matches.length) {
        nodes.push(kit.callout("info", "Aucun match", "Le motif ne correspond à aucune partie du texte. L'onglet « Tracer » montre où le moteur échoue."));
      } else {
        const rows = matches.slice(0, maxRows).map((m, i) => [String(i + 1), m.match === "" ? kit.muted("(vide)") : kit.code(m.match), String(m.index), groupsCell(m), namedCell(m)]);
        nodes.push(kit.table(["#", "Match", "Index", "Groupes", "Groupes nommés"], rows));
        if (matches.length > maxRows) nodes.push(kit.moreNote("Affichage limité aux " + maxRows + " premiers matchs sur " + matches.length + "."));
      }
      setBody(nodes);
    }

    function update(s) {
      if (destroyed) return;
      const st = s || {};
      const my = ++token;
      rootEl.setAttribute("aria-busy", "false");
      matchCount = null;
      if (!st.pattern) { status = "empty"; setBody([kit.callout("info", "Aucun motif", "Saisissez un motif pour voir les correspondances.")]); return; }
      if (st.nativeError) { status = "invalid"; setBody([kit.callout("fail", "Motif invalide", st.nativeError)]); return; }
      status = "busy";
      rootEl.setAttribute("aria-busy", "true");
      rootEl.classList.add("is-stale"); // l'ancien résultat reste affiché (atténué) jusqu'à l'arrivée du nouveau
      runner.run("runMatchAll", [st.pattern, st.flags || "", st.input || ""]).then((res) => {
        if (my !== token || destroyed) return; // résultat périmé
        rootEl.setAttribute("aria-busy", "false");
        rootEl.classList.remove("is-stale");
        if (res.timedOut) { status = "timeout"; setBody([kit.callout("warn", "Exécution interrompue", "Le moteur natif a dépassé le délai sur ce texte : ce motif est probablement catastrophique (ReDoS). L'onglet « ReDoS » en donne la preuve chronométrée.")]); return; }
        if (res.workerUnavailable) { status = "unavailable"; setBody([kit.callout("fail", "Exécution impossible", res.error)]); return; }
        if (res.error || !res.result || res.result.error) { status = "error"; setBody([kit.callout("fail", "Erreur", res.error || (res.result && res.result.error) || "Réponse vide du moteur.")]); return; }
        if (!Array.isArray(res.result.matches)) { status = "error"; setBody([kit.callout("fail", "Réponse inattendue", "Le moteur d'exécution a renvoyé un résultat de forme inconnue.")]); return; }
        status = "ok"; matchCount = res.result.matches.length;
        renderResult(st, res.result.matches);
      }).catch((err) => {
        if (my !== token || destroyed) return;
        status = "error"; rootEl.setAttribute("aria-busy", "false"); rootEl.classList.remove("is-stale");
        setBody([kit.callout("fail", "Erreur interne", String((err && err.message) || err))]);
      });
    }

    function destroy() { destroyed = true; token += 1; container.textContent = ""; }
    return { update, destroy, getState: () => ({ status, matchCount }), root: rootEl };
  }

  return { createMatchesPanel };
});