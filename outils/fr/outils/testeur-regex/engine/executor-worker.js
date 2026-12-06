/**
 * engine/executor-worker.js — Worker d'exécution des regex natives.
 * Chargé par ui/safe-runner.js via  new Worker("engine/executor-worker.js")  (outil servi en http/https).
 * Un Worker neuf par requête : si un motif catastrophique dépasse le délai, seul ce Worker est tué.
 */
importScripts("executor-worker.js"); // chemin relatif à CE fichier

var ALLOWED = { runMatchAll: true, runTest: true, runReplace: true, runSplit: true };

self.onmessage = function (e) {
  var d = e.data || {};
  try {
    // Liste blanche : on n'appelle jamais une propriété arbitraire de l'API.
    if (!Object.prototype.hasOwnProperty.call(ALLOWED, d.fn)) throw new Error("Fonction inconnue : " + String(d.fn));
    self.postMessage({ result: self.RegexExecutor[d.fn].apply(null, d.args) });
  } catch (err) {
    self.postMessage({ error: String((err && err.message) || err) });
  }
};
