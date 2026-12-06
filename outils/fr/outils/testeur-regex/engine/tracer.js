/**
 * engine/tracer.js — dépend de RegexParser (NodeType, parse).
 *
 * Correctifs appliqués (voir historique) :
 * 1. maxSteps configurable (défaut 100 000, était 20 000 en dur) — au-delà,
 *    TraceLimitError interne, rattrapée par traceMatch() qui retourne
 *    { matched: null, truncated: true, stepsRecorded, ... } au lieu de
 *    planter ou de retourner un simple "pas de match" trompeur.
 * 2. Lookaround positif (lookahead/lookbehind) : les groupes capturants
 *    INTERNES sont désormais propagés vers la suite du match, comme le
 *    fait le moteur natif JS (ex: /(?=(a))a/.exec('a')[1] === 'a').
 *    Lookaround négatif : jamais de propagation (comportement natif aussi).
 * 3. Quantificateur possessif ("++", "*+", "?+", "{n,m}+") : consommation
 *    gourmande puis verrouillage total — aucun retour en arrière n'est
 *    jamais tenté, même si la suite du pattern échoue ensuite.
 * 4. maxInputLength (défaut 1000) : rejette explicitement une chaîne de
 *    test trop longue plutôt que de risquer de figer le navigateur.
 */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory(require("./parser.js"));
  } else {
    root.RegexTracer = factory(root.RegexParser);
  }
})(typeof window !== "undefined" ? window : globalThis, function (ParserMod) {
  const { NodeType, parse } = ParserMod;

  function isWordChar(ch) { return ch !== undefined && /[A-Za-z0-9_]/.test(ch); }

  // Un backtracking engine réel sans mémoïsation peut lui-même exploser en
  // nombre de tentatives sur un pattern catastrophique — précisément ce que
  // l'Analyzer détecte par ailleurs. D'où le budget de pas, avec abandon
  // explicite plutôt que silencieux ou fatal.
  class TraceLimitError extends Error {}

  function assignGroupNumbers(ast) {
    let counter = 0; const numberOf = new Map(); const nameOf = new Map();
    function visit(node) {
      if (!node) return;
      if (node.type === NodeType.GROUP && (node.kind === "capturing" || node.kind === "named-capturing")) {
        counter += 1; numberOf.set(node, counter);
        if (node.kind === "named-capturing") nameOf.set(node.name, counter);
      }
      for (const child of getChildren(node)) visit(child);
    }
    visit(ast);
    return { numberOf, nameOf, total: counter };
  }

  function getChildren(node) {
    if (node.type === NodeType.SEQUENCE) return node.elements;
    if (node.type === NodeType.ALTERNATION) return node.branches;
    if (node.type === NodeType.GROUP) return [node.body];
    if (node.type === NodeType.QUANTIFIED) return [node.element];
    return [];
  }

  class TraceEngine {
    constructor(pattern, flags, input, { maxSteps = 100000 } = {}) {
      this.pattern = pattern; this.flags = flags; this.input = input;
      this.ignoreCase = flags.includes("i"); this.multiline = flags.includes("m"); this.dotAll = flags.includes("s");
      this.trace = []; this.stepId = 0; this.furthest = { pos: -1, node: null };
      this.maxSteps = maxSteps;
      this.truncated = false;
      this._numberOf = new Map(); this._nameOf = new Map();
    }

    // `captures` = état des captures au moment de l'étape. C'est une RÉFÉRENCE
    // (pas une copie) : les tableaux de captures ne sont jamais modifiés sur
    // place (matchGroup en crée un nouveau), donc l'instantané reste exact
    // et ne coûte presque rien en mémoire.
    log(entry, captures) {
      if (this.trace.length >= this.maxSteps) {
        this.truncated = true;
        throw new TraceLimitError();
      }
      this.trace.push({ id: this.stepId++, ...entry, captures });
    }

    // Numéros des groupes capturants contenus dans un nœud (mis en cache).
    groupsInside(node) {
      if (!this._innerCache) this._innerCache = new Map();
      if (this._innerCache.has(node)) return this._innerCache.get(node);
      const out = [];
      const walk = (n) => { if (!n) return; const num = this._numberOf.get(n); if (num) out.push(num); getChildren(n).forEach(walk); };
      walk(node);
      this._innerCache.set(node, out);
      return out;
    }

    // Comme en JavaScript natif : à chaque itération d'un quantificateur, les
    // groupes contenus dans l'élément répété repartent de « non capturé ».
    resetInner(node, captures) {
      const inner = this.groupsInside(node);
      if (!inner.length) return captures;
      const copy = captures.slice();
      inner.forEach((n) => { copy[n] = undefined; });
      return copy;
    }

    trackFurthest(pos, node) { if (pos > this.furthest.pos) this.furthest = { pos, node }; }

    eqChar(a, b) {
      if (a === undefined || b === undefined) return false;
      return this.ignoreCase ? a.toLowerCase() === b.toLowerCase() : a === b;
    }

    matchNode(node, pos, captures, k) {
      if (!node) return k(pos, captures);
      const nodeSpan = { nodeType: node.type, srcStart: node.start, srcEnd: node.end };

      switch (node.type) {
        case NodeType.SEQUENCE: return this.matchSequence(node.elements, 0, pos, captures, k);
        case NodeType.ALTERNATION: return this.matchAlternation(node.branches, 0, pos, captures, k, nodeSpan);
        case NodeType.QUANTIFIED: return this.matchQuantified(node, pos, captures, k);
        case NodeType.GROUP: return this.matchGroup(node, pos, captures, k);

        case NodeType.LITERAL: {
          const ch = this.input[pos]; this.trackFurthest(pos, node);
          if (this.eqChar(ch, node.value)) { this.log({ ...nodeSpan, action: "match", inputPos: pos, consumed: ch }, captures); return k(pos + 1, captures); }
          this.log({ ...nodeSpan, action: "fail", inputPos: pos, expected: node.value, found: ch }, captures); return null;
        }
        case NodeType.DOT: {
          const ch = this.input[pos]; this.trackFurthest(pos, node);
          const ok = ch !== undefined && (this.dotAll || ch !== "\n");
          if (ok) { this.log({ ...nodeSpan, action: "match", inputPos: pos, consumed: ch }, captures); return k(pos + 1, captures); }
          this.log({ ...nodeSpan, action: "fail", inputPos: pos, found: ch }, captures); return null;
        }
        case NodeType.ANCHOR: {
          let ok = node.kind === "start" ? (pos === 0 || (this.multiline && this.input[pos - 1] === "\n")) : (pos === this.input.length || (this.multiline && this.input[pos] === "\n"));
          this.log({ ...nodeSpan, action: ok ? "match" : "fail", inputPos: pos, zeroWidth: true }, captures);
          return ok ? k(pos, captures) : null;
        }
        case NodeType.BOUNDARY: {
          const before = isWordChar(this.input[pos - 1]); const after = isWordChar(this.input[pos]);
          const isBoundary = before !== after; const ok = node.negated ? !isBoundary : isBoundary;
          this.log({ ...nodeSpan, action: ok ? "match" : "fail", inputPos: pos, zeroWidth: true }, captures);
          return ok ? k(pos, captures) : null;
        }
        case NodeType.ESCAPE_CLASS: {
          const ch = this.input[pos]; this.trackFurthest(pos, node);
          const ok = ch !== undefined && this.charMatchesEscapeClass(ch, node.kind);
          this.log({ ...nodeSpan, action: ok ? "match" : "fail", inputPos: pos, found: ch }, captures);
          return ok ? k(pos + 1, captures) : null;
        }
        case NodeType.ESCAPE_CHAR: {
          const ch = this.input[pos]; this.trackFurthest(pos, node);
          const ok = this.eqChar(ch, node.value);
          this.log({ ...nodeSpan, action: ok ? "match" : "fail", inputPos: pos, found: ch }, captures);
          return ok ? k(pos + 1, captures) : null;
        }
        case NodeType.ESCAPE_HEX: {
          const ch = this.input[pos]; this.trackFurthest(pos, node);
          const target = String.fromCodePoint(parseInt(node.value, 16));
          const ok = this.eqChar(ch, target);
          this.log({ ...nodeSpan, action: ok ? "match" : "fail", inputPos: pos, found: ch }, captures);
          return ok ? k(pos + 1, captures) : null;
        }
        case NodeType.CONTROL_ESCAPE: {
          const ch = this.input[pos]; const code = node.value.toUpperCase().charCodeAt(0) - 64; const target = String.fromCharCode(code);
          const ok = ch === target;
          this.log({ ...nodeSpan, action: ok ? "match" : "fail", inputPos: pos, found: ch }, captures);
          return ok ? k(pos + 1, captures) : null;
        }
        case NodeType.UNICODE_PROP: {
          const ch = this.input[pos]; this.trackFurthest(pos, node);
          let ok = false;
          if (ch !== undefined) { try { const probe = new RegExp(`^\\${node.negated ? "P" : "p"}{${node.propName}}$`, "u"); ok = probe.test(ch); } catch (e) { ok = false; } }
          this.log({ ...nodeSpan, action: ok ? "match" : "fail", inputPos: pos, found: ch }, captures);
          return ok ? k(pos + 1, captures) : null;
        }
        case NodeType.CHAR_CLASS: {
          const ch = this.input[pos]; this.trackFurthest(pos, node);
          const ok = ch !== undefined && this.charInClass(ch, node);
          this.log({ ...nodeSpan, action: ok ? "match" : "fail", inputPos: pos, found: ch }, captures);
          return ok ? k(pos + 1, captures) : null;
        }
        case NodeType.BACKREF: {
          const num = node.kind === "numeric" ? node.ref : this._nameOf.get(node.ref);
          const captured = captures[num];
          if (captured === undefined) { this.log({ ...nodeSpan, action: "match", inputPos: pos, note: "groupe non capturé -> chaîne vide" }, captures); return k(pos, captures); }
          const slice = this.input.slice(pos, pos + captured.length);
          const ok = this.ignoreCase ? slice.toLowerCase() === captured.toLowerCase() : slice === captured;
          this.log({ ...nodeSpan, action: ok ? "match" : "fail", inputPos: pos, expected: captured, found: slice }, captures);
          return ok ? k(pos + captured.length, captures) : null;
        }
        case NodeType.ERROR: throw new Error("Impossible de tracer un pattern invalide (nœud Error présent).");
        default: throw new Error(`Type de nœud non supporté par le tracer : ${node.type}`);
      }
    }

    matchSequence(elements, idx, pos, captures, k) {
      if (idx >= elements.length) return k(pos, captures);
      return this.matchNode(elements[idx], pos, captures, (pos2, captures2) => this.matchSequence(elements, idx + 1, pos2, captures2, k));
    }

    matchAlternation(branches, idx, pos, captures, k, nodeSpan) {
      if (idx >= branches.length) return null;
      this.log({ ...nodeSpan, action: "try-branch", branchIndex: idx, inputPos: pos }, captures);
      const r = this.matchNode(branches[idx], pos, captures, k);
      if (r !== null) return r;
      this.log({ ...nodeSpan, action: "backtrack-branch", branchIndex: idx, inputPos: pos }, captures);
      return this.matchAlternation(branches, idx + 1, pos, captures, k, nodeSpan);
    }

    matchQuantified(node, pos, captures, k) {
      const nodeSpan = { nodeType: node.type, srcStart: node.start, srcEnd: node.end };
      const { element, min, max, mode } = node;

      // -- Possessif : consommation gourmande, puis verrouillage total.
      // Aucun appel à la continuation tant que le nombre maximal de
      // répétitions possibles n'est pas atteint, et surtout : si la
      // continuation échoue ensuite, ON NE REDONNE JAMAIS de répétition.
      // C'est la différence fondamentale avec "greedy" (qui, lui, cède du
      // terrain répétition par répétition si la suite échoue).
      if (mode === "possessive") {
        let count = 0; let curPos = pos; let curCaptures = captures;
        while (count < max) {
          this.log({ ...nodeSpan, action: "quantifier-attempt", count, inputPos: curPos, mode: "possessive" }, curCaptures);
          const r = this.matchNode(element, curPos, this.resetInner(element, curCaptures), (pos2, captures2) => ({ pos: pos2, captures: captures2 }));
          if (r === null) break; // plus rien à consommer, on s'arrête là — jamais de retour en arrière
          if (r.pos === curPos) break; // garde anti-boucle-infinie (répétition à largeur nulle)
          curPos = r.pos; curCaptures = r.captures; count += 1;
        }
        if (count < min) return null; // pas assez de répétitions : échec direct, pas de rattrapage possible
        return k(curPos, curCaptures); // un seul essai de continuation, définitif
      }

      const tryElementThen = (count, atPos, atCaptures, cont) =>
        this.matchNode(element, atPos, this.resetInner(element, atCaptures), (pos2, captures2) => {
          if (pos2 === atPos) return null; // garde anti-boucle-infinie
          return cont(count + 1, pos2, captures2);
        });

      if (mode === "greedy") {
        const attempt = (count, atPos, atCaptures) => {
          this.log({ ...nodeSpan, action: "quantifier-attempt", count, inputPos: atPos, mode: "greedy" }, atCaptures);
          if (count < max) {
            const r = tryElementThen(count, atPos, atCaptures, attempt);
            if (r !== null) return r;
            this.log({ ...nodeSpan, action: "quantifier-give-back", count, inputPos: atPos }, atCaptures);
          }
          if (count >= min) return k(atPos, atCaptures);
          return null;
        };
        return attempt(0, pos, captures);
      }

      // lazy
      const attempt = (count, atPos, atCaptures) => {
        this.log({ ...nodeSpan, action: "quantifier-attempt", count, inputPos: atPos, mode: "lazy" }, atCaptures);
        if (count >= min) {
          const r = k(atPos, atCaptures);
          if (r !== null) return r;
          this.log({ ...nodeSpan, action: "quantifier-expand", count, inputPos: atPos }, atCaptures);
        }
        if (count < max) return tryElementThen(count, atPos, atCaptures, attempt);
        return null;
      };
      return attempt(0, pos, captures);
    }

    matchGroup(node, pos, captures, k) {
      const nodeSpan = { nodeType: node.type, srcStart: node.start, srcEnd: node.end, kind: node.kind };

      if (node.kind === "lookahead-positive" || node.kind === "lookahead-negative") {
        this.log({ ...nodeSpan, action: "lookaround-check", inputPos: pos }, captures);
        // On capture les groupes internes produits par le corps du
        // lookahead — nécessaires pour les propager en cas de succès
        // positif (comportement natif JS : /(?=(a))a/.exec('a')[1]==='a').
        let resultCaptures = null;
        const matched = this.matchNode(node.body, pos, captures, (pos2, captures2) => { resultCaptures = captures2; return true; }) === true;
        const ok = node.kind === "lookahead-positive" ? matched : !matched;
        // Positif réussi -> on propage les captures internes ; négatif -> jamais
        // (le corps a échoué à matcher, donc rien n'a été "vraiment" capturé).
        const nextCaptures = ok && node.kind === "lookahead-positive" ? resultCaptures : captures;
        this.log({ ...nodeSpan, action: ok ? "match" : "fail", inputPos: pos, zeroWidth: true }, nextCaptures);
        if (!ok) return null;
        return k(pos, nextCaptures);
      }

      if (node.kind === "lookbehind-positive" || node.kind === "lookbehind-negative") {
        this.log({ ...nodeSpan, action: "lookaround-check", inputPos: pos }, captures);
        let matched = false; let resultCaptures = null;
        for (let p0 = pos; p0 >= 0 && !matched; p0--) {
          const r = this.matchNode(node.body, p0, captures, (endPos, captures2) => {
            if (endPos !== pos) return null;
            resultCaptures = captures2;
            return true;
          });
          if (r === true) matched = true;
        }
        const ok = node.kind === "lookbehind-positive" ? matched : !matched;
        const nextCaptures = ok && node.kind === "lookbehind-positive" ? resultCaptures : captures;
        this.log({ ...nodeSpan, action: ok ? "match" : "fail", inputPos: pos, zeroWidth: true }, nextCaptures);
        if (!ok) return null;
        return k(pos, nextCaptures);
      }

      // capturing / non-capturing / named-capturing
      const groupNumber = this._numberOf.get(node);
      return this.matchNode(node.body, pos, captures, (pos2, captures2) => {
        let newCaptures = captures2;
        if (groupNumber) {
          newCaptures = captures2.slice(); newCaptures[groupNumber] = this.input.slice(pos, pos2);
          this.log({ ...nodeSpan, action: "group-capture", inputPos: pos2, from: pos, groupNumber, groupName: node.name || null, value: newCaptures[groupNumber] }, newCaptures);
        }
        return k(pos2, newCaptures);
      });
    }

    charMatchesEscapeClass(ch, kind) {
      switch (kind) { case "d": return /[0-9]/.test(ch); case "D": return !/[0-9]/.test(ch); case "w": return isWordChar(ch); case "W": return !isWordChar(ch); case "s": return /\s/.test(ch); case "S": return !/\s/.test(ch); default: return false; }
    }

    charInClass(ch, node) {
      let hit = false;
      for (const item of node.items) {
        if (item.type === "ClassRange") {
          const testCh = this.ignoreCase ? ch.toLowerCase() : ch; const from = this.ignoreCase ? item.from.toLowerCase() : item.from; const to = this.ignoreCase ? item.to.toLowerCase() : item.to;
          if (testCh >= from && testCh <= to) { hit = true; break; }
          if (this.ignoreCase) { const testChU = ch.toUpperCase(); if (testChU >= item.from.toUpperCase() && testChU <= item.to.toUpperCase()) { hit = true; break; } }
        } else if (item.type === NodeType.LITERAL) { if (this.eqChar(ch, item.value)) { hit = true; break; } }
        else if (item.type === NodeType.ESCAPE_CLASS) { if (this.charMatchesEscapeClass(ch, item.kind)) { hit = true; break; } }
        else if (item.type === NodeType.ESCAPE_CHAR) { if (this.eqChar(ch, item.value)) { hit = true; break; } }
      }
      return node.negated ? !hit : hit;
    }
  }

  /**
   * Trace un match "ancré" à startPos (comme le flag sticky 'y' natif).
   * @param {string} pattern
   * @param {string} flags
   * @param {string} input
   * @param {number} [startPos=0]
   * @param {{maxSteps?: number, maxInputLength?: number}} [options]
   */
  function traceMatch(pattern, flags, input, startPos = 0, options = {}) {
    const { maxSteps = 100000, maxInputLength = 1000 } = options;

    if (input.length > maxInputLength) {
      return {
        matched: null,
        error: `Chaîne de test trop longue (${input.length} caractères, limite ${maxInputLength}) — le debug pas-à-pas pourrait figer le navigateur sur une chaîne aussi longue. Réduisez la chaîne, ou passez explicitement { maxInputLength } si vous savez ce que vous faites.`,
      };
    }

    const { ast, errors } = parse(pattern);
    if (errors.length > 0) return { error: "Pattern invalide, impossible de tracer.", parseErrors: errors };

    const engine = new TraceEngine(pattern, flags, input, { maxSteps });
    const { numberOf, nameOf } = assignGroupNumbers(ast);
    engine._numberOf = numberOf; engine._nameOf = nameOf;

    let result;
    try {
      result = engine.matchNode(ast, startPos, [], (pos, captures) => ({ endPos: pos, captures }));
    } catch (e) {
      if (e instanceof TraceLimitError) {
        return {
          matched: null,
          truncated: true,
          stepsRecorded: engine.maxSteps,
          startPos,
          furthestReached: engine.furthest.pos,
          furthestNode: engine.furthest.node ? { type: engine.furthest.node.type, srcStart: engine.furthest.node.start, srcEnd: engine.furthest.node.end } : null,
          trace: engine.trace,
        };
      }
      // Le tracer est récursif : un texte long peut dépasser la pile d'appels du
      // moteur JS (la limite dépend du navigateur). On renvoie un résultat
      // d'erreur explicite plutôt que de laisser l'exception remonter.
      if (e && e.name === "RangeError" && /call stack/i.test(String(e.message))) {
        return {
          matched: null,
          stackOverflow: true,
          error: "Pile d'appels dépassée : ce texte est trop long pour le debug pas-à-pas avec ce motif (le traceur est récursif et votre navigateur limite la profondeur). Raccourcissez le texte de test.",
          startPos,
          furthestReached: engine.furthest.pos,
          trace: engine.trace,
        };
      }
      throw e;
    }

    if (result === null) {
      return { matched: false, startPos, furthestReached: engine.furthest.pos, furthestNode: engine.furthest.node ? { type: engine.furthest.node.type, srcStart: engine.furthest.node.start, srcEnd: engine.furthest.node.end } : null, trace: engine.trace };
    }
    return { matched: true, startPos, endPos: result.endPos, match: input.slice(startPos, result.endPos), captures: result.captures, groupNames: Object.fromEntries(nameOf), trace: engine.trace };
  }

  return { traceMatch };
});