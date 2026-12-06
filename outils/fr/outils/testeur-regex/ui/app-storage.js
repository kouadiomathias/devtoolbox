/**
 * ui/app-storage.js
 * Persistance locale (localStorage). Tout est protégé : stockage indisponible, plein, ou
 * contenu corrompu ne provoquent jamais d'exception — on retombe simplement sur les valeurs par défaut.
 */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory();
  } else {
    root.RegexAppStorage = factory();
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  const TABS = ["matches", "explanation", "optimizer", "redos", "tracer", "replace"];
  const FLAG_ORDER = "gimsuy";
  const VERSION = 1;
  const MAX_FIELD = 200000;

  function normalizeFlags(flags) {
    const s = String(flags || "");
    let out = "";
    for (const f of FLAG_ORDER) if (s.indexOf(f) >= 0) out += f;
    return out;
  }

  /**
   * @param {{ storage?: object, key?: string, themeKey?: string }} [options]
   *   storage : objet getItem/setItem/removeItem (par défaut window.localStorage, s'il est accessible)
   */
  function createStorage(options) {
    const opts = options || {};
    const key = opts.key || "regexlab.state.v1";
    const themeKey = opts.themeKey || "regexlab.theme";

    function backend() {
      if (opts.storage) return opts.storage;
      try { return typeof localStorage !== "undefined" ? localStorage : null; } catch (e) { return null; } // l'accès peut lever SecurityError
    }
    function read(k) { try { const b = backend(); return b ? b.getItem(k) : null; } catch (e) { return null; } }
    function write(k, v) { try { const b = backend(); if (!b) return false; b.setItem(k, v); return true; } catch (e) { return false; } }

    /** @returns {{ values: object }} uniquement des champs valides, jamais d'exception */
    function load() {
      const values = {};
      const raw = read(key);
      if (!raw) return { values };
      let data;
      try { data = JSON.parse(raw); } catch (e) { return { values }; }
      if (!data || typeof data !== "object" || data.v !== VERSION || !data.state || typeof data.state !== "object") return { values };
      const s = data.state;
      if (typeof s.pattern === "string" && s.pattern.length <= MAX_FIELD) values.pattern = s.pattern;
      if (typeof s.flags === "string") values.flags = normalizeFlags(s.flags);
      if (typeof s.input === "string" && s.input.length <= MAX_FIELD) values.input = s.input;
      if (typeof s.replacement === "string" && s.replacement.length <= MAX_FIELD) values.replacement = s.replacement;
      if (typeof s.forceGlobal === "boolean") values.forceGlobal = s.forceGlobal;
      if (typeof s.tab === "string" && TABS.indexOf(s.tab) >= 0) values.tab = s.tab;
      return { values };
    }

    /** @returns {boolean} false si l'écriture a échoué (stockage plein, désactivé…) */
    function save(snapshot) {
      const s = snapshot || {};
      return write(key, JSON.stringify({ v: VERSION, state: {
        pattern: s.pattern, flags: s.flags, input: s.input, replacement: s.replacement, forceGlobal: s.forceGlobal, tab: s.tab,
      } }));
    }

    // Préférences booléennes d'interface (ex : éditeur simple). null = jamais enregistrée.
    const prefPrefix = opts.prefPrefix || "regexlab.pref.";
    const PREF_NAMES = ["simple"];
    function loadPref(name) { if (PREF_NAMES.indexOf(name) < 0) return null; const v = read(prefPrefix + name); return v === "1" ? true : v === "0" ? false : null; }
    function savePref(name, value) { return PREF_NAMES.indexOf(name) >= 0 ? write(prefPrefix + name, value ? "1" : "0") : false; }

    function loadTheme() { const t = read(themeKey); return t === "light" || t === "dark" ? t : null; }
    function saveTheme(theme) { return theme === "light" || theme === "dark" ? write(themeKey, theme) : false; }
    function clear() { try { const b = backend(); if (b) { b.removeItem(key); b.removeItem(themeKey); PREF_NAMES.forEach((n) => b.removeItem(prefPrefix + n)); } return true; } catch (e) { return false; } }

    return { load, save, loadTheme, saveTheme, loadPref, savePref, clear, isAvailable: () => backend() !== null };
  }

  return { createStorage, VERSION };
});