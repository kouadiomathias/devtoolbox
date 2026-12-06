/**
 * ui/panel-kit.js — petits outils communs aux panneaux de l'application.
 * Tout le DOM est construit avec createElement + textContent : jamais d'innerHTML, donc un motif ou un
 * texte de test contenant du HTML ne peut rien injecter.
 */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory();
  } else {
    root.RegexPanelKit = factory();
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  const LIMITS = { MAX_ROWS: 200, MAX_HIGHLIGHTS: 2000 };

  /** Rend visibles les retours à la ligne, tabulations et retours chariot. */
  function vis(s) { return String(s).replace(/\n/g, "↵").replace(/\t/g, "⇥").replace(/\r/g, "␍"); }

  function createKit(doc) {
    function mk(tag, classes, text) {
      const e = doc.createElement(tag);
      if (classes) classes.split(" ").forEach((c) => { if (c) e.classList.add(c); });
      if (text !== undefined) e.textContent = text;
      return e;
    }
    function code(text) { return mk("code", "", vis(text)); }
    function muted(text) { return mk("em", "muted", text); }
    function callout(kind, title, message) {
      const box = mk("div", "callout callout-" + kind);
      box.appendChild(mk("h3", "", title));
      box.appendChild(mk("p", "callout-text", message));
      return box;
    }
    function chip(text) { const w = mk("div", "trace-summary"); w.appendChild(mk("div", "chip", text)); return w; }
    function moreNote(text) { return mk("p", "more-note", text); }
    function plural(n, one, many) { return n + " " + (n > 1 ? many : one); }

    /** cells : tableau de lignes ; chaque cellule est une chaîne (texte) ou un nœud DOM. */
    function table(headers, rows) {
      const wrap = mk("div", "table-wrap");
      const t = mk("table", "data-table");
      const head = mk("thead"), hr = mk("tr");
      headers.forEach((h) => hr.appendChild(mk("th", "", h)));
      head.appendChild(hr); t.appendChild(head);
      const body = mk("tbody");
      rows.forEach((cells) => {
        const tr = mk("tr");
        cells.forEach((c) => { const td = mk("td"); if (c && typeof c === "object") td.appendChild(c); else td.textContent = String(c); tr.appendChild(td); });
        body.appendChild(tr);
      });
      t.appendChild(body); wrap.appendChild(t);
      return wrap;
    }
    return { mk, code, muted, callout, chip, moreNote, plural, table };
  }

  return { createKit, vis, LIMITS };
});