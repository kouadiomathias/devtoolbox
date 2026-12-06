/**
 * ui/app-url.js
 * Codec du fragment d'URL de partage :  #p=<base64url(motif)>&f=<flags>&i=<base64url(texte)>&t=<onglet>
 *
 * - base64 « URL-sûr » (sans + / =) sur l'UTF-8 : accents et emojis passent sans accroc.
 * - Le texte de test est OMIS du lien au-delà de maxInput caractères (le fragment grossit de ~33 %,
 *   et les messageries coupent les liens trop longs) : le résultat le signale.
 * - Lecture tolérante : jamais d'exception. Un paramètre illisible est ignoré avec un avertissement.
 */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory();
  } else {
    root.RegexAppUrl = factory();
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  const TABS = ["matches", "explanation", "optimizer", "redos", "tracer", "replace"];
  const FLAG_ORDER = "gimsuy";
  const DEFAULT_MAX_INPUT = 1500;
  const MAX_HASH_LENGTH = 200000; // au-delà, on ignore le fragment (protège contre un lien piégé)

  function normalizeFlags(flags) {
    const s = String(flags || "");
    let out = "";
    for (const f of FLAG_ORDER) if (s.indexOf(f) >= 0) out += f;
    return out;
  }

  function toBase64Url(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  /**
   * Accepte le base64 URL-sûr (notre format) ET le base64 standard (+ / et remplissage « = »), utile pour
   * un lien écrit à la main. Refuse tout le reste, espaces compris (atob, lui, les ignorerait).
   * Lève une exception si le texte est invalide ou si l'UTF-8 décodé est invalide.
   */
  function fromBase64Url(b64) {
    if (!/^[A-Za-z0-9_+/-]*={0,2}$/.test(b64)) throw new Error("caractères invalides");
    const core = b64.replace(/=+$/, "");
    if (core.length % 4 === 1) throw new Error("longueur invalide");
    let s = core.replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) s += "=";
    const bin = atob(s);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  }

  /**
   * @param {{ pattern?: string, flags?: string, input?: string, tab?: string }} state
   * @param {{ maxInput?: number }} [options]
   * @returns {{ hash: string, inputOmitted: boolean }}
   */
  function encodeHash(state, options) {
    const s = state || {};
    const maxInput = options && typeof options.maxInput === "number" ? options.maxInput : DEFAULT_MAX_INPUT;
    const parts = [];
    if (s.pattern) parts.push("p=" + toBase64Url(String(s.pattern)));
    const flags = normalizeFlags(s.flags);
    if (flags) parts.push("f=" + flags);
    let inputOmitted = false;
    if (s.input) {
      if (String(s.input).length <= maxInput) parts.push("i=" + toBase64Url(String(s.input)));
      else inputOmitted = true;
    }
    const tab = TABS.indexOf(s.tab) >= 0 ? s.tab : "matches";
    parts.push("t=" + tab);
    return { hash: "#" + parts.join("&"), inputOmitted };
  }

  /**
   * @param {string} hash fragment, avec ou sans « # » initial
   * @returns {{ values: { pattern?: string, flags?: string, input?: string, tab?: string }, warnings: string[] }}
   */
  function decodeHash(hash) {
    const values = {}, warnings = [];
    let h = typeof hash === "string" ? hash : "";
    if (h.charAt(0) === "#") h = h.slice(1);
    if (!h) return { values, warnings };
    if (h.length > MAX_HASH_LENGTH) { warnings.push("Fragment d'URL trop long : ignoré."); return { values, warnings }; }

    const seen = new Set();
    h.split("&").forEach((pair) => {
      if (!pair) return;
      const eq = pair.indexOf("=");
      const key = eq < 0 ? pair : pair.slice(0, eq);
      const raw = eq < 0 ? "" : pair.slice(eq + 1);
      if (seen.has(key)) return; // en cas de doublon, le premier l'emporte
      seen.add(key);
      if (key === "p" || key === "i") {
        try { values[key === "p" ? "pattern" : "input"] = fromBase64Url(raw); }
        catch (e) { warnings.push("Paramètre « " + key + " » illisible : ignoré."); }
      } else if (key === "f") {
        const flags = normalizeFlags(raw);
        values.flags = flags;
        if (flags.length !== raw.length) warnings.push("Flags inconnus ignorés dans « f ».");
      } else if (key === "t") {
        if (TABS.indexOf(raw) >= 0) values.tab = raw;
        else warnings.push("Onglet « " + raw + " » inconnu : ignoré.");
      }
    });
    return { values, warnings };
  }

  return { encodeHash, decodeHash, toBase64Url, fromBase64Url, normalizeFlags, TABS, DEFAULT_MAX_INPUT };
});