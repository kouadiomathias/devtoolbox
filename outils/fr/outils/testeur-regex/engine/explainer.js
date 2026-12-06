/** engine/explainer.js — dépend de RegexParser. */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory(require("./parser.js"));
  } else {
    root.RegexExplainer = factory(root.RegexParser);
  }
})(typeof window !== "undefined" ? window : globalThis, function (ParserMod) {
  const { NodeType } = ParserMod;

const ESCAPE_CLASS_LABELS = { d: "un chiffre (0-9)", D: "un caractère qui N'EST PAS un chiffre", w: "un caractère de mot (lettre, chiffre ou underscore)", W: "un caractère qui N'EST PAS un caractère de mot", s: "un espace", S: "un caractère qui N'EST PAS un espace" };
const ESCAPE_CHAR_LABELS = { n: "un saut de ligne (\\n)", r: "un retour chariot (\\r)", t: "une tabulation (\\t)", f: "un saut de page (\\f)", v: "une tabulation verticale (\\v)", 0: "un caractère nul (\\0)" };
const GROUP_KIND_LABELS = {
  capturing: (n) => `groupe capturant #${n}`,
  "named-capturing": (n, name) => `groupe capturant nommé "${name}" (aussi accessible comme #${n})`,
  "non-capturing": () => `groupe (non capturé)`,
  "lookahead-positive": () => `lookahead positif — vérifie que la suite contient`,
  "lookahead-negative": () => `lookahead négatif — vérifie que la suite NE contient PAS`,
  "lookbehind-positive": () => `lookbehind positif — vérifie que juste avant se trouve`,
  "lookbehind-negative": () => `lookbehind négatif — vérifie que juste avant NE se trouve PAS`,
};

function quantifierPhrase(q) {
  let base;
  if (q.quantifierForm === "*") base = "zéro fois ou plus";
  else if (q.quantifierForm === "+") base = "une fois ou plus";
  else if (q.quantifierForm === "?") base = "zéro ou une fois (optionnel)";
  else if (q.min === q.max) base = `exactement ${q.min} fois`;
  else if (q.max === Infinity) base = `${q.min} fois ou plus`;
  else base = `entre ${q.min} et ${q.max} fois`;
  if (q.mode === "lazy") return `${base}, de façon paresseuse (s'arrête dès que possible)`;
  if (q.mode === "possessive") return `${base}, de façon possessive (aucun retour arrière)`;
  return `${base}, de façon gourmande (prend le maximum possible)`;
}

function escapeLabelText(node) {
  switch (node.type) {
    case NodeType.ESCAPE_CLASS: return ESCAPE_CLASS_LABELS[node.kind] || `\\${node.kind}`;
    case NodeType.ESCAPE_CHAR: return ESCAPE_CHAR_LABELS[node.raw] || node.value;
    case NodeType.ESCAPE_HEX: return `le caractère de code ${node.kind}${node.value}`;
    case NodeType.UNICODE_PROP: return `${node.negated ? "PAS " : ""}un caractère de la propriété Unicode "${node.propName}"`;
    case NodeType.CONTROL_ESCAPE: return `le caractère de contrôle Ctrl-${node.value}`;
    default: return "";
  }
}

function isPlainLiteral(node) { return node.type === NodeType.LITERAL; }
function groupConsecutiveLiterals(nodes) {
  const groups = []; let current = null;
  for (const node of nodes) {
    if (isPlainLiteral(node)) { if (current) current.push(node); else { current = [node]; groups.push(current); } }
    else { current = null; groups.push(node); }
  }
  return groups;
}

class ExplainerContext {
  constructor(redosFindings = []) { this.groupCounter = 0; this.redosFindings = redosFindings; }
  dangerFor(start, end) {
    const hit = this.redosFindings.find((f) => f.start <= start && f.end >= end);
    if (!hit) return null;
    return { kind: hit.kind, description: hit.description, verdict: hit.verification?.verdict, proof: hit.verification?.proof };
  }
}

function explainNode(node, ctx) {
  if (!node) return null;
  switch (node.type) {
    case NodeType.SEQUENCE: return explainSequence(node, ctx);
    case NodeType.ALTERNATION: {
      const branches = node.branches.map((b) => explainNode(b, ctx));
      return { label: `l'une de ces ${branches.length} options`, detail: `Le moteur essaie chaque option dans l'ordre et retient la première qui matche.`, start: node.start, end: node.end, danger: ctx.dangerFor(node.start, node.end), children: branches };
    }
    case NodeType.QUANTIFIED: {
      const inner = explainNode(node.element, ctx);
      return { label: `répété ${quantifierPhrase(node)}`, detail: null, start: node.start, end: node.end, danger: ctx.dangerFor(node.start, node.end), children: [inner] };
    }
    case NodeType.GROUP: {
      let groupNumber = null;
      const isCapturing = node.kind === "capturing" || node.kind === "named-capturing";
      if (isCapturing) { ctx.groupCounter += 1; groupNumber = ctx.groupCounter; }
      const labelFn = GROUP_KIND_LABELS[node.kind] || (() => `groupe (${node.kind})`);
      const label = labelFn(groupNumber, node.name);
      const child = explainNode(node.body, ctx);
      return { label: node.unclosed ? `${label} [⚠️ jamais fermé]` : label, detail: null, start: node.start, end: node.end, danger: ctx.dangerFor(node.start, node.end), children: [child] };
    }
    case NodeType.CHAR_CLASS: {
      const parts = node.items.map((item) => explainClassItem(item));
      return { label: `${node.negated ? "n'importe quel caractère SAUF" : "n'importe lequel de ces caractères"} : ${parts.join(", ")}`, detail: null, start: node.start, end: node.end, danger: null, children: [] };
    }
    case NodeType.LITERAL: return { label: `le caractère "${node.value}"`, detail: node.escaped ? `échappé pour être pris littéralement` : null, start: node.start, end: node.end, danger: null, children: [] };
    case NodeType.DOT: return { label: `n'importe quel caractère (sauf saut de ligne, sauf si le flag "s" est actif)`, detail: null, start: node.start, end: node.end, danger: null, children: [] };
    case NodeType.ANCHOR: return { label: node.kind === "start" ? `début de la chaîne (ou de ligne en mode multiligne)` : `fin de la chaîne (ou de ligne en mode multiligne)`, detail: `Ne consomme aucun caractère.`, start: node.start, end: node.end, danger: null, children: [] };
    case NodeType.BOUNDARY: return { label: node.negated ? `PAS une limite de mot` : `une limite de mot (\\b)`, detail: null, start: node.start, end: node.end, danger: null, children: [] };
    case NodeType.ESCAPE_CLASS: case NodeType.ESCAPE_CHAR: case NodeType.ESCAPE_HEX: case NodeType.UNICODE_PROP: case NodeType.CONTROL_ESCAPE:
      return { label: escapeLabelText(node), detail: null, start: node.start, end: node.end, danger: null, children: [] };
    case NodeType.BACKREF: return { label: node.kind === "numeric" ? `le même texte que le groupe capturant #${node.ref}` : `le même texte que le groupe nommé "${node.ref}"`, detail: null, start: node.start, end: node.end, danger: null, children: [] };
    case NodeType.ERROR: return { label: `⚠️ Erreur de syntaxe (${node.reason})`, detail: null, start: node.start, end: node.end, danger: null, children: [], isError: true };
    default: return { label: `(nœud non reconnu : ${node.type})`, detail: null, start: node.start, end: node.end, danger: null, children: [] };
  }
}

function explainClassItem(item) {
  if (item.type === "ClassRange") return `de "${item.from}" à "${item.to}"`;
  if (item.type === NodeType.LITERAL) return `"${item.value}"`;
  if (item.type === NodeType.ERROR) return `[⚠️ invalide]`;
  return escapeLabelText(item) || "?";
}

function explainSequence(node, ctx) {
  const groups = groupConsecutiveLiterals(node.elements);
  const children = groups.map((g) => {
    if (Array.isArray(g)) {
      const text = g.map((n) => n.value).join("");
      return { label: `le texte exact "${text}"`, detail: g.length > 1 ? `${g.length} caractères littéraux consécutifs` : null, start: g[0].start, end: g[g.length - 1].end, danger: ctx.dangerFor(g[0].start, g[g.length - 1].end), children: [] };
    }
    return explainNode(g, ctx);
  });
  if (children.length === 1) return children[0];
  return { label: `séquence de ${children.length} éléments, dans l'ordre`, detail: null, start: node.start, end: node.end, danger: ctx.dangerFor(node.start, node.end), children };
}

function explain(ast, redosFindings = []) { const ctx = new ExplainerContext(redosFindings); return explainNode(ast, ctx); }

  return { explain };
});