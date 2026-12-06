/** engine/analyzer.js — dépend de RegexParser. Version navigateur (Web Worker). */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory(require("./parser.js"));
  } else {
    root.RegexAnalyzer = factory(root.RegexParser);
  }
})(typeof window !== "undefined" ? window : globalThis, function (ParserMod) {
  const { NodeType, parse } = ParserMod;

function getChildren(node) {
  if (node.type === NodeType.SEQUENCE) return node.elements;
  if (node.type === NodeType.ALTERNATION) return node.branches;
  if (node.type === NodeType.GROUP) return [node.body];
  if (node.type === NodeType.QUANTIFIED) return [node.element];
  return [];
}

function isUnbounded(quantified) { return quantified.max === Infinity || quantified.max === null; }

function findInnerUnboundedQuantified(node) {
  if (!node) return null;
  if (node.type === NodeType.QUANTIFIED && isUnbounded(node)) return node;
  for (const child of getChildren(node)) { const found = findInnerUnboundedQuantified(child); if (found) return found; }
  return null;
}

function sampleChar(node) {
  if (!node) return "a";
  switch (node.type) {
    case NodeType.LITERAL: return node.value;
    case NodeType.DOT: return "a";
    case NodeType.ESCAPE_CLASS:
      if (node.kind === "d") return "1"; if (node.kind === "w") return "a"; if (node.kind === "s") return " "; return "a";
    case NodeType.CHAR_CLASS: {
      const first = node.items[0]; if (!first) return "a";
      if (first.type === "ClassRange") return first.from;
      if (first.type === NodeType.LITERAL) return first.value;
      return sampleChar(first);
    }
    case NodeType.QUANTIFIED: return sampleChar(node.element);
    case NodeType.GROUP: return sampleChar(node.body);
    case NodeType.SEQUENCE: return sampleChar(node.elements[0]);
    case NodeType.ALTERNATION: return sampleChar(node.branches[0]);
    default: return "a";
  }
}

// ---------------------------------------------------------------------------
// Chaînes d'attaque réalistes : pour exploiter un nœud dangereux, la chaîne doit
// d'abord faire ARRIVER le moteur jusqu'à lui (ex : [0-9]+(a+)+b exige un chiffre
// avant les « a », sinon le motif échoue tout de suite et rien n'explose).
// ---------------------------------------------------------------------------
const ESCAPE_SAMPLES = { d: "1", D: "a", w: "a", W: "-", s: " ", S: "a" };

function classHasChar(node, c) {
  return node.items.some((it) => {
    if (it.type === "ClassRange") return c >= it.from && c <= it.to;
    if (it.type === NodeType.LITERAL) return c === it.value;
    if (it.type === NodeType.ESCAPE_CLASS) return new RegExp("^\\" + it.kind + "$").test(c);
    if (it.type === NodeType.ESCAPE_CHAR) return c === it.value;
    return false;
  });
}

/** Un texte que le nœud accepte (déterministe, première alternative, quantificateurs répétés 2 à 3 fois). */
function sampleMatchText(node) {
  switch (node.type) {
    case NodeType.SEQUENCE: return node.elements.map(sampleMatchText).join("");
    case NodeType.ALTERNATION: return sampleMatchText(node.branches[0]);
    case NodeType.GROUP: return /^look/.test(node.kind) ? "" : sampleMatchText(node.body);
    case NodeType.QUANTIFIED: {
      const n = node.max === Infinity ? Math.max(node.min, 3) : Math.min(Math.max(node.min, 2), node.max);
      return sampleMatchText(node.element).repeat(n);
    }
    case NodeType.LITERAL: return node.value;
    case NodeType.DOT: return "a";
    case NodeType.ESCAPE_CLASS: return ESCAPE_SAMPLES[node.kind] || "a";
    case NodeType.ESCAPE_CHAR: return node.value;
    case NodeType.ESCAPE_HEX: { try { return String.fromCodePoint(parseInt(node.value, 16)); } catch (e) { return ""; } }
    case NodeType.CHAR_CLASS: {
      if (!node.negated && node.items.length) {
        const it = node.items[0];
        if (it.type === "ClassRange") return it.from;
        if (it.type === NodeType.LITERAL) return it.value;
        if (it.type === NodeType.ESCAPE_CLASS) return ESCAPE_SAMPLES[it.kind] || "a";
      }
      const candidates = ["a", "1", "_", "-", " ", "A", "."];
      return (node.negated ? candidates.find((c) => !classHasChar(node, c)) : candidates.find((c) => classHasChar(node, c))) || "a";
    }
    default: return ""; // ancres, limites, backreferences, lookarounds
  }
}

function containsNode(root, target) {
  if (root === target) return true;
  return getChildren(root).some((c) => containsNode(c, target));
}

/** Texte qui fait arriver le moteur jusqu'à `target` : un échantillon de tout ce qui le précède, à chaque niveau. */
function attackPrefixFor(root, target) {
  if (root === target) return "";
  if (root.type === NodeType.SEQUENCE) {
    for (let i = 0; i < root.elements.length; i++) {
      if (containsNode(root.elements[i], target)) return root.elements.slice(0, i).map(sampleMatchText).join("") + attackPrefixFor(root.elements[i], target);
    }
    return "";
  }
  if (root.type === NodeType.ALTERNATION) {
    for (const b of root.branches) if (containsNode(b, target)) return attackPrefixFor(b, target);
    return "";
  }
  if (root.type === NodeType.GROUP) return containsNode(root.body, target) ? attackPrefixFor(root.body, target) : "";
  if (root.type === NodeType.QUANTIFIED) return containsNode(root.element, target) ? attackPrefixFor(root.element, target) : "";
  return "";
}

function flattenToLiteral(node) {
  if (node.type === NodeType.LITERAL) return node.value;
  if (node.type === NodeType.SEQUENCE) { let out = ""; for (const el of node.elements) { const lit = flattenToLiteral(el); if (lit === null) return null; out += lit; } return out; }
  return null;
}

function findStructuralCandidates(ast) {
  const candidates = [];
  function visit(node) {
    if (!node) return;
    if (node.type === NodeType.QUANTIFIED && isUnbounded(node)) {
      if (node.element.type === NodeType.GROUP) {
        const inner = findInnerUnboundedQuantified(node.element.body);
        if (inner) {
          candidates.push({
            kind: "nested-quantifier", outerNode: node, innerNode: inner, start: node.start, end: node.end,
            attackChar: sampleChar(inner), attackPrefix: attackPrefixFor(ast, node),
            description: `Quantificateur non borné imbriqué dans un groupe lui-même non borné : "${node.quantifierForm}" contient "${inner.quantifierForm}". Une même sous-chaîne peut être découpée d'un nombre exponentiel de façons.`,
          });
        }
      }
      const body = node.element.type === NodeType.GROUP ? node.element.body : node.element;
      if (body && body.type === NodeType.ALTERNATION) {
        const literals = body.branches.map(flattenToLiteral);
        for (let i = 0; i < literals.length; i++) for (let j = i + 1; j < literals.length; j++) {
          const a = literals[i], b = literals[j]; if (a === null || b === null) continue;
          if (a === b || a.startsWith(b) || b.startsWith(a)) {
            candidates.push({ kind: "ambiguous-alternation", outerNode: node, start: node.start, end: node.end, attackChar: a[0] || b[0] || "a", attackPrefix: attackPrefixFor(ast, node), description: `Branches d'alternation ambiguës répétées : "${a}" et "${b}" peuvent matcher la même sous-chaîne de plusieurs façons différentes.` });
          }
        }
      }
    }
    for (const child of getChildren(node)) visit(child);
  }
  visit(ast);
  return candidates;
}

// -- Web Worker navigateur pour le timing isolé --
const REDOS_WORKER_SOURCE = `
self.onmessage = function (e) {
  var source = e.data.source, flags = e.data.flags, testString = e.data.testString;
  try {
    var re = new RegExp(source, flags);
    var t0 = performance.now();
    re.test(testString);
    var t1 = performance.now();
    self.postMessage({ elapsedMs: t1 - t0 });
  } catch (err) {
    self.postMessage({ error: err.message });
  }
};
`;

let _redosWorkerUrl = null;
function getRedosWorkerUrl() {
  if (!_redosWorkerUrl) {
    const blob = new Blob([REDOS_WORKER_SOURCE], { type: "application/javascript" });
    _redosWorkerUrl = URL.createObjectURL(blob);
  }
  return _redosWorkerUrl;
}

function runTimed(source, flags, testString, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const worker = new Worker(getRedosWorkerUrl());
    const timer = setTimeout(() => { if (settled) return; settled = true; worker.terminate(); resolve({ timedOut: true, elapsedMs: timeoutMs }); }, timeoutMs);
    worker.onmessage = (e) => { if (settled) return; settled = true; clearTimeout(timer); worker.terminate(); resolve({ timedOut: false, elapsedMs: e.data.elapsedMs, error: e.data.error }); };
    worker.onerror = (err) => { if (settled) return; settled = true; clearTimeout(timer); resolve({ timedOut: false, elapsedMs: -1, error: err.message }); };
    worker.postMessage({ source, flags, testString });
  });
}

async function verifyEmpirically(pattern, flags, candidate, { lengths = [10, 15, 20, 25, 30], timeoutMs = 300 } = {}) {
  const measurements = []; const char = candidate.attackChar || "a";
  for (const len of lengths) {
    const attackString = (candidate.attackPrefix || "") + char.repeat(len) + "\u0000";
    const result = await runTimed(pattern, flags, attackString, timeoutMs);
    measurements.push({ length: len, ...result });
    if (result.timedOut) break;
  }
  const timedOutAt = measurements.find((m) => m.timedOut);
  if (timedOutAt) return { verdict: "confirmed-catastrophic", measurements, proof: `Timeout (>${timeoutMs}ms) atteint dès une chaîne de ${timedOutAt.length} caractères.` };
  let maxRatio = 1;
  for (let i = 1; i < measurements.length; i++) { const prev = measurements[i - 1], cur = measurements[i]; if (prev.elapsedMs > 0.01) maxRatio = Math.max(maxRatio, cur.elapsedMs / prev.elapsedMs); }
  if (maxRatio > 3) return { verdict: "confirmed-polynomial", measurements, proof: `Le temps d'exécution est multiplié par ${maxRatio.toFixed(1)}x pour seulement +5 caractères de chaîne piège.` };
  return { verdict: "inconclusive", measurements, proof: `Reste rapide (<${timeoutMs}ms) jusqu'à ${lengths[lengths.length - 1]} caractères testés — pattern structurellement suspect mais non confirmé dangereux à ces longueurs.` };
}

async function analyzeRedos(pattern, flags = "") {
  const { ast, errors } = parse(pattern);
  if (errors.length > 0) return { findings: [], parseErrors: errors };
  const candidates = findStructuralCandidates(ast);
  const findings = [];
  for (const candidate of candidates) { const verification = await verifyEmpirically(pattern, flags, candidate); findings.push({ ...candidate, verification }); }
  return { findings, parseErrors: [] };
}

  return { analyzeRedos, findStructuralCandidates, verifyEmpirically, runTimed, sampleChar, sampleMatchText, attackPrefixFor };
});