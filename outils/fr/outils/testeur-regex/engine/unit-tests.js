
/**
 * engine/unit-tests.js — dépend de RegexExecutor (runTest).
 * expected === null : aucun match attendu.
 * expected === { match?, index?, groups?, namedGroups? } : seules les clés
 * fournies sont vérifiées (comparaison volontairement partielle).
 */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory(require("./executor.js"));
  } else {
    root.RegexUnitTests = factory(root.RegexExecutor);
  }
})(typeof window !== "undefined" ? window : globalThis, function (Executor) {
  const { runTest } = Executor;

  function compareResult(actual, expected) {
    if (actual.error) return { ok: false, reason: `Pattern invalide : ${actual.error}` };
    if (expected === null) {
      if (!actual.matched) return { ok: true };
      return { ok: false, reason: `Aucun match attendu, mais "${actual.match}" trouvé à l'index ${actual.index}.` };
    }
    if (!actual.matched) {
      return { ok: false, reason: `Un match était attendu ("${expected.match}"), mais aucun match n'a été trouvé.` };
    }
    if (expected.match !== undefined && actual.match !== expected.match) {
      return { ok: false, reason: `Match différent : attendu "${expected.match}", obtenu "${actual.match}".` };
    }
    if (expected.index !== undefined && actual.index !== expected.index) {
      return { ok: false, reason: `Index différent : attendu ${expected.index}, obtenu ${actual.index}.` };
    }
    if (expected.groups !== undefined) {
      const a = actual.groups || [];
      const e = expected.groups;
      const same = a.length === e.length && e.every((v, i) => (v ?? undefined) === (a[i] ?? undefined));
      if (!same) return { ok: false, reason: `Groupes différents : attendu ${JSON.stringify(e)}, obtenu ${JSON.stringify(a)}.` };
    }
    if (expected.namedGroups !== undefined) {
      const a = actual.namedGroups || {};
      const e = expected.namedGroups;
      for (const k of new Set([...Object.keys(a), ...Object.keys(e)])) {
        if ((a[k] ?? undefined) !== (e[k] ?? undefined)) {
          return { ok: false, reason: `Groupe nommé "${k}" différent : attendu ${JSON.stringify(e[k])}, obtenu ${JSON.stringify(a[k])}.` };
        }
      }
    }
    return { ok: true };
  }

  function runUnitTests(pattern, flags, testCases) {
    const results = [];
    let passed = 0, failed = 0;
    for (const tc of testCases) {
      const actual = runTest(pattern, flags, tc.input);
      const cmp = compareResult(actual, tc.expected);
      if (cmp.ok) passed += 1; else failed += 1;
      results.push({
        input: tc.input,
        expected: tc.expected,
        actual,
        status: cmp.ok ? "pass" : "fail",
        reason: cmp.ok ? null : cmp.reason,
        description: tc.description || null,
      });
    }
    return { passed, failed, results };
  }

  return { runUnitTests };
});
