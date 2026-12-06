/**
 * engine/optimizer.js — dépend de RegexParser (NodeType, parse) et
 * RegexAnalyzer (runTimed, sampleChar), pour la preuve ReDoS des fixes.
 *
 * Correctifs appliqués (voir historique) :
 * - BUG 1 : ruleCollapseNestedQuantifier et ruleAlternationToCharClass ne
 *   suppriment plus jamais un groupe capturant/nommé — elles préservent
 *   toujours les parenthèses pour ces cas, ne collapsant entièrement que
 *   les groupes non-capturants. Les lookarounds ne sont jamais touchés,
 *   ni comme groupe englobant, ni comme atome interne quantifié.
 * - BUG 2 : verifyEquivalence compare désormais l'intégralité du résultat
 *   exec() (index, tous les groupes, groupes nommés), plus un fuzzing
 *   structuré (répétitions, paires alternées, monocaractères, chaîne vide)
 *   en plus de l'aléatoire — et renvoie un counterExample détaillé.
 */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory(require("./parser.js"), require("./analyzer.js"), require("./tracer.js"));
  } else {
    root.RegexOptimizer = factory(root.RegexParser, root.RegexAnalyzer, root.RegexTracer);
  }
})(typeof window !== "undefined" ? window : globalThis, function (ParserMod, AnalyzerMod, TracerMod) {
  const { NodeType, parse } = ParserMod;
  const { runTimed, sampleChar, sampleMatchText, attackPrefixFor } = AnalyzerMod;
  const ATTACK_LEN = 30; // assez long pour que le motif dangereux dépasse le délai de 300 ms
  // Le traceur sert aux métriques de gain. S'il n'est pas chargé (ancienne page),
  // les métriques sont simplement absentes : l'optimiseur fonctionne comme avant.
  const traceMatch = TracerMod && typeof TracerMod.traceMatch === "function" ? TracerMod.traceMatch : null;

  const OPT_NEEDS_ESCAPE_OUTSIDE_CLASS = new Set([".", "*", "+", "?", "^", "$", "{", "}", "(", ")", "|", "[", "]", "\\", "/"]);
  const OPT_NEEDS_ESCAPE_IN_CLASS = new Set(["]", "\\", "^", "-"]);
  function escapeLiteral(ch, inClass) { const set = inClass ? OPT_NEEDS_ESCAPE_IN_CLASS : OPT_NEEDS_ESCAPE_OUTSIDE_CLASS; return set.has(ch) ? "\\" + ch : ch; }

  function isLookaroundKind(kind) {
    return kind === "lookahead-positive" || kind === "lookahead-negative" || kind === "lookbehind-positive" || kind === "lookbehind-negative";
  }

  function quantifierSuffix(node) {
    let s;
    if (node.quantifierForm === "{}") s = node.min === node.max ? `{${node.min}}` : node.max === Infinity ? `{${node.min},}` : `{${node.min},${node.max}}`;
    else s = node.quantifierForm;
    if (node.mode === "lazy") s += "?"; if (node.mode === "possessive") s += "+";
    return s;
  }

  function stringifyClassItem(item) {
    if (item.type === "ClassRange") return `${escapeLiteral(item.from, true)}-${escapeLiteral(item.to, true)}`;
    if (item.type === NodeType.LITERAL) return escapeLiteral(item.value, true);
    if (item.type === NodeType.ESCAPE_CLASS) return `\\${item.kind}`;
    if (item.type === NodeType.ESCAPE_CHAR) return `\\${item.raw}`;
    if (item.type === NodeType.UNICODE_PROP) return `\\${item.negated ? "P" : "p"}{${item.propName}}`;
    return "";
  }

  function stringify(node, originalPattern) {
    switch (node.type) {
      case NodeType.SEQUENCE: return node.elements.map((n) => stringify(n, originalPattern)).join("");
      case NodeType.ALTERNATION: return node.branches.map((n) => stringify(n, originalPattern)).join("|");
      case NodeType.QUANTIFIED: return stringify(node.element, originalPattern) + quantifierSuffix(node);
      case NodeType.GROUP: {
        const prefix = node.kind === "capturing" ? "(" : node.kind === "non-capturing" ? "(?:" : node.kind === "named-capturing" ? `(?<${node.name}>` : node.kind === "lookahead-positive" ? "(?=" : node.kind === "lookahead-negative" ? "(?!" : node.kind === "lookbehind-positive" ? "(?<=" : node.kind === "lookbehind-negative" ? "(?<!" : "(";
        return prefix + stringify(node.body, originalPattern) + ")";
      }
      case NodeType.CHAR_CLASS: return "[" + (node.negated ? "^" : "") + node.items.map(stringifyClassItem).join("") + "]";
      case NodeType.LITERAL: return escapeLiteral(node.value, false);
      case NodeType.DOT: return ".";
      case NodeType.ANCHOR: return node.kind === "start" ? "^" : "$";
      case NodeType.BOUNDARY: return node.negated ? "\\B" : "\\b";
      case NodeType.ESCAPE_CLASS: return `\\${node.kind}`;
      case NodeType.ESCAPE_CHAR: return `\\${node.raw}`;
      case NodeType.ESCAPE_HEX: return node.kind === "x" ? `\\x${node.value}` : node.kind === "u" ? `\\u${node.value}` : `\\u{${node.value}}`;
      case NodeType.UNICODE_PROP: return `\\${node.negated ? "P" : "p"}{${node.propName}}`;
      case NodeType.CONTROL_ESCAPE: return `\\c${node.value}`;
      case NodeType.BACKREF: return node.kind === "numeric" ? `\\${node.ref}` : `\\k<${node.ref}>`;
      default: return originalPattern.slice(node.start, node.end);
    }
  }

  function spliceRewrite(pattern, node, replacementText) { return pattern.slice(0, node.start) + replacementText + pattern.slice(node.end); }

  function getChildrenGeneric(node) {
    if (node.type === NodeType.SEQUENCE) return node.elements;
    if (node.type === NodeType.ALTERNATION) return node.branches;
    if (node.type === NodeType.GROUP) return [node.body];
    if (node.type === NodeType.QUANTIFIED) return [node.element];
    return [];
  }

  function collectAlphabet(node, set = new Set()) {
    if (!node) return set;
    switch (node.type) {
      case NodeType.LITERAL: set.add(node.value); break;
      case NodeType.ESCAPE_CLASS:
        if (node.kind === "d") "0123456789".split("").forEach((c) => set.add(c));
        else if (node.kind === "w") "abcABC012_".split("").forEach((c) => set.add(c));
        else if (node.kind === "s") [" ", "\t"].forEach((c) => set.add(c));
        else set.add("a");
        break;
      case NodeType.CHAR_CLASS:
        for (const item of node.items) {
          if (item.type === "ClassRange") { const from = item.from.codePointAt(0); const to = Math.min(item.to.codePointAt(0), from + 5); for (let c = from; c <= to; c++) set.add(String.fromCodePoint(c)); }
          else collectAlphabet(item, set);
        }
        break;
      case NodeType.DOT: set.add("a").add("1").add(" "); break;
      default: for (const child of getChildrenGeneric(node)) collectAlphabet(child, set);
    }
    return set;
  }

  function randomString(alphabet, maxLen) {
    const arr = Array.from(alphabet.size ? alphabet : new Set(["a", "b"]));
    const len = Math.floor(Math.random() * (maxLen + 1));
    let out = ""; for (let i = 0; i < len; i++) out += arr[Math.floor(Math.random() * arr.length)];
    return out;
  }

  // ---------------------------------------------------------------------
  // Fuzzing structuré : catégories de chaînes connues pour révéler les
  // divergences de groupes capturants que l'aléatoire pur peut manquer
  // (paires alternées en particulier — voir le cas (a+)+(b) vs a+(b)).
  // ---------------------------------------------------------------------
  function generateStructuredTestStrings(alphabet, repeatUpTo = 6) {
    const arr = Array.from(alphabet.size ? alphabet : new Set(["a", "b"]));
    const strings = new Set([""]);
    arr.forEach((c) => strings.add(c)); // monocaractères
    // Répétitions d'un même caractère, jusqu'à la plus grande borne de quantificateur du motif
    // (sinon {13,15} ne serait jamais exercé par des chaînes de 6 caractères).
    arr.forEach((c) => { for (let n = 2; n <= repeatUpTo; n++) strings.add(c.repeat(n)); });
    if (arr.length >= 2) {
      const pairReps = Math.min(10, Math.max(3, Math.ceil(repeatUpTo / 2)));
      for (let i = 0; i < arr.length; i++) {
        for (let j = 0; j < arr.length; j++) {
          if (i === j) continue;
          const pair = arr[i] + arr[j];
          for (let r = 2; r <= pairReps; r++) strings.add(pair.repeat(r)); // paires alternées, ex: "abab"
        }
      }
    }
    return strings;
  }

  /** Compare l'intégralité de deux résultats exec() : index, tous les groupes, groupes nommés. */
  function compareMatches(mOrig, mNew) {
    if (mOrig === null && mNew === null) return { equal: true };
    if (mOrig === null || mNew === null) {
      return { equal: false, reason: mOrig === null ? "l'original ne matche pas, le réécrit matche" : "l'original matche, le réécrit ne matche pas" };
    }
    if (mOrig.index !== mNew.index) return { equal: false, reason: `index de départ différent : ${mOrig.index} vs ${mNew.index}` };
    if (mOrig[0] !== mNew[0]) return { equal: false, reason: `texte du match complet différent : ${JSON.stringify(mOrig[0])} vs ${JSON.stringify(mNew[0])}` };
    if (mOrig.length !== mNew.length) return { equal: false, reason: `nombre de groupes capturants différent : ${mOrig.length - 1} vs ${mNew.length - 1}` };
    for (let i = 1; i < mOrig.length; i++) {
      const a = mOrig[i] ?? undefined, b = mNew[i] ?? undefined;
      if (a !== b) return { equal: false, reason: `groupe #${i} différent : ${JSON.stringify(a)} vs ${JSON.stringify(b)}` };
    }
    const namesOrig = mOrig.groups ? Object.keys(mOrig.groups) : [];
    const namesNew = mNew.groups ? Object.keys(mNew.groups) : [];
    for (const name of new Set([...namesOrig, ...namesNew])) {
      const a = (mOrig.groups && mOrig.groups[name]) ?? undefined;
      const b = (mNew.groups && mNew.groups[name]) ?? undefined;
      if (a !== b) return { equal: false, reason: `groupe nommé "${name}" différent : ${JSON.stringify(a)} vs ${JSON.stringify(b)}` };
    }
    return { equal: true };
  }

  function describeMatch(m) {
    if (!m) return null;
    return { match: m[0], index: m.index, groups: Array.from(m).slice(1), namedGroups: m.groups ? { ...m.groups } : null };
  }

  function verifyEquivalence(originalPattern, rewrittenPattern, flags, alphabet, { samples = 400, maxLen = 10, repeatUpTo = 6 } = {}) {
    let reOrig, reNew;
    try { reOrig = new RegExp(originalPattern, flags); reNew = new RegExp(rewrittenPattern, flags); }
    catch (e) { return { equivalent: false, counterExample: null, error: `Pattern réécrit invalide : ${e.message}` }; }

    const testStrings = generateStructuredTestStrings(alphabet, repeatUpTo);
    const randomMax = Math.max(maxLen, Math.min(repeatUpTo + 2, 24));
    for (let i = 0; i < samples; i++) testStrings.add(randomString(alphabet, randomMax));

    for (const s of testStrings) {
      reOrig.lastIndex = 0; reNew.lastIndex = 0;
      const mOrig = reOrig.exec(s); const mNew = reNew.exec(s);
      const cmp = compareMatches(mOrig, mNew);
      if (!cmp.equal) {
        return {
          equivalent: false,
          counterExample: { input: s, reason: cmp.reason, original: describeMatch(mOrig), rewritten: describeMatch(mNew) },
        };
      }
    }
    return { equivalent: true, samplesTested: testStrings.size };
  }

  function collapsedForm(outerHasMin1, innerHasMin1) { return outerHasMin1 && innerHasMin1 ? { form: "+", min: 1, max: Infinity } : { form: "*", min: 0, max: Infinity }; }

  function singleQuantifiedBody(body) {
    let node = body;
    if (node.type === NodeType.SEQUENCE && node.elements.length === 1) node = node.elements[0];
    if (node.type === NodeType.QUANTIFIED) return node;
    return null;
  }

  // ---------------------------------------------------------------------
  // Règle 1 — Effondrement des quantificateurs imbriqués non bornés.
  // Ne touche JAMAIS un lookaround (ni comme groupe englobant, ni comme
  // atome interne). Préserve TOUJOURS les parenthèses d'un groupe
  // capturant/nommé — seul un groupe non-capturant est pleinement collapsé.
  // ---------------------------------------------------------------------
  function ruleCollapseNestedQuantifier(ast, pattern) {
    const suggestions = [];
    function visit(node) {
      if (!node) return;
      if (
        node.type === NodeType.QUANTIFIED &&
        node.max === Infinity &&
        node.element.type === NodeType.GROUP &&
        !isLookaroundKind(node.element.kind)
      ) {
        const group = node.element;
        const inner = singleQuantifiedBody(group.body);
        const innerIsLookaround = inner && inner.element.type === NodeType.GROUP && isLookaroundKind(inner.element.kind);
        if (inner && inner.max === Infinity && !innerIsLookaround) {
          const { form } = collapsedForm(node.min >= 1, inner.min >= 1);
          const innerAtomText = stringify(inner.element, pattern);
          let afterText;
          if (group.kind === "capturing") afterText = `(${innerAtomText}${form})`;
          else if (group.kind === "named-capturing") afterText = `(?<${group.name}>${innerAtomText}${form})`;
          else afterText = `${innerAtomText}${form}`; // non-capturing seulement

          suggestions.push({
            ruleId: "collapse-nested-quantifier", node,
            before: pattern.slice(node.start, node.end), afterText, isRedosFix: true,
            reason: `Quantificateur imbriqué non borné : mathématiquement, "${pattern.slice(node.start, node.end)}" accepte exactement le même langage que "${innerAtomText}${form}" (identité d'idempotence de Kleene), mais sans l'ambiguïté combinatoire qui cause le backtracking catastrophique.${group.kind !== "non-capturing" ? " Les parenthèses sont conservées pour préserver le groupe capturant." : ""}`,
          });
        }
      }
      for (const child of getChildrenGeneric(node)) visit(child);
    }
    visit(ast); return suggestions;
  }

  function classKeySet(items) {
    const parts = items.map((it) => (it.type === "ClassRange" ? `${it.from}-${it.to}` : it.type === NodeType.LITERAL ? it.value : `\\${it.kind}`));
    return parts.slice().sort().join(",");
  }
  const DIGIT_KEY = classKeySet([{ type: "ClassRange", from: "0", to: "9" }]);
  const WORD_KEY = classKeySet([{ type: "ClassRange", from: "a", to: "z" }, { type: "ClassRange", from: "A", to: "Z" }, { type: "ClassRange", from: "0", to: "9" }, { type: NodeType.LITERAL, value: "_" }]);

  // Avec les flags i ET u, \w et [a-zA-Z0-9_] ne sont pas équivalents (\w accepte aussi
  // « ſ » U+017F et « K » U+212A) : on ne propose alors aucune réécriture vers \w / \W.
  function iuFlags(flags) { return String(flags || "").indexOf("i") >= 0 && String(flags || "").indexOf("u") >= 0; }

  function ruleCharClassShorthand(ast, pattern, flags) {
    const suggestions = [];
    function visit(node) {
      if (!node) return;
      if (node.type === NodeType.CHAR_CLASS && !node.negated) { // les formes niées : ruleNegatedClassShorthand
        const key = classKeySet(node.items); let shorthand = null;
        if (key === DIGIT_KEY) shorthand = "\\d"; else if (key === WORD_KEY && !iuFlags(flags)) shorthand = "\\w";
        if (shorthand) suggestions.push({ ruleId: "char-class-shorthand", node, before: pattern.slice(node.start, node.end), afterText: shorthand, isRedosFix: false, reason: `"${pattern.slice(node.start, node.end)}" est exactement le raccourci standard "${shorthand}".` });
      }
      for (const child of getChildrenGeneric(node)) visit(child);
    }
    visit(ast); return suggestions;
  }

  function ruleSimplifyQuantifierBounds(ast, pattern) {
    const suggestions = [];
    function visit(node) {
      if (!node) return;
      if (node.type === NodeType.QUANTIFIED && node.quantifierForm === "{}") {
        let shorthand = null;
        if (node.min === 1 && node.max === Infinity) shorthand = "+"; else if (node.min === 0 && node.max === Infinity) shorthand = "*"; else if (node.min === 0 && node.max === 1) shorthand = "?"; else if (node.min === 1 && node.max === 1) shorthand = "";
        if (shorthand !== null) {
          const modeSuffix = node.mode === "lazy" ? "?" : node.mode === "possessive" ? "+" : "";
          const atomText = stringify(node.element, pattern);
          const afterText = atomText + shorthand + (shorthand ? modeSuffix : "");
          suggestions.push({ ruleId: "simplify-quantifier-bounds", node, before: pattern.slice(node.start, node.end), afterText, isRedosFix: false, reason: `"{${node.min},${node.max === Infinity ? "" : node.max}}" s'écrit plus simplement "${shorthand || "(rien)"}".` });
        }
      }
      for (const child of getChildrenGeneric(node)) visit(child);
    }
    visit(ast); return suggestions;
  }

  // ---------------------------------------------------------------------
  // Règle 4 — Alternation de littéraux simples → classe de caractères.
  // Non-capturant : remplace tout le groupe. Capturant/nommé : remplace
  // UNIQUEMENT le corps, parenthèses conservées. Jamais un lookaround.
  // ---------------------------------------------------------------------
  function ruleAlternationToCharClass(ast, pattern) {
    const suggestions = [];
    function visit(node) {
      if (!node) return;
      if (node.type === NodeType.GROUP && node.body.type === NodeType.ALTERNATION && !isLookaroundKind(node.kind)) {
        const branches = node.body.branches;
        const allSingleLiterals = branches.every((b) => b.type === NodeType.LITERAL || (b.type === NodeType.SEQUENCE && b.elements.length === 1 && b.elements[0].type === NodeType.LITERAL));
        const values = branches.map((b) => (b.type === NodeType.LITERAL ? b.value : b.elements[0].value));
        const noDuplicates = new Set(values).size === values.length;
        if (allSingleLiterals && noDuplicates && branches.length >= 2) {
          const classText = "[" + values.map((v) => escapeLiteral(v, true)).join("") + "]";
          let afterText;
          if (node.kind === "non-capturing") afterText = classText;
          else if (node.kind === "capturing") afterText = `(${classText})`;
          else if (node.kind === "named-capturing") afterText = `(?<${node.name}>${classText})`;
          else afterText = null; // sécurité, ne devrait pas arriver (lookarounds déjà exclus)

          if (afterText !== null) {
            suggestions.push({
              ruleId: "alternation-to-char-class", node,
              before: pattern.slice(node.start, node.end), afterText, isRedosFix: false,
              reason: `"${pattern.slice(node.start, node.end)}" teste ${branches.length} alternatives d'un seul caractère chacune — une classe est plus rapide et plus lisible.${node.kind !== "non-capturing" ? " Les parenthèses sont conservées pour préserver le groupe capturant." : ""}`,
            });
          }
        }
      }
      for (const child of getChildrenGeneric(node)) visit(child);
    }
    visit(ast); return suggestions;
  }

  // ---------------------------------------------------------------------
  // Aides communes aux nouvelles règles
  // ---------------------------------------------------------------------
  function hasCapturingGroup(node) {
    if (!node) return false;
    if (node.type === NodeType.GROUP && (node.kind === "capturing" || node.kind === "named-capturing")) return true;
    return getChildrenGeneric(node).some(hasCapturingGroup);
  }
  function elementsOf(node) { return node.type === NodeType.SEQUENCE ? node.elements : [node]; }

  /** Plus grande borne de quantificateur du motif : sert à dimensionner le fuzzing. */
  function computeRepeatBound(ast) {
    let b = 0;
    (function walk(n) {
      if (!n) return;
      if (n.type === NodeType.QUANTIFIED) { if (Number.isFinite(n.max)) b = Math.max(b, n.max); b = Math.max(b, n.min); }
      getChildrenGeneric(n).forEach(walk);
    })(ast);
    return Math.min(40, Math.max(6, b + 2));
  }

  function formatQuantifier(min, max, mode) {
    let body;
    if (max === Infinity) body = min === 0 ? "*" : min === 1 ? "+" : "{" + min + ",}";
    else if (min === 0 && max === 1) body = "?";
    else if (min === max) body = min === 1 ? "" : "{" + min + "}";
    else body = "{" + min + "," + max + "}";
    if (body === "") return "";
    return body + (mode === "lazy" ? "?" : mode === "possessive" ? "+" : "");
  }

  function invertEscapeKind(k) { return k === k.toLowerCase() ? k.toUpperCase() : k.toLowerCase(); }

  // ---------------------------------------------------------------------
  // Règle : factorisation du préfixe commun d'une alternation  abc|abd -> ab[cd]
  // Seuls des littéraux simples forment le préfixe (aucun groupe capturant déplacé).
  // L'ordre des alternatives restantes est conservé.
  // ---------------------------------------------------------------------
  function findFactorAlternation(ast, pattern) {
    const suggestions = [];
    function visit(node) {
      if (!node) return;
      if (node.type === NodeType.ALTERNATION && node.branches.length >= 2) {
        const seqs = node.branches.map(elementsOf);
        let k = 0;
        for (;;) {
          const first = seqs[0][k];
          if (!first || first.type !== NodeType.LITERAL) break;
          if (!seqs.every((q) => q[k] && q[k].type === NodeType.LITERAL && q[k].value === first.value)) break;
          k += 1;
        }
        if (k > 0) {
          const prefix = seqs[0].slice(0, k).map((n) => stringify(n, pattern)).join("");
          const suffixes = seqs.map((q) => q.slice(k));
          const suffixTexts = suffixes.map((q) => q.map((n) => stringify(n, pattern)).join(""));
          if (new Set(suffixTexts).size === suffixTexts.length) {
            const allSingleLiterals = suffixes.every((q) => q.length === 1 && q[0].type === NodeType.LITERAL);
            const afterText = allSingleLiterals
              ? prefix + "[" + suffixes.map((q) => escapeLiteral(q[0].value, true)).join("") + "]"
              : prefix + "(?:" + suffixTexts.join("|") + ")";
            suggestions.push({
              ruleId: "factor-alternation", node, before: pattern.slice(node.start, node.end), afterText, isRedosFix: false,
              reason: `Les ${node.branches.length} alternatives commencent toutes par « ${prefix} » : en factorisant ce préfixe, le moteur ne le compare qu'une fois au lieu de ${node.branches.length}.`,
            });
          }
        }
      }
      for (const child of getChildrenGeneric(node)) visit(child);
    }
    visit(ast); return suggestions;
  }

  // ---------------------------------------------------------------------
  // Règle : fusion de plages de quantificateurs  a{2,3}|a{4,5} -> a{2,5}
  // Délicate : une alternation prend la PREMIÈRE branche qui réussit, pas la plus longue.
  // Sans contexte qui force la longueur (ancre, suite du motif), les deux formes
  // ne donnent pas le même match : verifyEquivalence rejette alors la suggestion.
  // ---------------------------------------------------------------------
  function findMergeQuantifierRanges(ast, pattern) {
    const suggestions = [];
    const unwrapQuantified = (b) => {
      if (b.type === NodeType.QUANTIFIED) return b;
      if (b.type === NodeType.SEQUENCE && b.elements.length === 1 && b.elements[0].type === NodeType.QUANTIFIED) return b.elements[0];
      return null;
    };
    function visit(node) {
      if (!node) return;
      if (node.type === NodeType.ALTERNATION && node.branches.length >= 2) {
        const qs = node.branches.map(unwrapQuantified);
        if (qs.every(Boolean)) {
          const atomTexts = qs.map((q) => stringify(q.element, pattern));
          const sameAtom = atomTexts.every((t) => t === atomTexts[0]);
          const sameMode = qs.every((q) => q.mode === qs[0].mode);
          if (sameAtom && sameMode && !hasCapturingGroup(qs[0].element)) {
            const ranges = qs.map((q) => [q.min, q.max]).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
            let lo = ranges[0][0], hi = ranges[0][1], contiguous = true;
            for (let i = 1; i < ranges.length; i++) {
              if (ranges[i][0] <= hi + 1) hi = Math.max(hi, ranges[i][1]); else { contiguous = false; break; }
            }
            if (contiguous) {
              const afterText = atomTexts[0] + formatQuantifier(lo, hi, qs[0].mode);
              suggestions.push({
                ruleId: "merge-quantifier-ranges", node, before: pattern.slice(node.start, node.end), afterText, isRedosFix: false,
                reason: `Les ${qs.length} alternatives répètent le même élément avec des plages qui se touchent : une seule plage « ${afterText} » les couvre toutes.`,
              });
            }
          }
        }
      }
      for (const child of getChildrenGeneric(node)) visit(child);
    }
    visit(ast); return suggestions;
  }

  // ---------------------------------------------------------------------
  // Règle : parenthèses inutiles après un début de ligne  ^(?:abc) -> ^abc
  // ---------------------------------------------------------------------
  function findRedundantAnchor(ast, pattern) {
    const suggestions = [];
    function visit(node) {
      if (!node) return;
      if (node.type === NodeType.SEQUENCE) {
        const els = node.elements;
        for (let i = 0; i + 1 < els.length; i++) {
          const anchor = els[i], g = els[i + 1];
          if (anchor.type === NodeType.ANCHOR && anchor.kind === "start" && g.type === NodeType.GROUP && g.kind === "non-capturing" &&
              g.body.type === NodeType.SEQUENCE && g.body.elements.length >= 1) {
            // Retirer les parenthèses ne doit pas coller un chiffre à un backreference (\1 puis 2 -> \12).
            const last = g.body.elements[g.body.elements.length - 1], next = els[i + 2];
            const digitClash = last.type === NodeType.BACKREF && last.kind === "numeric" && next && next.type === NodeType.LITERAL && /\d/.test(next.value);
            if (!digitClash) {
              suggestions.push({
                ruleId: "redundant-anchor", node: g, before: pattern.slice(g.start, g.end), afterText: pattern.slice(g.body.start, g.body.end), isRedosFix: false,
                reason: `Le groupe non capturant juste après « ^ » n'a aucun effet : « ${pattern.slice(g.start, g.end)} » s'écrit « ${pattern.slice(g.body.start, g.body.end)} ».`,
              });
            }
          }
        }
      }
      for (const child of getChildrenGeneric(node)) visit(child);
    }
    visit(ast); return suggestions;
  }

  // ---------------------------------------------------------------------
  // Règle : lookahead redondant  (?=abc)abc -> abc
  // Sans groupe capturant dedans (sinon la capture disparaîtrait).
  // ---------------------------------------------------------------------
  function findRedundantLookahead(ast, pattern) {
    const suggestions = [];
    function visit(node) {
      if (!node) return;
      if (node.type === NodeType.SEQUENCE) {
        const els = node.elements;
        for (let i = 0; i < els.length; i++) {
          const g = els[i];
          if (g.type !== NodeType.GROUP || g.kind !== "lookahead-positive" || hasCapturingGroup(g.body)) continue;
          const body = elementsOf(g.body), k = body.length;
          if (k === 0) continue;
          const following = els.slice(i + 1, i + 1 + k);
          if (following.length < k) continue;
          if (body.every((b, j) => stringify(b, pattern) === stringify(following[j], pattern))) {
            suggestions.push({
              ruleId: "redundant-lookahead", node: g, before: pattern.slice(g.start, g.end), afterText: "", isRedosFix: false,
              reason: `Le lookahead « ${pattern.slice(g.start, g.end)} » vérifie exactement ce que le motif qui le suit va de toute façon lire : il est redondant.`,
            });
          }
        }
      }
      for (const child of getChildrenGeneric(node)) visit(child);
    }
    visit(ast); return suggestions;
  }

  // ---------------------------------------------------------------------
  // Règle : classes niées ou à un seul raccourci  [^0-9] -> \D   [^\s] -> \S   [\w] -> \w
  // ---------------------------------------------------------------------
  function findNegatedClassShorthand(ast, pattern, flags) {
    const wordUnsafe = iuFlags(flags);
    const suggestions = [];
    function visit(node) {
      if (!node) return;
      if (node.type === NodeType.CHAR_CLASS) {
        const key = classKeySet(node.items);
        let shorthand = null;
        if (node.negated && key === DIGIT_KEY) shorthand = "\\D";
        else if (node.negated && key === WORD_KEY && !wordUnsafe) shorthand = "\\W";
        else if (node.items.length === 1 && node.items[0].type === NodeType.ESCAPE_CLASS) {
          const k = node.items[0].kind;
          if (!((k === "w" || k === "W") && wordUnsafe)) shorthand = "\\" + (node.negated ? invertEscapeKind(k) : k);
        }
        if (shorthand) {
          suggestions.push({
            ruleId: "negated-class-shorthand", node, before: pattern.slice(node.start, node.end), afterText: shorthand, isRedosFix: false,
            reason: `"${pattern.slice(node.start, node.end)}" est exactement le raccourci standard "${shorthand}".`,
          });
        }
      }
      for (const child of getChildrenGeneric(node)) visit(child);
    }
    visit(ast); return suggestions;
  }

  // ---------------------------------------------------------------------
  // Métriques de gain : étapes de backtracking avant/après, mesurées avec le
  // traceur maison (pas avec V8 : ce sont les étapes de CE moteur pédagogique).
  // ---------------------------------------------------------------------
  const GAIN_MAX_STEPS = 20000;

  function nativeFirstIndex(pattern, flags, str) {
    try { const m = new RegExp(pattern, String(flags || "").replace(/[gy]/g, "")).exec(str); return m ? m.index : -1; } catch (e) { return -1; }
  }

  /** Chaîne témoin : un texte généré depuis le motif s'il matche, sinon la meilleure chaîne structurée. */
  function pickWitness(ast, pattern, flags, alphabet) {
    const sample = sampleMatchText(ast);
    if (sample && sample.length <= 60) {
      const idx = nativeFirstIndex(pattern, flags, sample);
      if (idx >= 0) return { witness: sample, startPos: idx, kind: "sample" };
    }
    let best = null;
    Array.from(generateStructuredTestStrings(alphabet, 6)).filter((c) => c.length > 0 && c.length <= 24).sort().forEach((c) => {
      const idx = nativeFirstIndex(pattern, flags, c);
      const score = (idx >= 0 ? 1000 : 0) + c.length;
      if (!best || score > best.score) best = { witness: c, startPos: idx >= 0 ? idx : 0, kind: "structured", score };
    });
    return best ? { witness: best.witness, startPos: best.startPos, kind: best.kind } : { witness: "", startPos: 0, kind: "empty" };
  }

  function traceCount(pattern, flags, witness, startPos) {
    if (!traceMatch) return null;
    let r;
    try { r = traceMatch(pattern, String(flags || "").replace(/[gy]/g, ""), witness, startPos, { maxSteps: GAIN_MAX_STEPS, maxInputLength: 1000 }); } catch (e) { return null; }
    if (!r || r.parseErrors || r.stackOverflow || (r.error && !r.truncated)) return null;
    return { steps: r.trace.length, truncated: !!r.truncated };
  }

  function computeGainMetrics(pattern, rewritten, flags, ast, alphabet, info) {
    const w = info && info.attackChar != null
      ? { witness: (info.attackPrefix || "") + info.attackChar.repeat(ATTACK_LEN) + "\u0000", startPos: 0, kind: "attack" }
      : pickWitness(ast, pattern, flags, alphabet);
    const before = traceCount(pattern, flags, w.witness, w.startPos);
    const after = traceCount(rewritten, flags, w.witness, w.startPos);
    let backtrackingSteps = null;
    if (before && after) {
      backtrackingSteps = {
        before: before.steps, after: after.steps, delta: before.steps - after.steps,
        truncatedBefore: before.truncated, truncatedAfter: after.truncated, lowerBound: before.truncated || after.truncated,
        witness: w.witness, witnessKind: w.kind, startPos: w.startPos, maxSteps: GAIN_MAX_STEPS,
      };
    }
    return { backtrackingSteps, timing: (info && info.redosProof) || null };
  }

  // ---------------------------------------------------------------------
  // Pipeline : règles -> vérification d'équivalence -> preuve ReDoS -> métriques
  // ---------------------------------------------------------------------
  function collectRaw(ast, pattern, flags) {
    return [
      ...ruleCollapseNestedQuantifier(ast, pattern),
      ...ruleCharClassShorthand(ast, pattern, flags),
      ...findNegatedClassShorthand(ast, pattern, flags),
      ...ruleSimplifyQuantifierBounds(ast, pattern),
      ...ruleAlternationToCharClass(ast, pattern),
      ...findFactorAlternation(ast, pattern),
      ...findMergeQuantifierRanges(ast, pattern),
      ...findRedundantAnchor(ast, pattern),
      ...findRedundantLookahead(ast, pattern),
    ];
  }

  function buildContext(ast) {
    const repeatUpTo = computeRepeatBound(ast);
    return { alphabet: collectAlphabet(ast), fuzz: { repeatUpTo, maxLen: 10 } };
  }

  async function verifyRaw(raw, pattern, flags, ast, ctx) {
    const verified = [], rejected = [];
    for (const s of raw) {
      const rewrittenPattern = spliceRewrite(pattern, s.node, s.afterText);
      const equivalence = verifyEquivalence(pattern, rewrittenPattern, flags, ctx.alphabet, ctx.fuzz);
      if (!equivalence.equivalent) {
        const info = { ruleId: s.ruleId, before: s.before, afterText: s.afterText, rewrittenPattern, counterExample: equivalence.counterExample, error: equivalence.error };
        rejected.push(info);
        console.debug("[optimizer] suggestion rejetée par verifyEquivalence :", Object.assign({ pattern }, info));
        continue;
      }
      const finding = { ...s, rewrittenPattern, span: { start: s.node.start, end: s.node.end }, equivalence };
      if (s.isRedosFix) {
        const attackChar = sampleChar(s.node); const attackPrefix = attackPrefixFor(ast, s.node);
        const attackString = attackPrefix + attackChar.repeat(ATTACK_LEN) + "\u0000";
        finding.attackChar = attackChar; finding.attackPrefix = attackPrefix;
        const [beforeTiming, afterTiming] = await Promise.all([runTimed(pattern, flags, attackString, 300), runTimed(rewrittenPattern, flags, attackString, 300)]);
        finding.redosProof = { before: beforeTiming.timedOut ? "TIMEOUT (>300ms)" : `${beforeTiming.elapsedMs.toFixed(2)}ms`, after: afterTiming.timedOut ? "TIMEOUT (>300ms)" : `${afterTiming.elapsedMs.toFixed(2)}ms`, confirmed: beforeTiming.timedOut && !afterTiming.timedOut };
        if (!finding.redosProof.confirmed) finding.reason += ` (⚠️ non confirmé empiriquement sur la chaîne testée.)`;
      }
      finding.gainMetrics = computeGainMetrics(pattern, rewrittenPattern, flags, ast, ctx.alphabet, { attackChar: finding.attackChar != null ? finding.attackChar : null, attackPrefix: finding.attackPrefix || "", redosProof: finding.redosProof || null });
      verified.push(finding);
    }
    return { verified, rejected };
  }

  // ---------------------------------------------------------------------
  // Ordre optimal : correctifs ReDoS confirmés, puis ReDoS non confirmés, puis le
  // reste par gain de backtracking décroissant, puis priorité de règle, puis position.
  // ---------------------------------------------------------------------
  const RULE_PRIORITY = {
    "collapse-nested-quantifier": 0, "redundant-lookahead": 1, "factor-alternation": 2, "merge-quantifier-ranges": 3,
    "alternation-to-char-class": 4, "negated-class-shorthand": 5, "char-class-shorthand": 5, "simplify-quantifier-bounds": 6, "redundant-anchor": 7,
  };
  function gainDelta(s) { return s.gainMetrics && s.gainMetrics.backtrackingSteps ? s.gainMetrics.backtrackingSteps.delta : 0; }
  function sortSuggestions(list) {
    const redosRank = (s) => (s.isRedosFix ? (s.redosProof && s.redosProof.confirmed ? 0 : 1) : 2);
    return list.slice().sort((a, b) => {
      if (redosRank(a) !== redosRank(b)) return redosRank(a) - redosRank(b);
      if (gainDelta(a) !== gainDelta(b)) return gainDelta(b) - gainDelta(a);
      const pa = RULE_PRIORITY[a.ruleId] !== undefined ? RULE_PRIORITY[a.ruleId] : 9, pb = RULE_PRIORITY[b.ruleId] !== undefined ? RULE_PRIORITY[b.ruleId] : 9;
      if (pa !== pb) return pa - pb;
      return (a.span ? a.span.start : 0) - (b.span ? b.span.start : 0);
    });
  }

  async function optimize(pattern, flags = "") {
    const { ast, errors } = parse(pattern); if (errors.length > 0) return { suggestions: [], parseErrors: errors };
    const ctx = buildContext(ast);
    const { verified, rejected } = await verifyRaw(collectRaw(ast, pattern, flags), pattern, flags, ast, ctx);
    return { suggestions: sortSuggestions(verified), parseErrors: [], rejectedCount: rejected.length, rejected };
  }

  // ---------------------------------------------------------------------
  // Point fixe : applique les suggestions UNE PAR UNE (les positions changent à chaque
  // réécriture, donc on ne peut pas en appliquer plusieurs d'un coup) jusqu'à stabilité.
  // À chaque étape, l'équivalence est vérifiée contre le motif ORIGINAL, jamais contre
  // l'intermédiaire : de petites dérives « localement équivalentes » ne peuvent pas s'accumuler.
  // ---------------------------------------------------------------------
  async function optimizeToFixpoint(pattern, flags = "", options = {}) {
    const maxIterations = options.maxIterations !== undefined ? options.maxIterations : 10;
    const verify = options.verify || verifyEquivalence;
    const optimizeFn = options._optimize || optimize; // crochet de test
    const base = { original: pattern, flags };

    const parsed = parse(pattern);
    if (parsed.errors.length > 0) return { ...base, final: pattern, iterations: 0, passes: 0, converged: false, reason: "parse-error", steps: [], rejected: [], parseErrors: parsed.errors, gainMetrics: null, finalVerified: true };

    const ctx = buildContext(parsed.ast);
    let current = pattern, passes = 0, reason = "converged";
    const steps = [], rejected = [], seen = new Set([pattern]);

    for (;;) {
      const r = await optimizeFn(current, flags);
      passes += 1;
      if (r.parseErrors && r.parseErrors.length) { reason = "parse-error"; break; }

      let pick = null, skippedSeen = 0;
      for (const s of r.suggestions) {
        if (seen.has(s.rewrittenPattern)) { skippedSeen += 1; continue; }
        const eq = verify(pattern, s.rewrittenPattern, flags, ctx.alphabet, ctx.fuzz); // contre l'ORIGINAL
        if (!eq.equivalent) {
          rejected.push({ ruleId: s.ruleId, from: current, rewrittenPattern: s.rewrittenPattern, counterExample: eq.counterExample || null, error: eq.error || null });
          continue;
        }
        pick = { s, eq }; break;
      }
      if (!pick) {
        if (!r.suggestions.length) reason = "converged";
        else if (skippedSeen === r.suggestions.length) reason = "cycle";
        else reason = "no-valid-suggestion";
        break;
      }
      if (steps.length >= maxIterations) { reason = "maxIterations"; break; }

      const s = pick.s;
      steps.push({
        iteration: steps.length + 1, ruleId: s.ruleId, isRedosFix: !!s.isRedosFix,
        before: current, after: s.rewrittenPattern,
        change: { before: s.before, after: s.afterText, span: s.span || null },
        reason: s.reason, gainMetrics: s.gainMetrics || null, redosProof: s.redosProof || null, attackChar: s.attackChar != null ? s.attackChar : null, attackPrefix: s.attackPrefix || "",
        equivalence: { comparedTo: "original", original: pattern, samplesTested: pick.eq.samplesTested },
        localEquivalence: s.equivalence,
      });
      current = s.rewrittenPattern; seen.add(current);
    }

    let finalVerified = true;
    if (current !== pattern) {
      const finalCheck = verifyEquivalence(pattern, current, flags, ctx.alphabet, Object.assign({}, ctx.fuzz, { samples: 1000 }));
      finalVerified = finalCheck.equivalent;
    }
    const redosStep = steps.find((st) => st.isRedosFix);
    const gainMetrics = current === pattern ? null : computeGainMetrics(pattern, current, flags, parsed.ast, ctx.alphabet, { attackChar: redosStep ? redosStep.attackChar : null, attackPrefix: redosStep ? redosStep.attackPrefix : "", redosProof: redosStep ? redosStep.redosProof : null });
    return { ...base, final: current, iterations: steps.length, passes, converged: reason === "converged", reason, steps, rejected, gainMetrics, finalVerified };
  }

  /**
   * Vérifie qu'un motif candidat se comporte comme `original` (positions, groupes, groupes nommés),
   * avec le même fuzzing que l'optimiseur. Sert aux interfaces qui appliquent des suggestions une à une :
   * on compare toujours à l'ORIGINAL de la session, jamais à un état intermédiaire.
   */
  function verifyCandidate(original, candidate, flags = "") {
    const { ast, errors } = parse(original);
    if (errors.length > 0) return { equivalent: false, counterExample: null, error: "Le motif d'origine est invalide." };
    const ctx = buildContext(ast);
    return verifyEquivalence(original, candidate, flags, ctx.alphabet, ctx.fuzz);
  }

  // Versions « publiques » des nouvelles règles : (motif, flags) -> suggestions VÉRIFIÉES.
  function makeRuleRunner(find) {
    return async function (pattern, flags = "") {
      const { ast, errors } = parse(pattern);
      if (errors.length > 0) return [];
      const { verified } = await verifyRaw(find(ast, pattern, flags), pattern, flags, ast, buildContext(ast));
      return sortSuggestions(verified);
    };
  }
  const ruleFactorAlternation = makeRuleRunner(findFactorAlternation);
  const ruleMergeQuantifierRanges = makeRuleRunner(findMergeQuantifierRanges);
  const ruleRedundantAnchor = makeRuleRunner(findRedundantAnchor);
  const ruleRedundantLookahead = makeRuleRunner(findRedundantLookahead);
  const ruleNegatedClassShorthand = makeRuleRunner(findNegatedClassShorthand);

  return {
    optimize, optimizeToFixpoint, sortSuggestions, stringify, verifyEquivalence, verifyCandidate,
    ruleFactorAlternation, ruleMergeQuantifierRanges, ruleRedundantAnchor, ruleRedundantLookahead, ruleNegatedClassShorthand,
  };
});