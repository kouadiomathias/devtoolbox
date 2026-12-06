/**
 * ui/safe-runner.js
 * Exécute les fonctions du moteur natif (runMatchAll, runReplace, runSplit, runTest) dans un Worker
 * jetable, avec un délai maximal. Un motif catastrophique ne fige donc jamais la page : le Worker
 * est simplement tué au bout de timeoutMs.
 *
 * run() ne REJETTE jamais : la promesse se résout toujours par l'un de
 *   { result }                                  succès (le résultat peut lui-même contenir .error : motif invalide)
 *   { timedOut: true }                          délai dépassé
 *   { error }                                   erreur du Worker ou de la fonction
 *   { error, workerUnavailable: true }          Worker impossible à créer (outil non servi en http/https)
 *
 * Aucun repli « exécuter sur la page » : sans Worker, on ne prend pas le risque de figer l'onglet.
 */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory();
  } else {
    root.RegexSafeRunner = factory();
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  const ALLOWED = ["runMatchAll", "runTest", "runReplace", "runSplit"];
  const DEFAULT_TIMEOUT_MS = 1500;
  const DEFAULT_WORKER_URL = "../engine/executor-worker.js";

  /**
   * @param {{ workerUrl?: string, timeoutMs?: number, createWorker?: Function }} [options]
   *   createWorker(url) : fabrique de Worker (injectable pour les tests)
   */
  function createSafeRunner(options) {
    const opts = options || {};
    const workerUrl = opts.workerUrl || DEFAULT_WORKER_URL;
    const defaultTimeout = typeof opts.timeoutMs === "number" ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
    const makeWorker = opts.createWorker || function (url) { return new Worker(url); };
    const pending = new Set();
    let destroyed = false;

    function run(fn, args, timeoutMs) {
      return new Promise(function (resolve) {
        if (destroyed) { resolve({ error: "Exécution annulée : le lanceur a été arrêté." }); return; }
        if (ALLOWED.indexOf(fn) < 0) { resolve({ error: "Fonction inconnue : " + String(fn) }); return; }

        let worker;
        try { worker = makeWorker(workerUrl); }
        catch (e) {
          resolve({ error: "Worker indisponible (" + ((e && e.message) || e) + "). L'outil doit être servi en http(s) pour exécuter les motifs sans risque.", workerUnavailable: true });
          return;
        }

        let settled = false, timer = null;
        const job = { cancel: null };
        function finish(value) {
          if (settled) return;
          settled = true;
          if (timer !== null) clearTimeout(timer);
          pending.delete(job);
          try { worker.terminate(); } catch (e) { /* déjà arrêté */ }
          resolve(value);
        }
        job.cancel = function () { finish({ error: "Exécution annulée : le lanceur a été arrêté." }); };
        pending.add(job);

        timer = setTimeout(function () { finish({ timedOut: true }); }, typeof timeoutMs === "number" ? timeoutMs : defaultTimeout);
        worker.onmessage = function (ev) {
          const d = ev && ev.data;
          finish(d && d.error ? { error: d.error } : { result: d ? d.result : undefined });
        };
        worker.onerror = function (ev) {
          const msg = ev && ev.message ? ev.message : "";
          finish({ error: "Le Worker d'exécution n'a pas pu démarrer" + (msg ? " (" + msg + ")" : "") + ". Vérifiez que " + workerUrl + " est accessible et que l'outil est servi en http(s).", workerUnavailable: true });
        };
        try { worker.postMessage({ fn: fn, args: args }); }
        catch (e) { finish({ error: "Arguments non transmissibles au Worker : " + ((e && e.message) || e) }); }
      });
    }

    function destroy() {
      destroyed = true;
      Array.from(pending).forEach(function (job) { job.cancel(); });
    }

    return { run, destroy, getPendingCount: function () { return pending.size; } };
  }

  return { createSafeRunner, ALLOWED, DEFAULT_TIMEOUT_MS, DEFAULT_WORKER_URL };
});
