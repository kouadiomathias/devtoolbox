/**
 * ui/app.js — assemble l'éditeur, la saisie de test, les flags et les 6 onglets en une application.
 *
 *   <script>RegexApp.start(document.getElementById("app"));</script>
 *
 * Principes (validés) :
 *  - État unique (ui/app-state.js) : le motif est analysé UNE fois ; les panneaux lisent le résultat.
 *  - Les panneaux sont montés à la première ouverture de leur onglet ; seul l'onglet visible calcule ;
 *    les autres sont marqués « périmés » et se rafraîchissent à l'ouverture.
 *  - Le lien de partage (#p=…&f=…&i=…&t=…) a priorité sur le stockage local au chargement ; un lien qui
 *    contient un motif est traité comme un état COMPLET (rien n'est mélangé avec la session locale).
 *  - Outil servi en http(s) : les Workers d'exécution sont de vrais fichiers (engine/executor-worker.js).
 *  - Onglets ARIA à activation manuelle : ← → Début Fin déplacent le focus, Entrée ou Espace ouvre
 *    (évite de lancer une analyse lourde en simple navigation au clavier).
 */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory(function () {
      return {
        AppState: require("./app-state.js"), AppUrl: require("./app-url.js"), AppStorage: require("./app-storage.js"),
        Editor: require("./regex-editor.js"), SafeRunner: require("./safe-runner.js"),
        Matches: require("./matches-panel.js"), Replace: require("./replace-panel.js"), Explain: require("./explain-panel.js"),
        Redos: require("./redos-panel.js"), OptimizerPanel: require("./optimizer-panel.js"), TracerPanel: require("./tracer-panel.js"),
      };
    });
  } else {
    root.RegexApp = factory(function () {
      return {
        AppState: root.RegexAppState, AppUrl: root.RegexAppUrl, AppStorage: root.RegexAppStorage,
        Editor: root.RegexEditor, SafeRunner: root.RegexSafeRunner,
        Matches: root.RegexMatchesPanel, Replace: root.RegexReplacePanel, Explain: root.RegexExplainPanel,
        Redos: root.RegexRedosPanel, OptimizerPanel: root.RegexOptimizerPanel, TracerPanel: root.RegexTracerPanel,
      };
    });
  }
})(typeof window !== "undefined" ? window : globalThis, function (loadModules) {
  "use strict";

  const TABS = [
    { id: "matches", label: "Matches" },
    { id: "explanation", label: "Explanation" },
    { id: "optimizer", label: "Optimizer" },
    { id: "redos", label: "ReDoS" },
    { id: "tracer", label: "Tracer" },
    { id: "replace", label: "Replace" },
  ];
  const FLAGS = [
    { f: "g", name: "global", desc: "toutes les occurrences" },
    { f: "i", name: "ignoreCase", desc: "ignorer la casse" },
    { f: "m", name: "multiline", desc: "^ et $ valent pour chaque ligne" },
    { f: "s", name: "dotAll", desc: "le point accepte aussi les retours à la ligne" },
    { f: "u", name: "unicode", desc: "mode Unicode complet" },
    { f: "y", name: "sticky", desc: "ne cherche qu'à la position courante" },
  ];
  const DEFAULTS = { pattern: "(\\d{4})-(\\d{2})-(\\d{2})", flags: "g", input: "Rendez-vous le 2024-03-15, puis le 2025-12-01.", tab: "matches", replacement: "$3/$2/$1", forceGlobal: true };
  const NOTICE_MS = 6000;

  /**
   * @param {{ root: HTMLElement, document?: object, window?: object, storage?: object, runner?: object,
   *   modules?: object, clipboard?: object, refreshMs?: number, persistMs?: number, workerUrl?: string }} options
   */
  function createApp(options) {
    const opts = options || {};
    const rootEl = opts.root;
    if (!rootEl) throw new TypeError('createApp : "root" est requis.');
    const doc = opts.document || rootEl.ownerDocument || (typeof document !== "undefined" ? document : null);
    const win = opts.window || (typeof window !== "undefined" ? window : null);
    if (!doc || !win) throw new Error("createApp : document et window sont requis.");
    const M = opts.modules || loadModules();
    ["AppState", "AppUrl", "AppStorage", "Editor", "SafeRunner", "Matches", "Replace", "Explain", "Redos", "OptimizerPanel", "TracerPanel"].forEach((k) => {
      if (!M[k]) throw new Error("createApp : module « " + k + " » introuvable (ordre de chargement des scripts ?).");
    });
    const refreshMs = typeof opts.refreshMs === "number" ? opts.refreshMs : 120;
    const persistMs = typeof opts.persistMs === "number" ? opts.persistMs : 300;

    // ------------------------------------------------------------------ stockage, lien, état initial
    const storageApi = M.AppStorage.createStorage({ storage: opts.storage });
    const saved = storageApi.load().values;
    const warnings = [];

    /** Un lien qui contient un motif est un état COMPLET : les champs absents prennent leur valeur par défaut « vide ». */
    function stateFromHash(hash) {
      const d = M.AppUrl.decodeHash(hash);
      d.warnings.forEach((w) => warnings.push(w));
      if (d.values.pattern === undefined) return null;
      return { pattern: d.values.pattern, flags: d.values.flags || "", input: d.values.input || "", tab: d.values.tab || "matches" };
    }
    const fromUrl = stateFromHash(win.location ? win.location.hash : "");
    const initial = Object.assign({}, DEFAULTS, saved, fromUrl || {});
    const store = M.AppState.createStore({ initial });
    const state = store.state;
    const runner = opts.runner || M.SafeRunner.createSafeRunner({ workerUrl: opts.workerUrl });

    // ------------------------------------------------------------------ DOM
    function mk(tag, classes, text) {
      const e = doc.createElement(tag);
      if (classes) classes.split(" ").forEach((c) => { if (c) e.classList.add(c); });
      if (text !== undefined) e.textContent = text;
      return e;
    }
    function attrs(e, map) { Object.keys(map).forEach((k) => e.setAttribute(k, map[k])); return e; }

    rootEl.textContent = "";
    const app = mk("div", "rl-app");

    const skip = attrs(mk("a", "rl-skip", "Aller aux résultats"), { href: "#rl-panels" });
    const header = mk("header", "rl-header");
    header.appendChild(mk("h1", "rl-title", "Regex Lab"));
    const tools = mk("div", "rl-tools");
    const shareBtn = attrs(mk("button", "rl-btn", "🔗 Copier le lien"), { type: "button", "aria-label": "Copier le lien de partage" });
    const themeBtn = attrs(mk("button", "rl-btn", ""), { type: "button" });
    tools.appendChild(shareBtn); tools.appendChild(themeBtn);
    header.appendChild(tools);
    const notice = attrs(mk("div", "rl-notice", ""), { role: "status", "aria-live": "polite" });
    const shareNote = attrs(mk("p", "rl-share-note", ""), { role: "status", "aria-live": "polite" });

    // Motif
    const patternSec = mk("section", "rl-section");
    patternSec.setAttribute("aria-labelledby", "rl-pattern-label");
    const patternLabel = attrs(mk("h2", "rl-label", "Motif"), { id: "rl-pattern-label" });
    const editorHost = mk("div", "rl-editor");
    const status = attrs(mk("p", "rl-status", ""), { id: "rl-pattern-status", role: "status", "aria-live": "polite" });
    const simpleWrap = mk("label", "rl-check");
    const simpleBox = attrs(mk("input", "rl-simple"), { type: "checkbox" });
    simpleWrap.appendChild(simpleBox); simpleWrap.appendChild(mk("span", "", " Éditeur simple (sans coloration)"));
    [patternLabel, editorHost, status, simpleWrap].forEach((n) => patternSec.appendChild(n));

    // Texte de test + flags
    const testSec = mk("section", "rl-section");
    testSec.setAttribute("aria-labelledby", "rl-input-label");
    const testRow = mk("div", "rl-test-row");
    const inputField = mk("div", "rl-input-field");
    inputField.appendChild(attrs(mk("label", "rl-label", "Texte de test"), { id: "rl-input-label", for: "rl-input" }));
    const inputEl = attrs(mk("textarea", "rl-input"), { id: "rl-input", rows: "4", spellcheck: "false", autocomplete: "off" });
    inputEl.value = state.input;
    inputField.appendChild(inputEl);
    const flagsBox = attrs(mk("div", "rl-flags"), { role: "group", "aria-label": "Flags de l'expression régulière" });
    flagsBox.appendChild(mk("span", "rl-label rl-flags-title", "Flags"));
    const flagBtns = {};
    FLAGS.forEach((fl) => {
      const b = attrs(mk("button", "rl-flag", fl.f), { type: "button", "aria-pressed": "false", "aria-label": "Flag " + fl.f + " : " + fl.name + ", " + fl.desc, title: fl.name + " — " + fl.desc });
      flagBtns[fl.f] = b; flagsBox.appendChild(b);
    });
    testRow.appendChild(inputField); testRow.appendChild(flagsBox);
    testSec.appendChild(testRow);

    // Onglets
    const tablist = attrs(mk("div", "rl-tabs"), { role: "tablist", "aria-label": "Résultats" });
    const panelsBox = attrs(mk("div", "rl-panels"), { id: "rl-panels" });
    const tabEls = {}, panelEls = {};
    TABS.forEach((t) => {
      const tb = attrs(mk("button", "rl-tab", t.label), { type: "button", role: "tab", id: "rl-tab-" + t.id, "aria-controls": "rl-panel-" + t.id, "aria-selected": "false", tabindex: "-1" });
      tabEls[t.id] = tb; tablist.appendChild(tb);
      const pn = attrs(mk("div", "rl-panel"), { role: "tabpanel", id: "rl-panel-" + t.id, "aria-labelledby": "rl-tab-" + t.id, tabindex: "0", hidden: "" });
      panelEls[t.id] = pn; panelsBox.appendChild(pn);
    });

    const foot = mk("p", "rl-foot", "Outil 100 % local : rien n'est envoyé à un serveur. À servir en http(s) (voir README).");
    [skip, header, notice, shareNote, patternSec, testSec, tablist, panelsBox, foot].forEach((n) => app.appendChild(n));
    rootEl.appendChild(app);

    // ------------------------------------------------------------------ éditeur
    const editor = M.Editor.createEditor({
      container: editorHost, value: state.pattern, label: "Motif (expression régulière)", describedBy: "rl-pattern-status",
      placeholder: "ex : (\\d{4})-(\\d{2})", simple: storageApi.loadPref("simple") === true,
      onChange: (v) => store.set({ pattern: v }),
    });
    simpleBox.checked = editor.isSimple();
    simpleBox.addEventListener("change", () => { editor.setSimple(simpleBox.checked); storageApi.savePref("simple", simpleBox.checked); });

    function renderStatus() {
      let text, kind;
      if (state.status === "empty") { text = "Saisissez un motif."; kind = "info"; }
      else if (state.status === "invalid") { text = "✖ " + state.nativeError; kind = "fail"; }
      else if (state.parseErrors.length) { text = "⚠ Motif valide pour JavaScript, mais l'explication et la trace ne savent pas le lire : " + state.parseErrors[0].message + "."; kind = "warn"; }
      else { text = "✔ Motif valide · " + state.groupCount + (state.groupCount > 1 ? " groupes capturants" : " groupe capturant"); kind = "pass"; }
      status.textContent = text;
      ["info", "fail", "warn", "pass"].forEach((k) => status.classList.toggle("rl-status-" + k, k === kind));
      editor.setErrors(state.parseErrors);
      editor.textarea.setAttribute("aria-invalid", state.status === "invalid" ? "true" : "false");
    }

    // ------------------------------------------------------------------ saisie de test et flags
    inputEl.addEventListener("input", () => store.set({ input: inputEl.value }));
    function renderFlags() { FLAGS.forEach((fl) => flagBtns[fl.f].setAttribute("aria-pressed", state.flags.indexOf(fl.f) >= 0 ? "true" : "false")); }
    FLAGS.forEach((fl) => flagBtns[fl.f].addEventListener("click", () => {
      store.set({ flags: state.flags.indexOf(fl.f) >= 0 ? state.flags.replace(fl.f, "") : state.flags + fl.f });
    }));

    // ------------------------------------------------------------------ notices
    let noticeTimer = null;
    function notify(text, kind) {
      notice.textContent = text;
      ["info", "warn", "fail", "pass"].forEach((k) => notice.classList.toggle("rl-notice-" + k, k === (kind || "info")));
      if (noticeTimer !== null) clearTimeout(noticeTimer);
      noticeTimer = text ? setTimeout(() => { noticeTimer = null; notice.textContent = ""; notice.classList.remove("rl-notice-" + (kind || "info")); }, NOTICE_MS) : null;
    }

    // ------------------------------------------------------------------ panneaux (montage paresseux)
    const panels = {};
    function ctx() {
      return { pattern: state.pattern, flags: state.flags, input: state.input, status: state.status, nativeError: state.nativeError,
        ast: state.ast, parseErrors: state.parseErrors, findings: state.redos && state.redos.findings ? state.redos.findings : [] };
    }
    const factories = {
      matches: (c) => { const p = M.Matches.createMatchesPanel({ container: c, runner }); return { update: (s) => p.update(s), destroy: () => p.destroy(), api: p }; },
      explanation: (c) => { const p = M.Explain.createExplainPanel({ container: c }); return { update: (s) => p.update(s), destroy: () => p.destroy(), api: p }; },
      optimizer: (c) => {
        const p = M.OptimizerPanel.createOptimizerPanel({ container: c, pattern: state.pattern, flags: state.flags, onApply: (newPattern) => { store.set({ pattern: newPattern }); } });
        return { update: (s) => p.setPattern(s.pattern, { flags: s.flags, immediate: true }), destroy: () => p.destroy(), api: p };
      },
      redos: (c) => {
        const p = M.Redos.createRedosPanel({ container: c, onResult: (r) => { store.setDerived("redos", { findings: r.findings, parseErrors: r.parseErrors, key: r.key }, r.key); } });
        return { update: (s) => p.update(s), destroy: () => p.destroy(), api: p };
      },
      tracer: (c) => {
        const p = M.TracerPanel.createTracerPanel({
          container: c, pattern: state.pattern, flags: state.flags, input: state.input, embedded: true,
          onChange: (st) => { store.setDerived("trace", { stepCount: st.stepCount, startPos: st.startPos }, st.pattern + "\u0000" + st.flags + "\u0000" + st.input); },
        });
        return { update: (s) => { p.setPattern(s.pattern); p.setFlags(s.flags); p.setInput(s.input); }, destroy: () => p.destroy(), api: p };
      },
      replace: (c) => {
        const p = M.Replace.createReplacePanel({ container: c, runner, replacement: state.replacement, forceGlobal: state.forceGlobal, onChange: (v) => { store.set({ replacement: v.replacement, forceGlobal: v.forceGlobal }); } });
        return { update: (s) => p.update(s), destroy: () => p.destroy(), api: p };
      },
    };
    TABS.forEach((t) => { panels[t.id] = { instance: null, dirty: true, failed: null }; });

    function showPanelError(id, err) {
      panels[id].failed = (err && err.message) || String(err);
      panelEls[id].textContent = "";
      const box = mk("div", "callout callout-fail");
      box.appendChild(mk("h3", "", "Ce panneau n'a pas pu démarrer"));
      box.appendChild(mk("p", "callout-text", panels[id].failed));
      panelEls[id].appendChild(box);
    }
    function refreshPanel(id) {
      const pn = panels[id];
      try {
        if (!pn.instance && !pn.failed) pn.instance = factories[id](panelEls[id]);
        if (pn.instance) pn.instance.update(ctx());
        pn.dirty = false;
      } catch (e) { showPanelError(id, e); pn.dirty = false; }
    }

    // ------------------------------------------------------------------ onglets
    let focusedTab = TABS.findIndex((t) => t.id === state.tab);
    function renderTabs() {
      TABS.forEach((t, i) => {
        const sel = t.id === state.tab;
        tabEls[t.id].setAttribute("aria-selected", sel ? "true" : "false");
        tabEls[t.id].setAttribute("tabindex", i === focusedTab ? "0" : "-1");
        tabEls[t.id].classList.toggle("is-active", sel);
        if (sel) panelEls[t.id].removeAttribute("hidden"); else panelEls[t.id].setAttribute("hidden", "");
      });
    }
    function activate(id) {
      if (!panelEls[id]) return;
      focusedTab = TABS.findIndex((t) => t.id === id);
      store.set({ tab: id }); // met à jour l'état ; l'écouteur de « change » rafraîchit l'onglet
      renderTabs();
      if (panels[id].dirty || !panels[id].instance) refreshPanel(id);
    }
    TABS.forEach((t) => tabEls[t.id].addEventListener("click", () => activate(t.id)));
    tablist.addEventListener("keydown", (ev) => {
      const k = ev && ev.key;
      let next = null;
      if (k === "ArrowRight") next = (focusedTab + 1) % TABS.length;
      else if (k === "ArrowLeft") next = (focusedTab - 1 + TABS.length) % TABS.length;
      else if (k === "Home") next = 0;
      else if (k === "End") next = TABS.length - 1;
      if (next === null) return;
      if (ev.preventDefault) ev.preventDefault();
      focusedTab = next; renderTabs();
      if (typeof tabEls[TABS[next].id].focus === "function") tabEls[TABS[next].id].focus();
    });

    // ------------------------------------------------------------------ rafraîchissement et persistance différés
    let refreshTimer = null, persistTimer = null, destroyed = false;
    function refreshActive() { if (!destroyed) refreshPanel(state.tab); }
    function scheduleRefresh() {
      if (refreshTimer !== null) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => { refreshTimer = null; refreshActive(); }, refreshMs);
    }

    let ignoreHash = false, inputOmittedShown = false;
    function writeUrl(hash) {
      if (win.location.hash === hash) return;
      try { win.history.replaceState(null, "", hash); }
      catch (e) { ignoreHash = true; win.location.hash = hash; } // repli : l'évènement hashchange est ignoré une fois
    }
    function persistNow() {
      if (destroyed) return;
      storageApi.save(store.snapshot());
      const enc = M.AppUrl.encodeHash({ pattern: state.pattern, flags: state.flags, input: state.input, tab: state.tab });
      writeUrl(enc.hash);
      if (enc.inputOmitted) {
        shareNote.textContent = "Le texte de test (" + state.input.length + " caractères) est trop long pour le lien : il n'y est pas inclus (il reste enregistré sur cet appareil).";
        inputOmittedShown = true;
      } else if (inputOmittedShown) { shareNote.textContent = ""; inputOmittedShown = false; }
    }
    function schedulePersist() {
      if (persistTimer !== null) clearTimeout(persistTimer);
      persistTimer = setTimeout(() => { persistTimer = null; persistNow(); }, persistMs);
    }

    // ------------------------------------------------------------------ réaction aux changements d'état
    store.bus.on("change", ({ changed }) => {
      if (changed.indexOf("pattern") >= 0) editor.setValue(state.pattern, { silent: true });
      if (changed.indexOf("input") >= 0 && inputEl.value !== state.input) inputEl.value = state.input;
      if (changed.indexOf("flags") >= 0) renderFlags();
      if (changed.indexOf("tab") >= 0) {
        // Valable pour TOUT changement d'onglet (clic, lien reçu, code externe) : on affiche ET on monte/rafraîchit le panneau.
        focusedTab = TABS.findIndex((t) => t.id === state.tab); renderTabs();
        if (panels[state.tab].dirty || !panels[state.tab].instance) refreshPanel(state.tab);
      }
      if (changed.some((k) => k === "pattern" || k === "flags" || k === "input")) {
        TABS.forEach((t) => { panels[t.id].dirty = true; });
        scheduleRefresh();
      }
      schedulePersist();
    });
    store.bus.on("ast", renderStatus);
    store.bus.on("derived:redos", () => { panels.explanation.dirty = true; if (state.tab === "explanation") scheduleRefresh(); });

    // ------------------------------------------------------------------ lien de partage reçu pendant la session
    function onHashChange() {
      if (ignoreHash) { ignoreHash = false; return; }
      const next = stateFromHash(win.location.hash);
      if (warnings.length) { notify(warnings.join(" "), "warn"); warnings.length = 0; }
      if (next) { store.set(next); activate(next.tab); notify("Lien chargé.", "pass"); }
    }
    if (typeof win.addEventListener === "function") win.addEventListener("hashchange", onHashChange);

    shareBtn.addEventListener("click", () => {
      if (persistTimer !== null) { clearTimeout(persistTimer); persistTimer = null; }
      persistNow();
      const href = win.location.href;
      const clip = opts.clipboard || (win.navigator && win.navigator.clipboard);
      if (clip && typeof clip.writeText === "function") {
        Promise.resolve().then(() => clip.writeText(href)).then(() => notify("Lien copié dans le presse-papiers.", "pass"), () => notify("Copie automatique impossible : copiez l'adresse affichée dans la barre du navigateur.", "warn"));
      } else notify("Copie automatique indisponible : copiez l'adresse affichée dans la barre du navigateur.", "warn");
    });

    // ------------------------------------------------------------------ thème
    let theme = storageApi.loadTheme() || "dark";
    function applyTheme() {
      doc.documentElement.setAttribute("data-theme", theme);
      themeBtn.textContent = theme === "dark" ? "☀ Thème clair" : "🌙 Thème sombre";
      themeBtn.setAttribute("aria-label", theme === "dark" ? "Passer au thème clair" : "Passer au thème sombre");
      themeBtn.setAttribute("aria-pressed", theme === "light" ? "true" : "false");
    }
    themeBtn.addEventListener("click", () => { theme = theme === "dark" ? "light" : "dark"; storageApi.saveTheme(theme); applyTheme(); });

    // ------------------------------------------------------------------ démarrage
    applyTheme(); renderFlags(); renderStatus(); renderTabs();
    if (warnings.length) { notify(warnings.join(" "), "warn"); warnings.length = 0; }
    refreshPanel(state.tab);

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      [refreshTimer, persistTimer, noticeTimer].forEach((t) => { if (t !== null) clearTimeout(t); });
      if (typeof win.removeEventListener === "function") win.removeEventListener("hashchange", onHashChange);
      TABS.forEach((t) => { try { if (panels[t.id].instance) panels[t.id].instance.destroy(); } catch (e) { /* ignoré */ } });
      try { editor.destroy(); } catch (e) { /* ignoré */ }
      try { runner.destroy(); } catch (e) { /* ignoré */ }
      rootEl.textContent = "";
    }

    return {
      store, editor, runner, destroy, activate, notify,
      getPanel: (id) => (panels[id] && panels[id].instance ? panels[id].instance.api : null),
      isMounted: (id) => !!(panels[id] && panels[id].instance),
      flushPersist: () => { if (persistTimer !== null) { clearTimeout(persistTimer); persistTimer = null; } persistNow(); },
      elements: { shareBtn, themeBtn, inputEl, simpleBox, tablist, tabs: tabEls, panels: panelEls, flagBtns, status, notice, shareNote, skip },
    };
  }

  function start(rootEl, options) { return createApp(Object.assign({ root: rootEl }, options || {})); }

  return { createApp, start, TABS, FLAGS, DEFAULTS };
});