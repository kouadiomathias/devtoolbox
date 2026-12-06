/**
 * ui/regex-highlighter.js
 * Coloriage syntaxique d'un motif regex : motif -> segments { text, cls, err }.
 * Logique PURE (aucun DOM) : la concaténation des segments redonne TOUJOURS le motif, caractère
 * pour caractère, ce qui garantit que la couche colorée de l'éditeur reste alignée avec la saisie.
 *
 * Classes (préfixées « rx- » par l'éditeur) :
 *   lit | dot | anchor | alt | quant | class | escape | backref | error | g0..g3 (groupes, par profondeur)
 * err = true : segment souligné (erreur de syntaxe signalée par l'analyseur).
 */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory(require("../engine/tokenizer.js"));
  } else {
    root.RegexHighlighter = factory(root.RegexTokenizer);
  }
})(typeof window !== "undefined" ? window : globalThis, function (TokenizerMod) {
  "use strict";

  const GROUP_COLORS = 4;

  /** Ramène chaque erreur à un intervalle [start, end) non vide et borné par le motif. */
  function normalizeErrors(errors, length) {
    const out = [];
    (errors || []).forEach((e) => {
      if (!e || typeof e.start !== "number" || length === 0) return;
      let start = Math.max(0, Math.min(e.start, length)), end = Math.max(start, Math.min(typeof e.end === "number" ? e.end : start, length));
      if (end <= start) { // erreur « de position » (ex : classe non fermée en fin de motif) : on souligne le caractère voisin
        if (start >= length) start = length - 1;
        end = start + 1;
      }
      out.push([start, end]);
    });
    return out;
  }

  /**
   * @param {string} pattern
   * @param {Array<{start:number,end:number}>} [errors] erreurs de l'analyseur (positions dans le motif)
   * @returns {Array<{ text: string, cls: string, err: boolean }>}
   */
  function highlight(pattern, errors) {
    const text = typeof pattern === "string" ? pattern : "";
    if (text === "") return [];
    const { tokens } = TokenizerMod.tokenize(text);
    const T = TokenizerMod.TokenType;

    const raw = [];
    let depth = 0, inClass = false, pos = 0;
    const push = (start, end, cls) => { if (end > start) raw.push({ start, end, cls }); };

    for (const t of tokens) {
      if (t.start > pos) push(pos, t.start, "lit"); // sécurité : ne devrait jamais arriver
      let cls;
      switch (t.type) {
        case T.GROUP_OPEN: cls = "g" + (depth % GROUP_COLORS); depth += 1; break;
        case T.GROUP_CLOSE:
          if (depth === 0) cls = "error"; // parenthèse fermante sans ouverture
          else { depth -= 1; cls = "g" + (depth % GROUP_COLORS); }
          break;
        case T.QUANTIFIER: cls = "quant"; break;
        case T.ALTERNATION: cls = "alt"; break;
        case T.ANCHOR_START: case T.ANCHOR_END: case T.ESCAPE_BOUNDARY: cls = "anchor"; break;
        case T.DOT: cls = "dot"; break;
        case T.BACKREF_NUM: case T.BACKREF_NAMED: cls = "backref"; break;
        case T.CLASS_OPEN: inClass = true; cls = "class"; break;
        case T.CLASS_CLOSE: inClass = false; cls = "class"; break;
        case T.CLASS_RANGE: cls = "class"; break;
        case T.LITERAL: cls = inClass ? "class" : "lit"; break;
        case T.ERROR: cls = "error"; break;
        default: cls = "escape"; // ESCAPE_CLASS, ESCAPE_CHAR, ESCAPE_HEX, ESCAPE_UNICODE_PROP, ESCAPE_CONTROL, ESCAPE_LITERAL
      }
      push(t.start, t.end, cls);
      pos = Math.max(pos, t.end);
    }
    if (pos < text.length) push(pos, text.length, "lit");

    // Découpe aux bornes des erreurs.
    const errs = normalizeErrors(errors, text.length);
    const pieces = [];
    raw.forEach((seg) => {
      const cuts = new Set([seg.start, seg.end]);
      errs.forEach(([a, b]) => { if (a > seg.start && a < seg.end) cuts.add(a); if (b > seg.start && b < seg.end) cuts.add(b); });
      const sorted = Array.from(cuts).sort((x, y) => x - y);
      for (let i = 0; i + 1 < sorted.length; i++) {
        const s = sorted[i], e = sorted[i + 1];
        pieces.push({ start: s, end: e, cls: seg.cls, err: errs.some(([a, b]) => s >= a && e <= b) });
      }
    });

    // Fusion des voisins identiques (moins de nœuds DOM).
    const merged = [];
    pieces.forEach((p) => {
      const last = merged[merged.length - 1];
      if (last && last.cls === p.cls && last.err === p.err && last.end === p.start && !/^g\d$/.test(p.cls)) last.end = p.end;
      else merged.push({ start: p.start, end: p.end, cls: p.cls, err: p.err });
    });
    return merged.map((s) => ({ text: text.slice(s.start, s.end), cls: s.cls, err: s.err }));
  }

  return { highlight, normalizeErrors, GROUP_COLORS };
});