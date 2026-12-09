
/**
 * engine/index.js
 * Point d'entrée unique qui réexporte les 6 modules. Charge chacun dans
 * l'ordre de dépendance (tokenizer -> parser -> analyzer/explainer ->
 * optimizer -> tracer) et expose à la fois les sous-namespaces (pour un
 * accès explicite, ex: RegexEngine.Tracer.traceMatch) et une API à plat
 * pour un usage rapide (ex: RegexEngine.traceMatch).
 *
 * Navigateur : charger les 7 fichiers dans cet ordre via <script src>
 * (voir tests/tests.html) — chaque module s'attache à window au fur et
 * à mesure, et index.js les retrouve tous une fois chargé en dernier.
 */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory(
      require("./tokenizer.js"),
      require("./parser.js"),
      require("./analyzer.js"),
      require("./explainer.js"),
      require("./optimizer.js"),
      require("./tracer.js"),
      require("./executor.js"),
      require("./unit-tests.js")
    );
  } else {
    root.RegexEngine = factory(
      root.RegexTokenizer,
      root.RegexParser,
      root.RegexAnalyzer,
      root.RegexExplainer,
      root.RegexOptimizer,
      root.RegexTracer,
      root.RegexExecutor,
      root.RegexUnitTests
    );
  }
})(typeof window !== "undefined" ? window : globalThis, function (Tokenizer, Parser, Analyzer, Explainer, Optimizer, Tracer, Executor, UnitTests) {
  const missing = [
    ["RegexTokenizer", Tokenizer], ["RegexParser", Parser], ["RegexAnalyzer", Analyzer],
    ["RegexExplainer", Explainer], ["RegexOptimizer", Optimizer], ["RegexTracer", Tracer],
    ["RegexExecutor", Executor], ["RegexUnitTests", UnitTests],
  ].filter(([, mod]) => !mod).map(([name]) => name);
  if (missing.length) {
    throw new Error(
      `engine/index.js : module(s) manquant(s) : ${missing.join(", ")}. ` +
      `En navigateur, vérifiez que les <script> sont chargés dans l'ordre : ` +
      `tokenizer.js, parser.js, analyzer.js, explainer.js, tracer.js, optimizer.js, executor.js, unit-tests.js, index.js.`
    );
  }

  return {
    // Sous-namespaces — accès explicite, utile pour éviter toute ambiguïté.
    Tokenizer, Parser, Analyzer, Explainer, Optimizer, Tracer, Executor, UnitTests,

    // API à plat — usage courant.
    tokenize: Tokenizer.tokenize,
    TokenType: Tokenizer.TokenType,
    parse: Parser.parse,
    NodeType: Parser.NodeType,
    analyzeRedos: Analyzer.analyzeRedos,
    findStructuralCandidates: Analyzer.findStructuralCandidates,
    verifyEmpirically: Analyzer.verifyEmpirically,
    runTimed: Analyzer.runTimed,
    sampleChar: Analyzer.sampleChar,
    explain: Explainer.explain,
    optimize: Optimizer.optimize,
    optimizeToFixpoint: Optimizer.optimizeToFixpoint,
    verifyCandidate: Optimizer.verifyCandidate,
    sortSuggestions: Optimizer.sortSuggestions,
    ruleFactorAlternation: Optimizer.ruleFactorAlternation,
    ruleMergeQuantifierRanges: Optimizer.ruleMergeQuantifierRanges,
    ruleRedundantAnchor: Optimizer.ruleRedundantAnchor,
    ruleRedundantLookahead: Optimizer.ruleRedundantLookahead,
    ruleNegatedClassShorthand: Optimizer.ruleNegatedClassShorthand,
    stringify: Optimizer.stringify,
    verifyEquivalence: Optimizer.verifyEquivalence,
    traceMatch: Tracer.traceMatch,
    runTest: Executor.runTest,
    runReplace: Executor.runReplace,
    runSplit: Executor.runSplit,
    runMatchAll: Executor.runMatchAll,
    runUnitTests: UnitTests.runUnitTests,
  };
});
