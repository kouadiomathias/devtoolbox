/**
 * ui/regex-editor.js
 * Éditeur de motif avec coloration : une VRAIE zone de texte (caret, sélection, saisie composée,
 * lecteurs d'écran : tout est natif) posée sur une couche colorée qui reproduit le même texte.
 *
 * Alignement : la couche et la zone de texte partagent exactement les mêmes règles de police et
 * de retour à la ligne (voir ui/regex-editor.css, règle commune « .rx-text »), et le texte de la
 * couche est TOUJOURS identique à la valeur saisie (+ un caractère invisible final, pour qu'un
 * retour à la ligne terminal prenne sa place).
 *
 * Mode simple : la case « éditeur simple » masque la couche (zone de texte ordinaire) si
 * l'alignement dérapait sur un navigateur donné.
 */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory(require("./regex-highlighter.js"));
  } else {
    root.RegexEditor = factory(root.RegexHighlighter);
  }
})(typeof window !== "undefined" ? window : globalThis, function (HighlighterMod) {
  "use strict";

  const SENTINEL = "\u200b";
  const MIN_ROWS = 2, MAX_ROWS = 8;

  function countLines(s) { return s === "" ? 1 : s.split("\n").length; }

  /**
   * @param {{ container: HTMLElement, value?: string, label?: string, placeholder?: string, simple?: boolean,
   *   describedBy?: string, onChange?: Function }} options
   */
  function createEditor(options) {
    const opts = options || {};
    const container = opts.container;
    if (!container) throw new TypeError('createEditor : "container" est requis.');
    const doc = container.ownerDocument || (typeof document !== "undefined" ? document : null);
    if (!doc) throw new Error("createEditor : aucun document disponible.");
    const onChange = typeof opts.onChange === "function" ? opts.onChange : null;

    function mk(tag, classes, text) {
      const e = doc.createElement(tag);
      if (classes) classes.split(" ").forEach((c) => { if (c) e.classList.add(c); });
      if (text !== undefined) e.textContent = text;
      return e;
    }

    container.textContent = "";
    const wrap = mk("div", "rx-editor");
    const overlay = mk("pre", "rx-overlay rx-text");
    overlay.setAttribute("aria-hidden", "true");
    const textarea = mk("textarea", "rx-input rx-text");
    textarea.setAttribute("rows", String(MIN_ROWS));
    textarea.setAttribute("spellcheck", "false");
    textarea.setAttribute("autocomplete", "off");
    textarea.setAttribute("autocapitalize", "off");
    textarea.setAttribute("autocorrect", "off");
    textarea.setAttribute("aria-label", opts.label || "Motif");
    if (opts.placeholder) textarea.setAttribute("placeholder", opts.placeholder);
    if (opts.describedBy) textarea.setAttribute("aria-describedby", opts.describedBy);
    textarea.value = typeof opts.value === "string" ? opts.value : "";
    wrap.appendChild(overlay);
    wrap.appendChild(textarea);
    container.appendChild(wrap);

    let errors = [];
    let simple = false;
    let segments = [];
    let destroyed = false;

    function renderOverlay() {
      if (destroyed) return;
      segments = HighlighterMod.highlight(textarea.value, errors);
      overlay.textContent = "";
      segments.forEach((seg) => {
        overlay.appendChild(mk("span", "rx-" + seg.cls + (seg.err ? " rx-err" : ""), seg.text));
      });
      overlay.appendChild(mk("span", "rx-end", SENTINEL));
      const rows = Math.min(MAX_ROWS, Math.max(MIN_ROWS, countLines(textarea.value)));
      textarea.setAttribute("rows", String(rows));
      textarea.setAttribute("aria-invalid", errors.length ? "true" : "false");
    }

    function syncScroll() { overlay.scrollTop = textarea.scrollTop || 0; overlay.scrollLeft = textarea.scrollLeft || 0; }

    textarea.addEventListener("input", () => { renderOverlay(); if (onChange) onChange(textarea.value); });
    textarea.addEventListener("scroll", syncScroll);

    function setSimple(on) {
      simple = !!on;
      wrap.classList.toggle("rx-simple", simple);
    }

    /** setValue(v, { silent: true }) : met à jour sans appeler onChange. */
    function setValue(v, o) {
      if (destroyed) return;
      const next = String(v === undefined || v === null ? "" : v);
      if (textarea.value === next) return;
      textarea.value = next;
      renderOverlay();
      if (!(o && o.silent) && onChange) onChange(next);
    }

    function setErrors(list) {
      if (destroyed) return;
      errors = Array.isArray(list) ? list : [];
      renderOverlay();
    }

    function destroy() { destroyed = true; container.textContent = ""; }

    setSimple(!!opts.simple);
    renderOverlay();

    return {
      element: wrap, textarea, overlay,
      getValue: () => textarea.value, setValue, setErrors, setSimple, isSimple: () => simple,
      focus: () => { if (typeof textarea.focus === "function") textarea.focus(); },
      getSegments: () => segments.slice(), destroy,
    };
  }

  return { createEditor, SENTINEL };
});