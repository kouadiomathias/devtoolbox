
/**
 * engine/executor.js
 * Mode "exécution" : utilise EXCLUSIVEMENT le vrai moteur JS natif
 * (new RegExp / .exec / .replace / .split), jamais le tracer.
 * Chaque fonction construit une RegExp FRAÎCHE : aucune fuite de lastIndex
 * possible entre appels.
 */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory();
  } else {
    root.RegexExecutor = factory();
  }
})(typeof window !== "undefined" ? window : globalThis, function () {

  function describeMatch(m) {
    return {
      match: m[0],
      index: m.index,
      groups: Array.from(m).slice(1),
      namedGroups: m.groups ? { ...m.groups } : null,
    };
  }

  function withGlobalFlag(flags) {
    return flags.includes("g") ? flags : flags + "g";
  }

  /** Tous les matchs, flag 'g' forcé en interne (regex fraîche, lastIndex à 0). */
  function runMatchAll(pattern, flags, input) {
    let re;
    try { re = new RegExp(pattern, withGlobalFlag(flags)); }
    catch (e) { return { matches: [], error: e.message }; }

    const matches = [];
    let m;
    while ((m = re.exec(input)) !== null) {
      matches.push(describeMatch(m));
      if (m[0] === "") re.lastIndex++; // garde anti-boucle-infinie (match à largeur nulle)
    }
    return { matches, error: null };
  }

  function runTest(pattern, flags, input) {
    const { matches, error } = runMatchAll(pattern, flags, input);
    if (error) return { matched: false, match: null, index: null, groups: null, namedGroups: null, allMatches: [], error };
    const first = matches[0] || null;
    return {
      matched: matches.length > 0,
      match: first ? first.match : null,
      index: first ? first.index : null,
      groups: first ? first.groups : null,
      namedGroups: first ? first.namedGroups : null,
      allMatches: matches,
      error: null,
    };
  }

  /**
   * Texte de remplacement RÉEL pour UN match, calculé par le moteur natif
   * (regex sticky ancrée à la position du match), jamais réimplémenté :
   * fidélité totale aux règles $1 / $& / $<name> / $$.
   */
  function computeSingleReplacement(pattern, baseFlags, input, replacement, matchIndex, matchLength) {
    const stickyRe = new RegExp(pattern, baseFlags.replace(/[gy]/g, "") + "y");
    stickyRe.lastIndex = matchIndex;
    const singleOutput = input.replace(stickyRe, replacement);
    const suffixLen = input.length - (matchIndex + matchLength);
    return singleOutput.slice(matchIndex, singleOutput.length - suffixLen);
  }

  /**
   * options.forceGlobal (défaut true) : remplace TOUTES les occurrences même
   * sans flag 'g' (comportement d'un outil rechercher/remplacer). Avec
   * { forceGlobal: false }, les flags sont respectés comme en JS natif :
   * sans 'g', seule la première occurrence est remplacée.
   */
  function runReplace(pattern, flags, input, replacement, options = {}) {
    const { forceGlobal = true } = options;
    const effectiveFlags = forceGlobal ? withGlobalFlag(flags) : flags;

    let outputRe;
    try { outputRe = new RegExp(pattern, effectiveFlags); }
    catch (e) { return { output: null, replacements: [], error: e.message }; }

    let output;
    try { output = input.replace(outputRe, replacement); }
    catch (e) { return { output: null, replacements: [], error: e.message }; }

    const { matches: allMatches, error: listError } = runMatchAll(pattern, effectiveFlags, input);
    if (listError) return { output, replacements: [], error: listError };

    // Sans 'g' effectif, le moteur natif ne remplace que la 1re occurrence.
    const replacedMatches = effectiveFlags.includes("g") ? allMatches : allMatches.slice(0, 1);

    const replacements = replacedMatches.map((m) => ({
      index: m.index,
      matched: m.match,
      replacement: computeSingleReplacement(pattern, effectiveFlags, input, replacement, m.index, m.match.length),
    }));

    return { output, replacements, error: null };
  }

  function runSplit(pattern, flags, input) {
    let re;
    try { re = new RegExp(pattern, flags); }
    catch (e) { return { parts: [], error: e.message }; }
    return { parts: input.split(re), error: null };
  }

  return { runTest, runReplace, runSplit, runMatchAll };
});
