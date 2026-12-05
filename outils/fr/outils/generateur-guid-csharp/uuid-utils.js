/**
 * Module : uuid-utils.js
 * API exposée : window.UuidUtils
 *   generateUUIDv4(), generateUUIDv7(), generateByVersion(version),
 *   formatUUID(uuid, format, uppercase),
 *   detectGuidFormat(str), extractHex(str), inspectGuid(hex),
 *   hexToDotNetBytes(hex), dotNetBytesToHex(bytes),
 *   guidToShort(guidStr), shortToGuid(shortStr),
 *   compareGuids(aRaw, bRaw)
 *
 * Dépendances : window.I18n (uniquement à l'intérieur des fonctions,
 * jamais au chargement du module — voir i18n.js pour l'ordre de chargement).
 * Aucune dépendance au DOM : ce module est pur et testable en isolation
 * (voir tests/tests.html).
 */
(function (global) {
  'use strict';

  /* ── GÉNÉRATION UUID ── */
  function generateUUIDv4() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = Math.random() * 16 | 0;
      return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
    });
  }

  // UUID v7 — RFC 9562 : 48 bits timestamp ms (tri temporel) + version 7 + variant RFC + 74 bits aléatoires.
  // Équivalent JS de Guid.CreateVersion7() (.NET 9+).
  function generateUUIDv7() {
    const nowMs = Date.now();
    const timeHex = nowMs.toString(16).padStart(12, '0'); // 6 octets
    const rnd = (typeof crypto !== 'undefined' && crypto.getRandomValues)
      ? crypto.getRandomValues(new Uint8Array(10))
      : Array.from({ length: 10 }, () => Math.random() * 256 | 0);

    const bytes = new Uint8Array(16);
    for (let i = 0; i < 6; i++) bytes[i] = parseInt(timeHex.substr(i * 2, 2), 16);
    bytes[6] = 0x70 | (rnd[0] & 0x0f);      // version 7 (0111) + 4 bits aléatoires
    bytes[7] = rnd[1];                       // 8 bits aléatoires
    bytes[8] = 0x80 | (rnd[2] & 0x3f);      // variant RFC (10) + 6 bits aléatoires
    for (let i = 9; i < 16; i++) bytes[i] = rnd[i - 6];

    const hex = Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
  }

  function generateByVersion(version) {
    return version === 'v7' ? generateUUIDv7() : generateUUIDv4();
  }

  /* ── GÉNÉRATION À SEED (lots reproductibles/partageables uniquement) ──
     splitmix64 : état 64 bits via BigInt, implémentation standard. Utilisé
     SEULEMENT par la fonctionnalité "Partager ce lot" de l'onglet Lot, pour
     qu'un lien reproduise exactement le même lot. Un seed 64 bits rend le
     brute-force non pertinent en pratique pour cet usage (données de test/démo
     partageables), mais ce n'est PAS un CSPRNG : ne jamais l'utiliser pour des
     identifiants sensibles (jetons, secrets). La génération simple/par défaut
     (generateUUIDv4/v7 ci-dessus) continue d'utiliser crypto.getRandomValues
     et n'est pas concernée par cette distinction. */
  function createSeededRng(seedBigInt) {
    let state = BigInt.asUintN(64, seedBigInt);
    return function next32() {
      state = BigInt.asUintN(64, state + 0x9E3779B97F4A7C15n);
      let z = state;
      z = BigInt.asUintN(64, (z ^ (z >> 30n)) * 0xBF58476D1CE4E5B9n);
      z = BigInt.asUintN(64, (z ^ (z >> 27n)) * 0x94D049BB133111EBn);
      z = z ^ (z >> 31n);
      return Number(BigInt.asUintN(32, z));
    };
  }

  function randomSeed64() {
    const arr = new Uint32Array(2);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(arr);
    else { arr[0] = (Math.random() * 0xffffffff) >>> 0; arr[1] = (Math.random() * 0xffffffff) >>> 0; }
    return (BigInt(arr[0]) << 32n) | BigInt(arr[1]);
  }

  function generateUUIDv4Seeded(rng) {
    const bytes = new Uint8Array(16);
    for (let i = 0; i < 16; i += 4) {
      const w = rng();
      bytes[i] = (w >>> 24) & 0xff; bytes[i + 1] = (w >>> 16) & 0xff; bytes[i + 2] = (w >>> 8) & 0xff; bytes[i + 3] = w & 0xff;
    }
    bytes[6] = 0x40 | (bytes[6] & 0x0f); // version 4
    bytes[8] = 0x80 | (bytes[8] & 0x3f); // variant RFC
    const hex = Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
  }

  function generateUUIDv7Seeded(rng, timestampMs) {
    const timeHex = timestampMs.toString(16).padStart(12, '0');
    const bytes = new Uint8Array(16);
    for (let i = 0; i < 6; i++) bytes[i] = parseInt(timeHex.substr(i * 2, 2), 16);
    const w1 = rng(), w2 = rng(), w3 = rng();
    const rnd = [(w1>>>24)&0xff,(w1>>>16)&0xff,(w1>>>8)&0xff,w1&0xff,(w2>>>24)&0xff,(w2>>>16)&0xff,(w2>>>8)&0xff,w2&0xff,(w3>>>24)&0xff,(w3>>>16)&0xff];
    bytes[6] = 0x70 | (rnd[0] & 0x0f);
    bytes[7] = rnd[1];
    bytes[8] = 0x80 | (rnd[2] & 0x3f);
    for (let i = 9; i < 16; i++) bytes[i] = rnd[i - 6];
    const hex = Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
  }

  function generateBatchFromSeed({ version, count, seed, ts }) {
    const rng = createSeededRng(BigInt(seed));
    const baseTs = ts || Date.now();
    return Array.from({ length: count }, (_, i) =>
      version === 'v7' ? generateUUIDv7Seeded(rng, baseTs + i) : generateUUIDv4Seeded(rng)
    );
  }

  /* ── FORMATAGE UUID ── */
  function formatUUID(uuid, format, uppercase) {
    const lower = uuid.toLowerCase();
    const hex = lower.replace(/-/g, '');
    let result;
    switch (format) {
      case 'D': result = lower; break;
      case 'N': result = hex; break;
      case 'B': result = `{${lower}}`; break;
      case 'P': result = `(${lower})`; break;
      case 'X': {
        const a = hex.slice(0, 8), b = hex.slice(8, 12), c = hex.slice(12, 16);
        const bytes = hex.slice(16).match(/.{2}/g).map(x => `0x${x}`).join(',');
        result = `{0x${a},0x${b},0x${c},{${bytes}}}`;
        break;
      }
      default: result = lower;
    }
    return uppercase ? result.toUpperCase() : result;
  }

  /* ── VALIDATION GUID ── */
  function detectGuidFormat(str) {
    const s = str.trim();
    if (/^\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}$/i.test(s)) return { valid: true, format: 'B' };
    if (/^\([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\)$/i.test(s)) return { valid: true, format: 'P' };
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)) return { valid: true, format: 'D' };
    if (/^[0-9a-f]{32}$/i.test(s)) return { valid: true, format: 'N' };
    if (/^\{0x[0-9a-f]{8},0x[0-9a-f]{4},0x[0-9a-f]{4},\{/i.test(s)) return { valid: true, format: 'X' };
    return { valid: false, format: null };
  }

  function extractHex(str) {
    const s = str.trim();
    if (/^\{0x/i.test(s)) {
      const matches = s.match(/0x([0-9a-f]{2,8})/gi) || [];
      let hex = '';
      matches.forEach((m, i) => {
        const val = m.slice(2);
        if (i === 0) hex += val.padStart(8, '0');
        else if (i === 1) hex += val.padStart(4, '0');
        else if (i === 2) hex += val.padStart(4, '0');
        else hex += val.padStart(2, '0');
      });
      return hex.slice(0, 32);
    }
    return s.replace(/[^0-9a-f]/gi, '');
  }

  // Inspecteur — décode version RFC, variant, et le timestamp encodé si v1 ou v7
  function inspectGuid(hex) {
    const i18n = global.I18n && global.I18n.fr ? global.I18n.fr.variant : null;
    const versionNibble = parseInt(hex[12], 16);
    const variantByte = parseInt(hex.substr(16, 2), 16);
    let variant, variantCode;
    if ((variantByte & 0xc0) === 0x80) { variant = i18n ? i18n.rfc : 'RFC 4122 / 9562 (standard)'; variantCode = 'rfc'; }
    else if ((variantByte & 0xe0) === 0xc0) { variant = i18n ? i18n.ms : 'Microsoft (rétrocompatible, ancien COM)'; variantCode = 'ms'; }
    else if ((variantByte & 0x80) === 0x00) { variant = i18n ? i18n.ncs : 'NCS (obsolète, pré-RFC)'; variantCode = 'ncs'; }
    else { variant = i18n ? i18n.reserved : 'réservé / futur'; variantCode = 'reserved'; }

    // variantCode est indépendant de la langue (contrairement à `variant`, qui est
    // le libellé traduit) — c'est ce que script.js doit utiliser pour une condition,
    // jamais une comparaison de texte sur `variant`.
    const info = { version: versionNibble, variant, variantCode, timestamp: null };

    if (versionNibble === 7) {
      const ms = parseInt(hex.slice(0, 12), 16);
      info.timestamp = new Date(ms);
    } else if (versionNibble === 1) {
      // v1 : 100-ns depuis 1582-10-15, champs réassemblés dans l'ordre time_low|time_mid|time_hi
      const timeLow = hex.slice(0, 8);
      const timeMid = hex.slice(8, 12);
      const timeHi = hex.slice(13, 16); // 3 nibbles après le nibble de version
      const ticksHex = timeHi + timeMid + timeLow;
      const ticks = BigInt('0x' + ticksHex);
      const GREGORIAN_OFFSET_MS = 12219292800000n; // ms entre 1582-10-15 et 1970-01-01
      const ms = Number(ticks / 10000n - GREGORIAN_OFFSET_MS);
      if (ms > 0 && ms < 4102444800000) info.timestamp = new Date(ms); // borne raisonnable (< an 2100)
    }
    return info;
  }

  function pluralFr(n, singular, plural) { return `${n} ${n === 1 ? singular : plural}`; }

  // Formate un écart de temps en français ("il y a 3 jours", "dans 2 minutes").
  // Pure (prend `now` en paramètre plutôt que Date.now() en dur) pour rester testable.
  function relativeTimeFr(date, now) {
    const ref = now || new Date();
    const diffMs = ref.getTime() - date.getTime();
    const future = diffMs < 0;
    const absMs = Math.abs(diffMs);
    const sec = Math.round(absMs / 1000);
    const min = Math.round(sec / 60);
    const hr = Math.round(min / 60);
    const day = Math.round(hr / 24);
    let text;
    if (sec < 60) text = pluralFr(sec, 'seconde', 'secondes');
    else if (min < 60) text = pluralFr(min, 'minute', 'minutes');
    else if (hr < 24) text = pluralFr(hr, 'heure', 'heures');
    else text = pluralFr(day, 'jour', 'jours');
    return future ? `dans ${text}` : `il y a ${text}`;
  }

  /* ── ORDRE D'OCTETS .NET (Guid.ToByteArray / new Guid(byte[])) ──
     Documenté par Microsoft : les 3 premiers groupes (4, 2, 2 octets) sont inversés
     (little-endian) par rapport à la représentation en chaîne ; les 2 derniers groupes
     (2 + 6 octets) restent dans le même ordre. C'est la source n°1 des bugs de tri
     GUID entre .NET et un stockage "standard" (SQL Server CLUSTERED, Postgres, etc.). */
  function hexToDotNetBytes(hex) {
    const b = [];
    for (let i = 0; i < 32; i += 2) b.push(parseInt(hex.substr(i, 2), 16));
    return new Uint8Array([
      b[3], b[2], b[1], b[0],   // Data1 (4 octets) inversé
      b[5], b[4],               // Data2 (2 octets) inversé
      b[7], b[6],               // Data3 (2 octets) inversé
      b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15], // Data4 (8 octets) inchangé
    ]);
  }

  function dotNetBytesToHex(bytes) {
    const h = i => bytes[i].toString(16).padStart(2, '0');
    return h(3) + h(2) + h(1) + h(0) + h(5) + h(4) + h(7) + h(6)
         + h(8) + h(9) + h(10) + h(11) + h(12) + h(13) + h(14) + h(15);
  }

  /* ── GUID COURT (Base64 URL-safe, 22 car.) ── */
  function guidToShort(guidStr) {
    const errs = global.I18n && global.I18n.fr ? global.I18n.fr.errors : null;
    const hex = guidStr.trim().toLowerCase().replace(/[^0-9a-f]/g, '');
    if (hex.length !== 32) throw new Error(errs ? errs.shortGuidInvalidLength : 'GUID invalide — 32 caractères hexadécimaux attendus.');
    const bytes = hexToDotNetBytes(hex);
    const binary = String.fromCharCode(...bytes);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function shortToGuid(shortStr) {
    const errs = global.I18n && global.I18n.fr ? global.I18n.fr.errors : null;
    let s = shortStr.trim().replace(/-/g, '+').replace(/_/g, '/');
    if (s.length !== 22) throw new Error(errs ? errs.shortInvalidLength : 'Chaîne courte invalide — 22 caractères attendus.');
    while (s.length % 4) s += '=';
    const binary = atob(s);
    if (binary.length !== 16) throw new Error(errs ? errs.shortDecodeInvalid : 'Décodage invalide — ne correspond pas à 16 octets.');
    const bytes = new Uint8Array(16);
    for (let i = 0; i < 16; i++) bytes[i] = binary.charCodeAt(i);
    const hex = dotNetBytesToHex(bytes);
    return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
  }

  /* ── ORDRE DE TRI SQL SERVER RÉEL (type `uniqueidentifier`) ──
     Permutation exacte utilisée par SqlGuid.Compare() dans le runtime .NET
     (rgiGuidOrder — confirmé sur le code source officiel, dotnet/runtime
     PR #72549 et microsoft/referencesource SQLGuid.cs) :
       new byte[16] { 10, 11, 12, 13, 14, 15, 8, 9, 6, 7, 4, 5, 0, 1, 2, 3 }
     Appliquée au tableau d'octets .NET (ToByteArray()), puis comparée
     octet par octet dans cet ordre — AUCUNE inversion supplémentaire à
     l'intérieur des groupes (certaines sources, dont un blog souvent cité,
     décrivent à tort une inversion "droite à gauche" des 2 derniers
     groupes ; le code source ne fait qu'une permutation simple). */
  const SQL_GUID_ORDER = [10, 11, 12, 13, 14, 15, 8, 9, 6, 7, 4, 5, 0, 1, 2, 3];

  function sqlServerOrderBytes(dotNetBytes) {
    const out = new Uint8Array(16);
    for (let i = 0; i < 16; i++) out[i] = dotNetBytes[SQL_GUID_ORDER[i]];
    return out;
  }

  /* ── COMPARATEUR DE 2 GUID ── */
  function compareGuids(aRaw, bRaw) {
    const errs = global.I18n && global.I18n.fr ? global.I18n.fr.errors : null;
    const normalize = s => s.trim().toLowerCase().replace(/[^0-9a-f]/g, '');
    const hexA = normalize(aRaw), hexB = normalize(bRaw);
    if (hexA.length !== 32 || hexB.length !== 32) {
      throw new Error(errs ? errs.compareBothRequired : 'Les deux champs doivent contenir un GUID valide (32 caractères hexadécimaux).');
    }
    const logicallyEqual = hexA === hexB; // Guid == en C# compare la valeur, insensible à la casse
    const strictStringEqual = aRaw.trim() === bRaw.trim(); // comparaison de chaîne brute, sensible à la casse/format

    const bytesA = hexToDotNetBytes(hexA), bytesB = hexToDotNetBytes(hexB);

    // Tri .NET (Guid.CompareTo) : compare l'ordre d'octets interne .NET, pas la chaîne affichée
    let dotNetOrder = 0;
    for (let i = 0; i < 16 && dotNetOrder === 0; i++) dotNetOrder = bytesA[i] - bytesB[i];

    // Tri "chaîne"/CHAR(36) standard : compare la représentation hexadécimale canonique telle qu'affichée
    const stringOrder = hexA < hexB ? -1 : hexA > hexB ? 1 : 0;

    // Tri SQL Server réel (type uniqueidentifier) : permutation rgiGuidOrder puis comparaison octet par octet
    const sqlA = sqlServerOrderBytes(bytesA), sqlB = sqlServerOrderBytes(bytesB);
    let sqlServerOrder = 0;
    for (let i = 0; i < 16 && sqlServerOrder === 0; i++) sqlServerOrder = sqlA[i] - sqlB[i];

    const signs = [Math.sign(dotNetOrder), Math.sign(stringOrder), Math.sign(sqlServerOrder)];
    const allOrdersAgree = signs.every(s => s === signs[0]);

    return {
      logicallyEqual, strictStringEqual, dotNetOrder, stringOrder, sqlServerOrder,
      orderDiffers: Math.sign(dotNetOrder) !== Math.sign(stringOrder), // conservé pour compat (ordre .NET vs chaîne)
      sqlOrderDiffers: Math.sign(sqlServerOrder) !== Math.sign(stringOrder), // le cas qui compte le plus en pratique
      allOrdersAgree,
    };
  }

  global.UuidUtils = {
    generateUUIDv4, generateUUIDv7, generateByVersion, formatUUID,
    detectGuidFormat, extractHex, inspectGuid, relativeTimeFr,
    createSeededRng, randomSeed64, generateUUIDv4Seeded, generateUUIDv7Seeded, generateBatchFromSeed,
    hexToDotNetBytes, dotNetBytesToHex, sqlServerOrderBytes,
    guidToShort, shortToGuid, compareGuids,
  };
})(window);