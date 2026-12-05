/**
 * Module : i18n.js
 * API exposée : window.I18n = { current: 'fr', fr: { ... } }
 *
 * Portée assumée : ce fichier centralise les chaînes UI *générées
 * dynamiquement par le JS* (toasts, messages de validation, libellés
 * de l'analyseur, lignes du comparateur, historique, chrome du
 * décideur v4/v7). Il NE contient PAS le contenu statique de la page
 * (onglets, article, FAQ) : ce contenu vit dans index.html et suit
 * déjà le pattern bilingue du site (une page /fr/ et une page /en/
 * séparées), donc le dupliquer ici créerait deux sources de vérité.
 * Le contenu "métier" du décideur (intitulés des questions/options,
 * paragraphes "Pourquoi", mises en garde, liens) reste dans script.js
 * en tant que données structurées — ce n'est pas du chrome réutilisable,
 * c'est le cœur du nouvel onglet.
 *
 * Chargé AVANT script.js mais APRÈS uuid-utils.js / analyzer-rules.js /
 * exporters.js / snippets.js / share-link.js : ces modules ne lisent
 * donc jamais window.I18n au chargement (seulement à l'usage, dans le
 * corps de leurs fonctions), pour ne jamais dépendre de l'ordre exact.
 */
(function (global) {
  'use strict';

  const fr = {
    toast: {
      guidCopied: 'GUID copié !',
      copied: 'Copié !',
      linkCopied: 'Lien copié !',
      snippetCopied: 'Extrait copié !',
      codeCopied: 'Code copié !',
      exportCopied: 'Export copié !',
      fileDownloaded: '⬇️ Fichier téléchargé',
      generateFirstBatch: "⚠️ Générez d'abord un lot.",
      fixApplied: '✅ Correction appliquée',
      batchCopied: (n) => `${n} GUIDs copiés !`,
    },

    format: {
      D: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx — 36 car. — utiliser pour JSON, APIs, logs',
      N: 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx — 32 car. — utiliser pour URLs, colonnes CHAR(32)',
      B: '{xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx} — 38 car. — utiliser pour Registre Windows, COM',
      P: '(xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx) — 38 car. — outils Microsoft hérités',
      X: '{0x...,0x...,0x...,{...}} — 68 car. — littéraux struct C++, P/Invoke',
    },

    variant: {
      rfc: 'RFC 4122 / 9562 (standard)',
      ms: 'Microsoft (rétrocompatible, ancien COM)',
      ncs: 'NCS (obsolète, pré-RFC)',
      reserved: 'réservé / futur',
    },

    errors: {
      shortGuidInvalidLength: 'GUID invalide — 32 caractères hexadécimaux attendus.',
      shortInvalidLength: 'Chaîne courte invalide — 22 caractères attendus.',
      shortDecodeInvalid: 'Décodage invalide — ne correspond pas à 16 octets.',
      compareBothRequired: 'Les deux champs doivent contenir un GUID valide (32 caractères hexadécimaux).',
    },

    validator: {
      valid: (fmt) => `✅ GUID valide — format détecté : <strong>${fmt}</strong>`,
      invalid: '❌ GUID non valide — vérifiez le format et réessayez',
      versionLine: (v, variant) => `Version <strong>${v || '?'}</strong> · Variant : ${variant}`,
      createdAt: (iso) => `🕐 Créé le <strong>${iso}</strong> (extrait de l'horodatage encodé dans le GUID)`,
      createdAtRelative: (rel) => `(${rel})`,
      v4NoTimestamp: "ℹ️ v4 est purement aléatoire — aucun horodatage n'est encodé dedans.",
      nonStandardVariant: 'Ce GUID a la version 4 mais un variant non-standard. Il a été généré par un outil non conforme.',
      futureTimestamp: 'Le timestamp encodé est dans le futur. Possible corruption.',
      versionZero: "Ce GUID n'a pas de version définie — soit Guid.Empty, soit généré par un outil non standard.",
      batchPlaceholder: 'Collez plusieurs GUIDs (un par ligne) pour valider en masse',
      batchColLine: 'Ligne', batchColGuid: 'GUID', batchColValid: 'Valide', batchColFormat: 'Format', batchColVersion: 'Version',
      batchValidYes: '✅', batchValidNo: '❌',
      batchCopyInvalidBtn: '📋 Copier les GUIDs invalides',
      batchNoInvalid: "Aucun GUID invalide à copier.",
      batchSummary: (valid, total) => `${valid} / ${total} GUID(s) valide(s)`,
    },

    analyzer: {
      labels: {
        critical: 'Bug critique',
        toCheck: 'À vérifier',
        simplification: 'Simplification possible',
      },
      messages: {
        emptyCtor: () => `<code>new Guid()</code> renvoie toujours <code>Guid.Empty</code> (00000000-…). C'est presque certainement une faute de frappe pour <code>Guid.NewGuid()</code>. Sans correction, chaque enregistrement reçoit le même ID.`,
        parseUnsafe: () => `<code>Guid.Parse(...)</code> lève une <code>FormatException</code> non gérée si la chaîne est invalide. Si la valeur vient d'un utilisateur, d'une requête HTTP ou d'un fichier externe, préférez <code>Guid.TryParse(...)</code>.`,
        manualStrip: () => `Retirer les tirets manuellement peut être remplacé par <code>.ToString("N")</code> — plus rapide et plus lisible.`,
        emptyStringCompare: () => `Comparer à la chaîne littérale du GUID vide est fragile (sensible à la casse/au format). Utilisez <code>== Guid.Empty</code> à la place.`,
        guidInLoop: () => `Générer et convertir un GUID en string dans une boucle alloue et formate à chaque itération. Sortez l'appel de la boucle si possible.`,
        shortIdSubstring: (n) => `Tronquer un GUID à ${n} caractères réduit l'espace à 16^${n} possibilités — collision garantie à l'échelle. Préférez générer un identifiant court dédié (NanoID, base62).`,
        orderByToString: () => `Trier par chaîne trie alphabétiquement, pas par ordre Guid. Utilisez <code>.OrderBy(x => x.Id)</code> — la comparaison Guid est plus rapide et suit l'ordre .NET interne.`,
        guidParseUserInput: () => `<code>Guid.Parse()</code> sur une entrée utilisateur lève une <code>FormatException</code> non gérée. Utilisez <code>Guid.TryParse()</code>.`,
        defaultGuidCompare: () => `<code>default(Guid)</code> === <code>Guid.Empty</code>. Par convention, préférez <code>== Guid.Empty</code> — plus lisible.`,
        stringGuidEquality: () => `Comparer des GUIDs en tant que chaînes est sensible à la casse et au format. Comparez les Guid eux-mêmes : <code>guidA == guidB</code>.`,
        magicFormatLower: () => `<code>ToString("D")</code> est déjà en minuscules par défaut. <code>ToLower()</code> est redondant.`,
      },
      summary: (fail, warn, info) => `${fail} critique(s) · ${warn} avertissement(s) · ${info} suggestion(s)`,
      none: '✅ Aucun piège GUID classique détecté dans cet extrait.',
      applyFixBtn: 'Appliquer cette correction',
      fixSummary: (fixed, manual) => `${fixed} correction(s) appliquée(s), ${manual} à traiter manuellement`,
      noFixAvailable: "Aucune correction automatique disponible pour l'analyse actuelle.",
      showDiff: '📊 Voir le diff',
      hideDiff: '📊 Masquer le diff',
      diffBefore: 'AVANT',
      diffAfter: 'APRÈS',
      shareAnalysisCopied: 'Lien copié !',
      shareAnalysisTruncated: 'Lien copié ! (code tronqué à 2000 caractères)',
    },

    comparator: {
      rowLogicalEqual: "Égalité logique (<code>guidA == guidB</code> en C#)",
      rowStrictEqual: 'Chaînes brutes telles que saisies (sensible à la casse/au format)',
      rowDotNetOrder: ".NET <code>Guid.CompareTo()</code> — ordre d'octets interne",
      rowStringOrder: 'Ordre de la chaîne hexadécimale canonique (= tri <code>CHAR(36)</code> standard)',
      rowSqlServerOrder: 'Ordre réel SQL Server (type <code>uniqueidentifier</code>) — celui qui trie votre clé primaire',
      equalYes: '✅ Égaux', equalNo: '❌ Différents',
      sameYes: '✅ Identiques', sameNo: '❌ Différentes',
      orderEqual: '= égal', orderLess: 'A &lt; B', orderGreater: 'A &gt; B',
      orderDiffers: "⚠️ L'ordre de tri .NET et l'ordre de tri \"chaîne/SQL standard\" <strong>divergent</strong> pour cette paire. C'est exactement le piège qui casse la pagination quand on trie en mémoire (LINQ) puis en base, ou inversement.",
      sqlOrderDiffers: "⚠️ L'ordre réel <code>uniqueidentifier</code> de SQL Server <strong>diverge</strong> de l'ordre de la chaîne pour cette paire — c'est l'ordre qui détermine la fragmentation de votre index CLUSTERED, pas l'ordre .NET ni l'ordre chaîne.",
      equalNote: 'Les deux GUID représentent la même valeur — seule leur écriture (casse, format D/N/B/P/X) diffère éventuellement.',
      noActionNeeded: '✅ Aucune action nécessaire — ces deux GUID sont identiques.',
      sharePitfallBtn: '🔗 Partager ce piège',
      pitfallCopied: 'Lien copié ! Il pré-remplit les deux GUIDs sur l\'onglet Comparer.',
    },

    history: {
      empty: "Aucun GUID généré pour le moment. Utilisez l'onglet Générer ou Lot pour commencer.",
      relSeconds: (n) => `il y a ${n}s`,
      relMinutes: (n) => `il y a ${n}min`,
      earlier: 'plus tôt',
    },

    decideur: {
      progress: (step, total) => `${step}/${total}`,
      next: 'Suivant →',
      restart: '↺ Recommencer',
      share: '🔗 Partager ma recommandation',
      recommendationTitle: (version) => `Recommandation : UUID ${version}`,
      whyTitle: 'Pourquoi',
      warningTitle: '⚠️ Attention',
      codeTitle: 'Code prêt à l\'emploi',
      furtherTitle: 'Pour aller plus loin',
      badgeV4: 'v4 · aléatoire',
      badgeV7: 'v7 · trié dans le temps',
    },
  };

  global.I18n = { current: 'fr', fr };
})(window);