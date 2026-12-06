/**
 * ui/tree-renderer.js
 * Rend l'AST d'un motif regex en arbre interactif.
 *
 * Deux couches :
 *  - buildModel() / resolveEntry() : logique PURE (aucun DOM), testable seule.
 *  - renderTree() : construit le DOM et expose un contrôleur.
 *
 * Choix validés :
 *  1. Une Sequence à un seul enfant est masquée (sauf la racine) ; la case
 *     « AST brut » les affiche. Les identifiants de nœud restent stables
 *     dans les deux modes.
 *  2. Une étape de trace est reliée à un nœud par (type, début, fin) ; à
 *     défaut, par le plus petit intervalle qui la contient.
 *  3. Le motif source est requis : renderTree({ ast, pattern, container }).
 *  4. Si l'étape active est dans un nœud replié, c'est le parent replié
 *     qui s'allume (bordure en pointillés + ◉).
 *  5. Les littéraux consécutifs tiennent sur une ligne, un bloc par lettre.
 *
 * Sans dépendance : DOM natif uniquement. Styles : ui/tracer-styles.css.
 */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory();
  } else {
    root.RegexTreeRenderer = factory();
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  const MAX_SRC = 80;

  // Famille de couleur du badge (le badge affiche toujours le vrai nom du type).
  const FAMILY = {
    Sequence: "seq", Alternation: "alt", Quantified: "quant", Group: "group",
    Literal: "lit", EscapeChar: "lit", EscapeHex: "lit", ControlEscape: "lit",
    CharClass: "class", Dot: "class", EscapeClass: "class", UnicodeProp: "class",
    Anchor: "anchor", Boundary: "anchor", Backref: "backref", Error: "error",
  };

  const GROUP_LABELS = {
    "non-capturing": "non capturant",
    "lookahead-positive": "lookahead +", "lookahead-negative": "lookahead −",
    "lookbehind-positive": "lookbehind +", "lookbehind-negative": "lookbehind −",
  };

  // ---------------------------------------------------------------------------
  // Couche pure : modèle de l'arbre
  // ---------------------------------------------------------------------------

  function childrenOf(n) {
    switch (n.type) {
      case "Sequence": return n.elements;
      case "Alternation": return n.branches;
      case "Group": return [n.body];
      case "Quantified": return [n.element];
      default: return [];
    }
  }

  function describeClassItem(item, pattern) {
    if (item.type === "ClassRange") return "de " + item.from + " à " + item.to;
    if (item.type === "Error") return "⚠ invalide";
    return pattern.slice(item.start, item.end);
  }

  function groupLabelOf(a, number) {
    let label;
    if (a.kind === "capturing") label = "#" + number;
    else if (a.kind === "named-capturing") label = "« " + a.name + " » #" + number;
    else label = GROUP_LABELS[a.kind] || a.kind;
    return a.unclosed ? label + " ⚠ non fermé" : label;
  }

  /**
   * Construit le modèle : un nœud par nœud d'AST, identifiants attribués
   * dans l'ordre de parcours (parent avant enfants), donc stables.
   * Les groupes capturants sont numérotés dans le même ordre que le tracer.
   */
  function buildModel(ast, pattern) {
    const nodes = [];
    const byKey = new Map();
    let groupCounter = 0;

    function make(a, parentId, depth) {
      const id = nodes.length;
      const m = {
        id, type: a.type, family: FAMILY[a.type] || "unknown",
        start: a.start, end: a.end, src: pattern.slice(a.start, a.end),
        parentId, depth, children: [],
        mode: null, groupLabel: null, groupNumber: null, detail: null,
      };
      nodes.push(m);

      const key = a.type + ":" + a.start + ":" + a.end;
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(id);

      if (a.type === "Group") {
        if (a.kind === "capturing" || a.kind === "named-capturing") { groupCounter += 1; m.groupNumber = groupCounter; }
        m.groupLabel = groupLabelOf(a, m.groupNumber);
      } else if (a.type === "Quantified") {
        m.mode = a.mode;
      } else if (a.type === "CharClass") {
        m.detail = (a.negated ? "sauf : " : "") + a.items.map((it) => describeClassItem(it, pattern)).join(", ");
      } else if (a.type === "Backref") {
        m.detail = a.kind === "numeric" ? "→ groupe #" + a.ref : "→ groupe « " + a.ref + " »";
      } else if (a.type === "Error") {
        m.detail = a.reason || "erreur de syntaxe";
      }

      childrenOf(a).forEach((c) => { m.children.push(make(c, id, depth + 1).id); });
      return m;
    }

    make(ast, null, 0);
    return { nodes, byKey, rootId: 0, pattern };
  }

  function isHidden(model, id, raw) {
    const m = model.nodes[id];
    return !raw && m.type === "Sequence" && id !== model.rootId && m.children.length === 1;
  }

  /** Un nœud masqué est remplacé par son unique enfant (même intervalle). */
  function renderTargetId(model, id, raw) {
    let cur = id;
    while (isHidden(model, cur, raw)) cur = model.nodes[cur].children[0];
    return cur;
  }

  function visibleChildren(model, id, raw) {
    const m = model.nodes[id];
    const isAlt = m.type === "Alternation";
    return m.children.map((cid, i) => ({ id: renderTargetId(model, cid, raw), optionLabel: isAlt ? i + 1 : null }));
  }

  /**
   * Relie une étape de trace { nodeType, srcStart, srcEnd } à un nœud.
   * 1) correspondance exacte (type, début, fin) ; si plusieurs, le plus profond ;
   * 2) sinon, le plus petit intervalle qui contient celui de l'étape.
   * Retourne l'id d'un nœud AFFICHÉ, ou null.
   */
  function resolveEntry(model, entry, raw) {
    if (!entry) return null;
    const s = entry.srcStart, e = entry.srcEnd;
    const exact = model.byKey.get(entry.nodeType + ":" + s + ":" + e);
    if (exact && exact.length) return renderTargetId(model, exact[exact.length - 1], raw);

    let best = null;
    for (const m of model.nodes) {
      if (m.start <= s && m.end >= e) {
        const size = m.end - m.start;
        if (best === null || size < best.end - best.start || (size === best.end - best.start && m.depth > best.depth)) best = m;
      }
    }
    return best ? renderTargetId(model, best.id, raw) : null;
  }

  // ---------------------------------------------------------------------------
  // Couche DOM
  // ---------------------------------------------------------------------------

  function shorten(s) { return s.length > MAX_SRC ? s.slice(0, MAX_SRC - 1) + "…" : s; }
  function visible(s) { return s.replace(/ /g, "␣").replace(/\n/g, "↵").replace(/\t/g, "⇥").replace(/\r/g, "␍"); }

  /**
   * @param {{ ast: object, pattern: string, container: HTMLElement, raw?: boolean, toolbar?: boolean }} options
   * @returns contrôleur : { treeMap, root, resolve, setActive, getActive, toggle, isCollapsed,
   *   collapseAll, expandAll, setRawMode, isRawMode, getNode, model, destroy }
   */
  function renderTree(options) {
    const opts = options || {};
    const ast = opts.ast, pattern = opts.pattern, container = opts.container;
    if (!ast) throw new TypeError('renderTree : "ast" est requis.');
    if (typeof pattern !== "string") throw new TypeError('renderTree : "pattern" (chaîne) est requis pour afficher le texte source des nœuds.');
    if (!container) throw new TypeError('renderTree : "container" est requis.');
    const doc = container.ownerDocument || (typeof document !== "undefined" ? document : null);
    if (!doc) throw new Error("renderTree : aucun document disponible.");

    const model = buildModel(ast, pattern);
    const state = { raw: !!opts.raw, collapsed: new Set(), activeId: null };
    const treeMap = new Map();   // id -> élément (ligne, ou bloc pour un littéral)
    const itemMap = new Map();   // id -> { li, toggleBtn }
    let activeEls = [];
    let rawCheckbox = null;

    function mk(tag, classes, text) {
      const e = doc.createElement(tag);
      if (classes) classes.split(" ").forEach((c) => { if (c) e.classList.add(c); });
      if (text !== undefined) e.textContent = text;
      return e;
    }

    // -- Squelette : barre d'outils + liste ------------------------------------
    container.textContent = "";
    const rootEl = mk("div", "tr-root");
    rootEl.setAttribute("role", "region");
    rootEl.setAttribute("aria-label", "Arbre syntaxique du motif");
    const list = mk("ul", "tr-tree");

    if (opts.toolbar !== false) {
      const bar = mk("div", "tr-toolbar");
      const pat = mk("span", "tr-pattern");
      pat.appendChild(mk("span", "tr-pattern-label", "Motif : "));
      const code = mk("code", "tr-pattern-src", pattern === "" ? "(vide)" : shorten(pattern));
      if (pattern.length > MAX_SRC) code.setAttribute("title", pattern);
      pat.appendChild(code);
      bar.appendChild(pat);

      const actions = mk("div", "tr-actions");
      const bCollapse = mk("button", "tr-btn", "Tout replier");
      bCollapse.setAttribute("type", "button");
      bCollapse.addEventListener("click", () => collapseAll());
      const bExpand = mk("button", "tr-btn", "Tout déplier");
      bExpand.setAttribute("type", "button");
      bExpand.addEventListener("click", () => expandAll());
      const label = mk("label", "tr-check");
      rawCheckbox = mk("input", "");
      rawCheckbox.setAttribute("type", "checkbox");
      rawCheckbox.checked = state.raw;
      rawCheckbox.addEventListener("change", () => setRawMode(rawCheckbox.checked));
      label.appendChild(rawCheckbox);
      label.appendChild(mk("span", "", " AST brut"));
      actions.appendChild(bCollapse); actions.appendChild(bExpand); actions.appendChild(label);
      bar.appendChild(actions);
      rootEl.appendChild(bar);
    }
    rootEl.appendChild(list);
    container.appendChild(rootEl);

    // -- Construction des lignes -----------------------------------------------
    function buildToggle(m, hasKids, collapsed) {
      if (!hasKids) return { el: mk("span", "tr-toggle tr-toggle-spacer"), btn: null };
      const b = mk("button", "tr-toggle", collapsed ? "▸" : "▾");
      b.setAttribute("type", "button");
      b.setAttribute("aria-expanded", collapsed ? "false" : "true");
      b.setAttribute("aria-label", (collapsed ? "Déplier " : "Replier ") + m.type);
      return { el: b, btn: b };
    }

    function buildRow(m, optionLabel, hasKids, collapsed) {
      const row = mk("div", "tr-row tr-t-" + m.family + (hasKids ? " tr-clickable" : ""));
      row.setAttribute("data-node-id", String(m.id));
      const t = buildToggle(m, hasKids, collapsed);
      row.appendChild(t.el);
      if (optionLabel !== null) row.appendChild(mk("span", "tr-opt", "option " + optionLabel + " →"));
      row.appendChild(mk("span", "tr-badge tr-b-" + m.family, m.type));
      if (m.mode) row.appendChild(mk("sup", "tr-mode", m.mode));
      if (m.groupLabel) row.appendChild(mk("span", "tr-glabel", m.groupLabel));
      const src = mk("code", "tr-src" + (m.src === "" ? " tr-empty" : ""), m.src === "" ? "(vide)" : shorten(m.src));
      if (m.src.length > MAX_SRC) src.setAttribute("title", m.src);
      row.appendChild(src);
      if (m.detail) row.appendChild(mk("span", "tr-detail", m.detail));
      const span = mk("span", "tr-span", m.start + "–" + m.end);
      span.setAttribute("title", "positions " + m.start + " à " + m.end + " dans le motif");
      row.appendChild(span);
      return { row, toggleBtn: t.btn };
    }

    function buildRunItem(literals, optionLabel) {
      const li = mk("li", "tr-item tr-run-item");
      const row = mk("div", "tr-row tr-t-lit");
      row.appendChild(mk("span", "tr-toggle tr-toggle-spacer"));
      if (optionLabel !== null) row.appendChild(mk("span", "tr-opt", "option " + optionLabel + " →"));
      row.appendChild(mk("span", "tr-badge tr-b-lit", "Literal"));
      const chips = mk("span", "tr-chips");
      literals.forEach((m) => {
        const chip = mk("span", "tr-chip", visible(m.src));
        chip.setAttribute("data-node-id", String(m.id));
        chip.setAttribute("title", "Literal « " + m.src + " » (positions " + m.start + " à " + m.end + ")");
        chips.appendChild(chip);
        treeMap.set(m.id, chip);
      });
      row.appendChild(chips);
      const first = literals[0], last = literals[literals.length - 1];
      const span = mk("span", "tr-span", first.start + "–" + last.end);
      span.setAttribute("title", "positions " + first.start + " à " + last.end + " dans le motif");
      row.appendChild(span);
      li.appendChild(row);
      return li;
    }

    function buildItem(entry) {
      const m = model.nodes[entry.id];
      const kids = visibleChildren(model, m.id, state.raw);
      const hasKids = kids.length > 0;
      const collapsed = hasKids && state.collapsed.has(m.id);
      const li = mk("li", "tr-item" + (collapsed ? " is-collapsed" : ""));
      const built = buildRow(m, entry.optionLabel, hasKids, collapsed);
      li.appendChild(built.row);
      treeMap.set(m.id, built.row);
      itemMap.set(m.id, { li, toggleBtn: built.toggleBtn, hasKids });
      if (hasKids) {
        built.row.addEventListener("click", () => toggle(m.id));
        const ul = mk("ul", "tr-children");
        buildItems(kids).forEach((c) => ul.appendChild(c));
        li.appendChild(ul);
      }
      return li;
    }

    // Les littéraux consécutifs d'une séquence tiennent sur une ligne ;
    // un littéral qui est une option d'alternation reste à part.
    function buildItems(entries) {
      const out = [];
      let run = [];
      const flush = () => { if (run.length) { out.push(buildRunItem(run, null)); run = []; } };
      entries.forEach((e) => {
        const m = model.nodes[e.id];
        if (m.type === "Literal") {
          if (e.optionLabel === null) { run.push(m); return; }
          flush();
          out.push(buildRunItem([m], e.optionLabel));
          return;
        }
        flush();
        out.push(buildItem(e));
      });
      flush();
      return out;
    }

    function rebuild() {
      treeMap.clear(); itemMap.clear(); activeEls = [];
      list.textContent = "";
      buildItems([{ id: model.rootId, optionLabel: null }]).forEach((li) => list.appendChild(li));
      applyActive(false);
    }

    // -- Repli / dépli -----------------------------------------------------------
    function syncItem(id) {
      const it = itemMap.get(id);
      if (!it || !it.toggleBtn) return;
      const c = state.collapsed.has(id);
      it.li.classList.toggle("is-collapsed", c);
      it.toggleBtn.setAttribute("aria-expanded", c ? "false" : "true");
      it.toggleBtn.setAttribute("aria-label", (c ? "Déplier " : "Replier ") + model.nodes[id].type);
      it.toggleBtn.textContent = c ? "▸" : "▾";
    }

    /** toggle(id) bascule ; toggle(id, true) replie ; toggle(id, false) déplie. */
    function toggle(id, collapsed) {
      const it = itemMap.get(id);
      if (!it || !it.hasKids) return false;
      const want = collapsed === undefined ? !state.collapsed.has(id) : !!collapsed;
      if (want) state.collapsed.add(id); else state.collapsed.delete(id);
      syncItem(id);
      applyActive(false);
      return want;
    }

    function collapseAll() {
      itemMap.forEach((it, id) => { if (it.hasKids && id !== model.rootId) state.collapsed.add(id); });
      itemMap.forEach((it, id) => syncItem(id));
      applyActive(false);
    }
    function expandAll() {
      state.collapsed.clear();
      itemMap.forEach((it, id) => syncItem(id));
      applyActive(false);
    }
    function isCollapsed(id) { return state.collapsed.has(id); }

    function setRawMode(v) {
      state.raw = !!v;
      if (rawCheckbox) rawCheckbox.checked = state.raw;
      rebuild();
    }

    // -- Nœud actif ---------------------------------------------------------------
    function clearActive() {
      activeEls.forEach((e) => {
        e.classList.remove("is-active"); e.classList.remove("is-active-hidden"); e.classList.remove("is-ancestor");
        e.removeAttribute("aria-current");
      });
      activeEls = [];
    }

    function applyActive(scroll) {
      clearActive();
      if (state.activeId === null) return;
      const tid = renderTargetId(model, state.activeId, state.raw);
      const targetEl = treeMap.get(tid);
      if (!targetEl) return;

      // Ancêtres affichés, du plus proche au plus lointain.
      const ancestors = [];
      for (let p = model.nodes[tid].parentId; p !== null; p = model.nodes[p].parentId) {
        if (treeMap.has(p)) ancestors.push(p);
      }
      // Parent replié le plus haut : lui seul est visible.
      let hiddenAt = null;
      for (let i = ancestors.length - 1; i >= 0; i--) {
        if (state.collapsed.has(ancestors[i])) { hiddenAt = ancestors[i]; break; }
      }
      const mark = (e, cls) => { e.classList.add(cls); activeEls.push(e); };

      let focusEl;
      if (hiddenAt !== null) {
        focusEl = treeMap.get(hiddenAt);
        mark(focusEl, "is-active-hidden");
        ancestors.slice(ancestors.indexOf(hiddenAt) + 1).forEach((a) => mark(treeMap.get(a), "is-ancestor"));
      } else {
        focusEl = targetEl;
        mark(targetEl, "is-active");
        ancestors.forEach((a) => mark(treeMap.get(a), "is-ancestor"));
      }
      focusEl.setAttribute("aria-current", "step");
      if (scroll && typeof focusEl.scrollIntoView === "function") focusEl.scrollIntoView({ block: "nearest", inline: "nearest" });
    }

    /** Allume le nœud d'id donné (null = tout éteindre). */
    function setActive(id, o) {
      state.activeId = id === undefined ? null : id;
      applyActive(!(o && o.scroll === false));
    }

    function resolve(entry) { return resolveEntry(model, entry, state.raw); }

    function getNode(id) {
      const m = model.nodes[id];
      if (!m) return null;
      return { id: m.id, type: m.type, start: m.start, end: m.end, src: m.src, parentId: m.parentId, depth: m.depth, mode: m.mode, groupLabel: m.groupLabel, detail: m.detail };
    }

    function destroy() {
      treeMap.clear(); itemMap.clear(); activeEls = []; state.collapsed.clear(); state.activeId = null;
      container.textContent = "";
    }

    rebuild();

    return {
      treeMap, root: rootEl, model,
      resolve, setActive, getActive: () => state.activeId,
      toggle, isCollapsed, collapseAll, expandAll,
      setRawMode, isRawMode: () => state.raw,
      getNode, destroy,
    };
  }

  return { renderTree, buildModel, resolveEntry, isHidden, renderTargetId, visibleChildren };
});