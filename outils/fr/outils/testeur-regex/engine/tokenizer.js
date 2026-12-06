/** engine/tokenizer.js — aucune logique modifiée par rapport au moteur validé. */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory();
  } else {
    root.RegexTokenizer = factory();
  }
})(typeof window !== "undefined" ? window : globalThis, function () {

const TokenType = Object.freeze({
  LITERAL: "LITERAL", DOT: "DOT", ANCHOR_START: "ANCHOR_START", ANCHOR_END: "ANCHOR_END",
  ALTERNATION: "ALTERNATION", GROUP_OPEN: "GROUP_OPEN", GROUP_CLOSE: "GROUP_CLOSE",
  QUANTIFIER: "QUANTIFIER", CLASS_OPEN: "CLASS_OPEN", CLASS_CLOSE: "CLASS_CLOSE",
  CLASS_RANGE: "CLASS_RANGE", ESCAPE_CLASS: "ESCAPE_CLASS", ESCAPE_BOUNDARY: "ESCAPE_BOUNDARY",
  ESCAPE_CHAR: "ESCAPE_CHAR", ESCAPE_HEX: "ESCAPE_HEX", ESCAPE_UNICODE_PROP: "ESCAPE_UNICODE_PROP",
  ESCAPE_CONTROL: "ESCAPE_CONTROL", ESCAPE_LITERAL: "ESCAPE_LITERAL", BACKREF_NUM: "BACKREF_NUM",
  BACKREF_NAMED: "BACKREF_NAMED", ERROR: "ERROR",
});

const META_ESCAPE_CLASS = new Set(["d", "D", "w", "W", "s", "S"]);
const META_ESCAPE_CHAR = { n: "\n", r: "\r", t: "\t", f: "\f", v: "\v", "0": "\0" };

function tokenize(pattern) {
  const tokens = []; const errors = []; let i = 0; const len = pattern.length; let classDepth = 0;
  const push = (type, value, start, end) => tokens.push({ type, value, start, end });
  const pushError = (message, start, end) => { errors.push({ message, start, end }); push(TokenType.ERROR, pattern.slice(start, end), start, end); };

  while (i < len) {
    const c = pattern[i]; const start = i;
    if (c === "\\") {
      if (i + 1 >= len) { pushError("Backslash final sans caractère à échapper", start, i + 1); i += 1; continue; }
      const next = pattern[i + 1];
      if (next === "k" && pattern[i + 2] === "<") {
        const closeIdx = pattern.indexOf(">", i + 3);
        if (closeIdx === -1) { pushError("Backreference nommée \\k<...> non terminée", start, len); i = len; }
        else { push(TokenType.BACKREF_NAMED, pattern.slice(i + 3, closeIdx), start, closeIdx + 1); i = closeIdx + 1; }
        continue;
      }
      if ((next === "p" || next === "P") && pattern[i + 2] === "{") {
        const closeIdx = pattern.indexOf("}", i + 3);
        if (closeIdx === -1) { pushError(`\\${next}{...} non terminé`, start, len); i = len; }
        else { push(TokenType.ESCAPE_UNICODE_PROP, { negated: next === "P", propName: pattern.slice(i + 3, closeIdx) }, start, closeIdx + 1); i = closeIdx + 1; }
        continue;
      }
      if (next === "x") {
        const hex = pattern.slice(i + 2, i + 4);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) { push(TokenType.ESCAPE_HEX, { kind: "x", value: hex }, start, i + 4); i += 4; }
        else { pushError("\\x attend exactement 2 chiffres hexadécimaux", start, i + 2); i += 2; }
        continue;
      }
      if (next === "u" && pattern[i + 2] === "{") {
        const closeIdx = pattern.indexOf("}", i + 3);
        if (closeIdx === -1) { pushError("\\u{...} non terminé", start, len); i = len; }
        else { push(TokenType.ESCAPE_HEX, { kind: "u+", value: pattern.slice(i + 3, closeIdx) }, start, closeIdx + 1); i = closeIdx + 1; }
        continue;
      }
      if (next === "u") {
        const hex = pattern.slice(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) { push(TokenType.ESCAPE_HEX, { kind: "u", value: hex }, start, i + 6); i += 6; }
        else { pushError("\\u attend exactement 4 chiffres hexadécimaux", start, i + 2); i += 2; }
        continue;
      }
      if (next === "c" && i + 2 < len) { push(TokenType.ESCAPE_CONTROL, pattern[i + 2], start, i + 3); i += 3; continue; }
      if (!classDepth && /[1-9]/.test(next)) {
        let j = i + 1; while (j < len && /[0-9]/.test(pattern[j])) j++;
        push(TokenType.BACKREF_NUM, pattern.slice(i + 1, j), start, j); i = j; continue;
      }
      if (!classDepth && (next === "b" || next === "B")) { push(TokenType.ESCAPE_BOUNDARY, next, start, i + 2); i += 2; continue; }
      if (META_ESCAPE_CLASS.has(next)) { push(TokenType.ESCAPE_CLASS, next, start, i + 2); i += 2; continue; }
      if (Object.prototype.hasOwnProperty.call(META_ESCAPE_CHAR, next)) { push(TokenType.ESCAPE_CHAR, { raw: next, value: META_ESCAPE_CHAR[next] }, start, i + 2); i += 2; continue; }
      push(TokenType.ESCAPE_LITERAL, next, start, i + 2); i += 2; continue;
    }

    if (classDepth > 0) {
      if (c === "]") { push(TokenType.CLASS_CLOSE, "]", start, i + 1); classDepth -= 1; i += 1; continue; }
      if (pattern[i + 1] === "-" && i + 2 < len && pattern[i + 2] !== "]") { push(TokenType.CLASS_RANGE, { from: c, to: pattern[i + 2] }, start, i + 3); i += 3; continue; }
      push(TokenType.LITERAL, c, start, i + 1); i += 1; continue;
    }

    switch (c) {
      case "[": { const negated = pattern[i + 1] === "^"; push(TokenType.CLASS_OPEN, { negated }, start, i + (negated ? 2 : 1)); i += negated ? 2 : 1; classDepth += 1; continue; }
      case "]": push(TokenType.LITERAL, "]", start, i + 1); i += 1; continue;
      case ".": push(TokenType.DOT, ".", start, i + 1); i += 1; continue;
      case "^": push(TokenType.ANCHOR_START, "^", start, i + 1); i += 1; continue;
      case "$": push(TokenType.ANCHOR_END, "$", start, i + 1); i += 1; continue;
      case "|": push(TokenType.ALTERNATION, "|", start, i + 1); i += 1; continue;
      case "(": {
        if (pattern[i + 1] === "?") {
          if (pattern[i + 2] === ":") { push(TokenType.GROUP_OPEN, { kind: "non-capturing" }, start, i + 3); i += 3; continue; }
          if (pattern[i + 2] === "=") { push(TokenType.GROUP_OPEN, { kind: "lookahead-positive" }, start, i + 3); i += 3; continue; }
          if (pattern[i + 2] === "!") { push(TokenType.GROUP_OPEN, { kind: "lookahead-negative" }, start, i + 3); i += 3; continue; }
          if (pattern[i + 2] === "<" && pattern[i + 3] === "=") { push(TokenType.GROUP_OPEN, { kind: "lookbehind-positive" }, start, i + 4); i += 4; continue; }
          if (pattern[i + 2] === "<" && pattern[i + 3] === "!") { push(TokenType.GROUP_OPEN, { kind: "lookbehind-negative" }, start, i + 4); i += 4; continue; }
          if (pattern[i + 2] === "<") {
            const closeIdx = pattern.indexOf(">", i + 3);
            if (closeIdx === -1) { pushError("Groupe nommé (?<...> non terminé", start, len); i = len; continue; }
            push(TokenType.GROUP_OPEN, { kind: "named-capturing", name: pattern.slice(i + 3, closeIdx) }, start, closeIdx + 1); i = closeIdx + 1; continue;
          }
          pushError("Syntaxe de groupe (?...) non reconnue", start, i + 2); i += 2; continue;
        }
        push(TokenType.GROUP_OPEN, { kind: "capturing" }, start, i + 1); i += 1; continue;
      }
      case ")": push(TokenType.GROUP_CLOSE, ")", start, i + 1); i += 1; continue;
      case "*": case "+": case "?": {
        i = consumeQuantifierSuffix(pattern, i + 1, (mode, end) => push(TokenType.QUANTIFIER, { base: c, min: c === "+" ? 1 : 0, max: c === "?" ? 1 : Infinity, mode }, start, end));
        continue;
      }
      case "{": {
        const match = /^\{(\d+)(,(\d*)?)?\}/.exec(pattern.slice(i));
        if (match) {
          const min = parseInt(match[1], 10); const hasComma = match[2] !== undefined;
          const max = !hasComma ? min : (match[3] ? parseInt(match[3], 10) : Infinity);
          const braceEnd = i + match[0].length;
          i = consumeQuantifierSuffix(pattern, braceEnd, (mode, end) => push(TokenType.QUANTIFIER, { base: "{}", min, max, mode }, start, end));
          continue;
        }
        push(TokenType.LITERAL, "{", start, i + 1); i += 1; continue;
      }
      default: push(TokenType.LITERAL, c, start, i + 1); i += 1; continue;
    }
  }
  if (classDepth > 0) errors.push({ message: "Classe de caractères [...] non fermée", start: len, end: len });
  return { tokens, errors };
}

function consumeQuantifierSuffix(pattern, pos, emit) {
  if (pattern[pos] === "?") { emit("lazy", pos + 1); return pos + 1; }
  if (pattern[pos] === "+") { emit("possessive", pos + 1); return pos + 1; }
  emit("greedy", pos); return pos;
}

  return { TokenType, tokenize };
});