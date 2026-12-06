/** engine/parser.js — dépend de RegexTokenizer. */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory(require("./tokenizer.js"));
  } else {
    root.RegexParser = factory(root.RegexTokenizer);
  }
})(typeof window !== "undefined" ? window : globalThis, function (Tokenizer) {
  const { TokenType, tokenize } = Tokenizer;

const NodeType = Object.freeze({
  ALTERNATION: "Alternation", SEQUENCE: "Sequence", QUANTIFIED: "Quantified", GROUP: "Group",
  CHAR_CLASS: "CharClass", LITERAL: "Literal", DOT: "Dot", ANCHOR: "Anchor", BOUNDARY: "Boundary",
  ESCAPE_CLASS: "EscapeClass", ESCAPE_CHAR: "EscapeChar", ESCAPE_HEX: "EscapeHex",
  UNICODE_PROP: "UnicodeProp", CONTROL_ESCAPE: "ControlEscape", BACKREF: "Backref", ERROR: "Error",
});

const SEQUENCE_STOP_TOKENS = new Set([TokenType.ALTERNATION, TokenType.GROUP_CLOSE]);

class Parser {
  constructor(tokens, tokenizerErrors, pattern) { this.tokens = tokens; this.pos = 0; this.errors = [...tokenizerErrors]; this.pattern = pattern; }
  peek(offset = 0) { return this.tokens[this.pos + offset] || null; }
  next() { return this.tokens[this.pos++] || null; }
  atEnd() { return this.pos >= this.tokens.length; }
  addError(message, start, end) { this.errors.push({ message, start, end }); }

  parseProgram() {
    const ast = this.parseAlternation();
    if (!this.atEnd()) {
      const tok = this.peek();
      if (tok.type === TokenType.GROUP_CLOSE) {
        this.addError("Parenthèse fermante ')' sans ouverture correspondante", tok.start, tok.end);
        this.next();
        const rest = this.parseAlternation();
        return this.mergeAsSequence(ast, rest);
      }
      this.addError(`Token inattendu : ${tok.type}`, tok.start, tok.end);
    }
    return ast;
  }
  mergeAsSequence(a, b) {
    const elements = [];
    for (const node of [a, b]) { if (node.type === NodeType.SEQUENCE) elements.push(...node.elements); else elements.push(node); }
    return { type: NodeType.SEQUENCE, elements, start: elements[0]?.start ?? 0, end: elements[elements.length - 1]?.end ?? 0 };
  }
  parseAlternation() {
    const start = this.peek()?.start ?? 0;
    const branches = [this.parseSequence()];
    while (this.peek() && this.peek().type === TokenType.ALTERNATION) { this.next(); branches.push(this.parseSequence()); }
    if (branches.length === 1) return branches[0];
    return { type: NodeType.ALTERNATION, branches, start, end: branches[branches.length - 1].end };
  }
  parseSequence() {
    const elements = []; const start = this.peek()?.start ?? 0;
    while (this.peek() && !SEQUENCE_STOP_TOKENS.has(this.peek().type)) { const el = this.parseQuantified(); if (el) elements.push(el); }
    return { type: NodeType.SEQUENCE, elements, start, end: elements.length ? elements[elements.length - 1].end : start };
  }
  parseQuantified() {
    const tok = this.peek();
    if (tok.type === TokenType.QUANTIFIER) {
      this.addError(`Quantificateur '${this.pattern.slice(tok.start, tok.end)}' sans rien à répéter avant lui`, tok.start, tok.end);
      this.next();
      return { type: NodeType.ERROR, reason: "nothing-to-repeat", start: tok.start, end: tok.end };
    }
    const atom = this.parseAtom(); if (!atom) return null;
    const q = this.peek();
    if (q && q.type === TokenType.QUANTIFIER) {
      this.next();
      const { min, max, mode, base } = q.value;
      if (min > max) {
        this.addError(`Quantificateur invalide {${min},${max}} : le minimum dépasse le maximum`, q.start, q.end);
        return { type: NodeType.ERROR, reason: "invalid-quantifier-range", start: atom.start, end: q.end };
      }
      return { type: NodeType.QUANTIFIED, element: atom, min, max, mode, quantifierForm: base, start: atom.start, end: q.end };
    }
    return atom;
  }
  parseAtom() {
    const tok = this.next(); if (!tok) return null;
    switch (tok.type) {
      case TokenType.LITERAL: return { type: NodeType.LITERAL, value: tok.value, start: tok.start, end: tok.end };
      case TokenType.DOT: return { type: NodeType.DOT, start: tok.start, end: tok.end };
      case TokenType.ANCHOR_START: return { type: NodeType.ANCHOR, kind: "start", start: tok.start, end: tok.end };
      case TokenType.ANCHOR_END: return { type: NodeType.ANCHOR, kind: "end", start: tok.start, end: tok.end };
      case TokenType.ESCAPE_BOUNDARY: return { type: NodeType.BOUNDARY, negated: tok.value === "B", start: tok.start, end: tok.end };
      case TokenType.ESCAPE_CLASS: return { type: NodeType.ESCAPE_CLASS, kind: tok.value, start: tok.start, end: tok.end };
      case TokenType.ESCAPE_CHAR: return { type: NodeType.ESCAPE_CHAR, raw: tok.value.raw, value: tok.value.value, start: tok.start, end: tok.end };
      case TokenType.ESCAPE_HEX: return { type: NodeType.ESCAPE_HEX, kind: tok.value.kind, value: tok.value.value, start: tok.start, end: tok.end };
      case TokenType.ESCAPE_UNICODE_PROP: return { type: NodeType.UNICODE_PROP, negated: tok.value.negated, propName: tok.value.propName, start: tok.start, end: tok.end };
      case TokenType.ESCAPE_CONTROL: return { type: NodeType.CONTROL_ESCAPE, value: tok.value, start: tok.start, end: tok.end };
      case TokenType.ESCAPE_LITERAL: return { type: NodeType.LITERAL, value: tok.value, escaped: true, start: tok.start, end: tok.end };
      case TokenType.BACKREF_NUM: return { type: NodeType.BACKREF, kind: "numeric", ref: parseInt(tok.value, 10), start: tok.start, end: tok.end };
      case TokenType.BACKREF_NAMED: return { type: NodeType.BACKREF, kind: "named", ref: tok.value, start: tok.start, end: tok.end };
      case TokenType.CLASS_OPEN: return this.parseCharClass(tok);
      case TokenType.GROUP_OPEN: return this.parseGroup(tok);
      case TokenType.GROUP_CLOSE: this.pos -= 1; return null;
      case TokenType.ERROR: this.addError(`Séquence invalide : "${tok.value}"`, tok.start, tok.end); return { type: NodeType.ERROR, reason: "invalid-token", raw: tok.value, start: tok.start, end: tok.end };
      default: this.addError(`Token non géré par le parser : ${tok.type}`, tok.start, tok.end); return { type: NodeType.ERROR, reason: "unhandled-token", start: tok.start, end: tok.end };
    }
  }
  parseCharClass(openTok) {
    const items = [];
    while (this.peek() && this.peek().type !== TokenType.CLASS_CLOSE) {
      const t = this.next();
      switch (t.type) {
        case TokenType.CLASS_RANGE: {
          const { from, to } = t.value;
          if (from.codePointAt(0) > to.codePointAt(0)) { this.addError(`Intervalle de classe invalide '${from}-${to}' : ${from} vient après ${to}`, t.start, t.end); items.push({ type: NodeType.ERROR, reason: "invalid-range", start: t.start, end: t.end }); }
          else items.push({ type: "ClassRange", from, to, start: t.start, end: t.end });
          break;
        }
        case TokenType.LITERAL: items.push({ type: NodeType.LITERAL, value: t.value, start: t.start, end: t.end }); break;
        case TokenType.ESCAPE_CLASS: items.push({ type: NodeType.ESCAPE_CLASS, kind: t.value, start: t.start, end: t.end }); break;
        case TokenType.ESCAPE_CHAR: items.push({ type: NodeType.ESCAPE_CHAR, raw: t.value.raw, value: t.value.value, start: t.start, end: t.end }); break;
        case TokenType.ESCAPE_HEX: items.push({ type: NodeType.ESCAPE_HEX, kind: t.value.kind, value: t.value.value, start: t.start, end: t.end }); break;
        case TokenType.ESCAPE_UNICODE_PROP: items.push({ type: NodeType.UNICODE_PROP, negated: t.value.negated, propName: t.value.propName, start: t.start, end: t.end }); break;
        case TokenType.ESCAPE_LITERAL: items.push({ type: NodeType.LITERAL, value: t.value, escaped: true, start: t.start, end: t.end }); break;
        case TokenType.ERROR: this.addError(`Contenu de classe invalide : "${t.value}"`, t.start, t.end); items.push({ type: NodeType.ERROR, reason: "invalid-class-item", start: t.start, end: t.end }); break;
        default: this.addError(`Élément de classe non géré : ${t.type}`, t.start, t.end); items.push({ type: NodeType.ERROR, reason: "unhandled-class-item", start: t.start, end: t.end });
      }
    }
    const closeTok = this.next();
    if (!closeTok) this.addError("Classe de caractères non fermée", openTok.start, this.pattern.length);
    return { type: NodeType.CHAR_CLASS, negated: openTok.value.negated, items, start: openTok.start, end: closeTok ? closeTok.end : this.pattern.length };
  }
  parseGroup(openTok) {
    const body = this.parseAlternation();
    const closeTok = this.peek();
    if (closeTok && closeTok.type === TokenType.GROUP_CLOSE) {
      this.next();
      return { type: NodeType.GROUP, kind: openTok.value.kind, name: openTok.value.name, body, start: openTok.start, end: closeTok.end };
    }
    this.addError(`Groupe ouvert avec '${this.pattern.slice(openTok.start, openTok.end)}' jamais fermé`, openTok.start, openTok.end);
    return { type: NodeType.GROUP, kind: openTok.value.kind, name: openTok.value.name, body, unclosed: true, start: openTok.start, end: body.end };
  }
}

function parse(pattern) {
  const { tokens, errors: tokenizerErrors } = tokenize(pattern);
  const parser = new Parser(tokens, tokenizerErrors, pattern);
  const ast = parser.parseProgram();
  return { ast, errors: parser.errors };
}

  return { NodeType, parse };
});