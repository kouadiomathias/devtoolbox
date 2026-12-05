/**
 * Module : share-link.js
 * API exposée : window.ShareLink
 *   encodeState(state) / decodeState(hash)   — schéma historique du
 *       générateur simple (GUID + format + casse). Inchangé depuis la
 *       version monolithique : btoa(encodeURIComponent(JSON.stringify))
 *       côté encode, JSON.parse(decodeURIComponent(atob)) côté decode.
 *   buildShareLink(state)                    — URL complète, hash = encodeState(state)
 *   encodeAnswers(answers) / decodeAnswers(str) — base64url (RFC 4648 §5,
 *       sans padding) pour les réponses du décideur v4/v7
 *   buildDecideurShareLink(answers)          — URL complète, hash = "decideur=" + encodeAnswers(answers)
 *   encodeAnalyzeCode(code) / decodeAnalyzeCode(str) — base64url, code tronqué à
 *       2000 caractères avant encodage (voir buildAnalyzeShareLink)
 *   buildAnalyzeShareLink(code)              — URL complète, hash = "analyze=" + encodeAnalyzeCode(code)
 *   encodeComparePair(a, b) / decodeComparePair(str) — base64url pour une paire de GUID
 *   buildCompareShareLink(a, b)              — URL complète, hash = "compare=" + encodeComparePair(a, b)
 *   encodeBatchSeed(seed) / decodeBatchSeed(str) — base64url pour {version,count,seed,ts}
 *   buildBatchShareLink(seed)                — URL complète, hash = "batch=" + encodeBatchSeed(seed)
 *   parseHash(rawHash)                       — point d'entrée unique pour script.js au
 *       chargement : renvoie { type: 'section', section }, { type: 'decideur', answers },
 *       { type: 'analyze', code }, { type: 'compare', a, b }, { type: 'batch', seedState },
 *       { type: 'generator', state }, ou null si le hash est vide/invalide
 *
 * Dépendances : aucune.
 */
(function (global) {
  'use strict';

  /* ── Schéma historique (générateur simple) — comportement inchangé ── */
  function encodeState(state) {
    return btoa(encodeURIComponent(JSON.stringify(state)));
  }

  function decodeState(hash) {
    try {
      return JSON.parse(decodeURIComponent(atob(hash)));
    } catch (e) {
      return null;
    }
  }

  function buildShareLink(state) {
    const url = new URL(window.location.href);
    url.hash = encodeState(state);
    return url.toString();
  }

  /* ── base64url (RFC 4648 §5) — utilisé pour le décideur v4/v7 ── */
  function encodeAnswers(answers) {
    const json = JSON.stringify(answers);
    return btoa(json).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function decodeAnswers(str) {
    try {
      let s = str.replace(/-/g, '+').replace(/_/g, '/');
      while (s.length % 4) s += '=';
      return JSON.parse(atob(s));
    } catch (e) {
      return null;
    }
  }

  function buildDecideurShareLink(answers) {
    const url = new URL(window.location.href);
    url.hash = 'decideur=' + encodeAnswers(answers);
    return url.toString();
  }

  /* ── base64url également pour le permalien de l'Analyseur de code ── */
  const ANALYZE_MAX_CHARS = 2000;

  function encodeAnalyzeCode(code) {
    const truncated = (code || '').slice(0, ANALYZE_MAX_CHARS);
    // encodeURIComponent avant btoa : le code source peut contenir des
    // caractères non-Latin1 (noms de variables accentués, emoji en commentaire…)
    // que btoa seul ne sait pas encoder directement.
    const b64 = btoa(encodeURIComponent(truncated).replace(/%([0-9A-F]{2})/g, (_, h) => String.fromCharCode('0x' + h)));
    return { encoded: b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''), truncated: (code || '').length > ANALYZE_MAX_CHARS };
  }

  function decodeAnalyzeCode(str) {
    try {
      let s = str.replace(/-/g, '+').replace(/_/g, '/');
      while (s.length % 4) s += '=';
      const binary = atob(s);
      const percentEncoded = binary.split('').map(c => '%' + c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
      return decodeURIComponent(percentEncoded);
    } catch (e) {
      return null;
    }
  }

  function buildAnalyzeShareLink(code) {
    const { encoded, truncated } = encodeAnalyzeCode(code);
    const url = new URL(window.location.href);
    url.hash = 'analyze=' + encoded;
    return { url: url.toString(), truncated };
  }

  /* ── base64url pour une paire de GUID à comparer ── */
  function encodeComparePair(a, b) {
    const json = JSON.stringify({ a, b });
    return btoa(json).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function decodeComparePair(str) {
    try {
      let s = str.replace(/-/g, '+').replace(/_/g, '/');
      while (s.length % 4) s += '=';
      const obj = JSON.parse(atob(s));
      return (obj && typeof obj.a === 'string' && typeof obj.b === 'string') ? obj : null;
    } catch (e) {
      return null;
    }
  }

  function buildCompareShareLink(a, b) {
    const url = new URL(window.location.href);
    url.hash = 'compare=' + encodeComparePair(a, b);
    return url.toString();
  }

  /* ── base64url pour la graine d'un lot reproductible (version, count, seed, ts) ──
     seed est transporté en chaîne décimale (BigInt n'est pas JSON-sérialisable). */
  function encodeBatchSeed(seedState) {
    const payload = { version: seedState.version, count: seedState.count, seed: String(seedState.seed), ts: seedState.ts };
    return btoa(JSON.stringify(payload)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function decodeBatchSeed(str) {
    try {
      let s = str.replace(/-/g, '+').replace(/_/g, '/');
      while (s.length % 4) s += '=';
      const obj = JSON.parse(atob(s));
      if (!obj || typeof obj.seed !== 'string' || typeof obj.count !== 'number') return null;
      return obj;
    } catch (e) {
      return null;
    }
  }

  function buildBatchShareLink(seedState) {
    const url = new URL(window.location.href);
    url.hash = 'batch=' + encodeBatchSeed(seedState);
    return url.toString();
  }

  /* ── Fragment nu ("#decideur", "#generate", ...) — permet un lien profond
     simple depuis un article de blog vers un onglet précis, sans données à
     restaurer (contrairement à "decideur=...", qui restaure des réponses).
     Volontairement une liste blanche plutôt que "tout ce qui n'a pas de =",
     pour ne jamais confondre un futur préfixe de données avec un nom d'onglet. */
  const BARE_SECTION_NAMES = ['generate', 'batch', 'validate', 'analyzer', 'typedid', 'shortguid', 'compare', 'decideur', 'history', 'snippets'];

  /* ── Point d'entrée unique au chargement ── */
  function parseHash(rawHash) {
    if (!rawHash) return null;
    const hash = rawHash.startsWith('#') ? rawHash.slice(1) : rawHash;
    if (!hash) return null;

    if (BARE_SECTION_NAMES.includes(hash)) {
      return { type: 'section', section: hash };
    }

    if (hash.startsWith('decideur=')) {
      const answers = decodeAnswers(hash.slice('decideur='.length));
      return answers ? { type: 'decideur', answers } : null;
    }

    if (hash.startsWith('analyze=')) {
      const code = decodeAnalyzeCode(hash.slice('analyze='.length));
      return code !== null ? { type: 'analyze', code } : null;
    }

    if (hash.startsWith('compare=')) {
      const pair = decodeComparePair(hash.slice('compare='.length));
      return pair ? { type: 'compare', a: pair.a, b: pair.b } : null;
    }

    if (hash.startsWith('batch=')) {
      const seedState = decodeBatchSeed(hash.slice('batch='.length));
      return seedState ? { type: 'batch', seedState } : null;
    }

    const state = decodeState(hash);
    return state ? { type: 'generator', state } : null;
  }

  global.ShareLink = {
    encodeState, decodeState, buildShareLink,
    encodeAnswers, decodeAnswers, buildDecideurShareLink,
    encodeAnalyzeCode, decodeAnalyzeCode, buildAnalyzeShareLink,
    encodeComparePair, decodeComparePair, buildCompareShareLink,
    encodeBatchSeed, decodeBatchSeed, buildBatchShareLink,
    parseHash,
  };
})(window);