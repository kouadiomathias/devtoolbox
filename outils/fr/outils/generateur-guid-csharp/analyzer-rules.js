/**
 * Module : analyzer-rules.js
 * API exposée : window.AnalyzerRules
 *   ANALYZER_RULES, analyzeCode(code), getLineNumber(code, index),
 *   SEVERITY_ORDER, SEVERITY_ICON
 *
 * Dépendances : window.I18n (via les getters `label` et les fonctions
 * `message`, évalués à l'usage — jamais au chargement du module, donc
 * aucune contrainte d'ordre de <script> avec i18n.js).
 * Aucune dépendance au DOM : analyzeCode() est pur et testable en
 * isolation (voir tests/tests.html). Le rendu DOM, l'application des
 * corrections et le diff restent dans script.js, qui orchestre l'UI.
 *
 * ── Portée : 11 règles, pas 12 ──
 * La règle "h" de la spec (détecter une méthode qui prend un Guid sans
 * vérifier Guid.Empty dans les 300 caractères suivants) est explicitement
 * marquée optionnelle dans la demande, à sauter si trop de faux positifs.
 * Elle l'est : la quasi-totalité des méthodes qui prennent un Guid en
 * paramètre n'ont aucune raison de vérifier Guid.Empty (un endpoint GET
 * par id, un constructeur, etc.). L'implémenter aurait produit une règle
 * qui se déclenche sur la majorité du code normal — exactement le genre
 * de faux positif qu'on vient de corriger pour les 3 autres règles.
 * Elle est donc omise ; les 7 autres règles demandées sont implémentées,
 * plus les 4 existantes = 11 au total.
 *
 * ── Chaque finding expose maintenant `index` (position dans le code) et
 * `autoFix` (replacement + description) quand la règle en a un — c'est
 * ce que script.js utilise pour appliquer une correction précisément,
 * sans ré-exécuter de regex côté UI.
 */
(function (global) {
  'use strict';

  function labels() {
    return (global.I18n && global.I18n.fr && global.I18n.fr.analyzer)
      ? global.I18n.fr.analyzer.labels
      : { critical: 'Bug critique', toCheck: 'À vérifier', simplification: 'Simplification possible' };
  }
  function messages() {
    return (global.I18n && global.I18n.fr && global.I18n.fr.analyzer)
      ? global.I18n.fr.analyzer.messages
      : null;
  }

  /* ── Préprocesseur : neutralise le contenu des commentaires // et /* *\/
     avant l'analyse, en conservant la longueur et les retours à la ligne
     (donc les numéros de ligne et les index restent exacts). Approximation
     volontaire, pas un vrai lexer C# : les // ou /* à l'intérieur d'une
     chaîne de caractères sont ignorés (ne déclenchent pas un faux
     commentaire). */
  function stripComments(code) {
    let result = '';
    let i = 0;
    const n = code.length;
    let inString = false, stringChar = '';
    while (i < n) {
      const c = code[i], next = code[i + 1];
      if (inString) {
        result += c;
        if (c === '\\' && i + 1 < n) { result += code[i + 1]; i += 2; continue; }
        if (c === stringChar) inString = false;
        i++;
        continue;
      }
      if (c === '"' || c === "'") { inString = true; stringChar = c; result += c; i++; continue; }
      if (c === '/' && next === '/') {
        while (i < n && code[i] !== '\n') { result += ' '; i++; }
        continue;
      }
      if (c === '/' && next === '*') {
        result += '  '; i += 2;
        while (i < n && !(code[i] === '*' && code[i + 1] === '/')) { result += code[i] === '\n' ? '\n' : ' '; i++; }
        if (i < n) { result += '  '; i += 2; }
        continue;
      }
      result += c; i++;
    }
    return result;
  }

  /* ── Extrait le contenu entre la parenthèse ouvrante (déjà consommée
     par le regex) et sa fermante correspondante, en comptant les
     parenthèses imbriquées. Utilisé pour juger si un argument est un
     littéral de chaîne (donc sans risque), ou commence par un nom de
     variable "entrée utilisateur". */
  function extractParenArg(code, openParenIndex) {
    let depth = 1, i = openParenIndex + 1;
    const start = i;
    while (i < code.length && depth > 0) {
      if (code[i] === '(') depth++;
      else if (code[i] === ')') { depth--; if (depth === 0) break; }
      i++;
    }
    return code.slice(start, i);
  }

  function isStringLiteralArg(arg) {
    const t = arg.trim();
    return /^@?"([^"\\]|\\.)*"$/.test(t) || /^'([^'\\]|\\.)*'$/.test(t);
  }

  const USER_INPUT_PREFIX = /^(input|request|query|body|param|args|form)/i;

  /* ── Détection par proximité pour guid-in-loop-tostring : pas un simple
     pattern, donc pas une regex unique — un rule.detect(code) renvoie des
     "pseudo-matches" compatibles avec le même format que match[0]/.index
     qu'une regex, pour que analyzeCode() les traite de façon uniforme. */
  function detectGuidInLoop(code) {
    const loopRegex = /\bfor\s*\(|\bforeach\s*\(|\bwhile\s*\(/g;
    const guidToStringRegex = /Guid\.NewGuid\s*\(\s*\)\s*\.ToString\s*\(\s*(?:"[A-Za-z]")?\s*\)/;
    const hits = [];
    let m;
    while ((m = loopRegex.exec(code)) !== null) {
      const windowEnd = Math.min(code.length, m.index + 200);
      const windowText = code.slice(m.index, windowEnd);
      const inner = guidToStringRegex.exec(windowText);
      if (inner) {
        const absoluteIndex = m.index + inner.index;
        const text = inner[0];
        hits.push(Object.assign([text], { index: absoluteIndex }));
      }
    }
    return hits;
  }

  const ANALYZER_RULES = [
    {
      id: 'empty-ctor',
      severity: 'fail',
      get label() { return labels().critical; },
      // new Guid() sans argument -> Guid.Empty à chaque fois
      regex: /\bnew\s+Guid\s*\(\s*\)/g,
      autoFix: {
        pattern: /\bnew\s+Guid\s*\(\s*\)/g,
        replacement: 'Guid.NewGuid()',
        description: 'Remplacer new Guid() par Guid.NewGuid()',
      },
      message: (m) => {
        const msgs = messages();
        return msgs ? msgs.emptyCtor()
          : `<code>new Guid()</code> renvoie toujours <code>Guid.Empty</code> (00000000-…). C'est presque certainement une faute de frappe pour <code>Guid.NewGuid()</code>. Sans correction, chaque enregistrement reçoit le même ID.`;
      }
    },
    {
      id: 'parse-unsafe',
      severity: 'warn',
      get label() { return labels().toCheck; },
      // Guid.Parse( sans TryParse à proximité
      regex: /\bGuid\.Parse\s*\(/g,
      // Ne pas signaler : un littéral de chaîne constant (aucun risque), ni
      // un argument "entrée utilisateur" déjà couvert, plus précisément,
      // par la règle guid-parse-user-input (évite un doublon).
      shouldSkip: (code, match) => {
        const openParenIndex = match.index + match[0].length - 1;
        const arg = extractParenArg(code, openParenIndex);
        if (isStringLiteralArg(arg)) return true;
        if (USER_INPUT_PREFIX.test(arg.trim())) return true;
        return false;
      },
      message: (m) => {
        const msgs = messages();
        return msgs ? msgs.parseUnsafe()
          : `<code>Guid.Parse(...)</code> lève une <code>FormatException</code> non gérée si la chaîne est invalide. Si la valeur vient d'un utilisateur, d'une requête HTTP ou d'un fichier externe, préférez <code>Guid.TryParse(...)</code>.`;
      }
    },
    {
      id: 'manual-strip',
      severity: 'info',
      get label() { return labels().simplification; },
      // .ToString().Replace("-", "") au lieu de .ToString("N")
      regex: /\.ToString\(\s*\)\s*\.Replace\(\s*"-"\s*,\s*""\s*\)/g,
      autoFix: {
        pattern: /\.ToString\(\s*\)\s*\.Replace\(\s*"-"\s*,\s*""\s*\)/g,
        replacement: '.ToString("N")',
        description: 'Remplacer par .ToString("N")',
      },
      message: (m) => {
        const msgs = messages();
        return msgs ? msgs.manualStrip()
          : `Retirer les tirets manuellement peut être remplacé par <code>.ToString("N")</code> — plus rapide et plus lisible.`;
      }
    },
    {
      id: 'empty-string-compare',
      severity: 'info',
      get label() { return labels().simplification; },
      // comparaison à la chaîne "00000000-0000-0000-0000-000000000000"
      regex: /["']00000000-0000-0000-0000-000000000000["']/g,
      message: (m) => {
        const msgs = messages();
        return msgs ? msgs.emptyStringCompare()
          : `Comparer à la chaîne littérale du GUID vide est fragile (sensible à la casse/au format). Utilisez <code>== Guid.Empty</code> à la place.`;
      }
    },
    {
      id: 'guid-in-loop-tostring',
      severity: 'warn',
      get label() { return labels().toCheck; },
      detect: detectGuidInLoop,
      message: (m) => {
        const msgs = messages();
        return msgs ? msgs.guidInLoop()
          : `Générer et convertir un GUID en string dans une boucle alloue et formate à chaque itération. Sortez l'appel de la boucle si possible.`;
      }
    },
    {
      id: 'short-id-substring',
      severity: 'fail',
      get label() { return labels().critical; },
      regex: /\.ToString\s*\(\s*"N"\s*\)\s*\.Substring\s*\(\s*0\s*,\s*(\d{1,2})\s*\)/g,
      message: (m) => {
        const n = m[1];
        const msgs = messages();
        return msgs ? msgs.shortIdSubstring(n)
          : `Tronquer un GUID à ${n} caractères réduit l'espace à 16^${n} possibilités — collision garantie à l'échelle. Préférez générer un identifiant court dédié (NanoID, base62).`;
      }
    },
    {
      id: 'orderby-tostring',
      severity: 'warn',
      get label() { return labels().toCheck; },
      regex: /\.OrderBy\s*\(\s*\w+\s*=>\s*\w+\.Id\.ToString\s*\(\s*\)/g,
      message: (m) => {
        const msgs = messages();
        return msgs ? msgs.orderByToString()
          : `Trier par chaîne trie alphabétiquement, pas par ordre Guid. Utilisez <code>.OrderBy(x => x.Id)</code> — la comparaison Guid est plus rapide et suit l'ordre .NET interne.`;
      }
    },
    {
      id: 'guid-parse-user-input',
      severity: 'warn',
      get label() { return labels().toCheck; },
      regex: /\bGuid\.Parse\s*\(\s*(input|request|query|body|param|args|form)\w*/gi,
      message: (m) => {
        const msgs = messages();
        return msgs ? msgs.guidParseUserInput()
          : `<code>Guid.Parse()</code> sur une entrée utilisateur lève une <code>FormatException</code> non gérée. Utilisez <code>Guid.TryParse()</code>.`;
      }
    },
    {
      id: 'default-guid-compare',
      severity: 'info',
      get label() { return labels().simplification; },
      regex: /==\s*default\s*\(\s*Guid\s*\)/g,
      autoFix: {
        pattern: /==\s*default\s*\(\s*Guid\s*\)/g,
        replacement: '== Guid.Empty',
        description: 'Remplacer par == Guid.Empty',
      },
      message: (m) => {
        const msgs = messages();
        return msgs ? msgs.defaultGuidCompare()
          : `<code>default(Guid)</code> === <code>Guid.Empty</code>. Par convention, préférez <code>== Guid.Empty</code> — plus lisible.`;
      }
    },
    {
      id: 'string-guid-equality',
      severity: 'warn',
      get label() { return labels().toCheck; },
      regex: /\.ToString\s*\(\s*\)\s*==\s*["']/g,
      message: (m) => {
        const msgs = messages();
        return msgs ? msgs.stringGuidEquality()
          : `Comparer des GUIDs en tant que chaînes est sensible à la casse et au format. Comparez les Guid eux-mêmes : <code>guidA == guidB</code>.`;
      }
    },
    {
      id: 'magic-format-lower',
      severity: 'info',
      get label() { return labels().simplification; },
      regex: /\.ToString\s*\(\s*"D"\s*\)\s*\.ToLower\s*\(\s*\)/g,
      autoFix: {
        pattern: /\.ToString\s*\(\s*"D"\s*\)\s*\.ToLower\s*\(\s*\)/g,
        replacement: '.ToString("D")',
        description: 'Retirer le ToLower() redondant',
      },
      message: (m) => {
        const msgs = messages();
        return msgs ? msgs.magicFormatLower()
          : `<code>ToString("D")</code> est déjà en minuscules par défaut. <code>ToLower()</code> est redondant.`;
      }
    },
  ];

  function getLineNumber(code, index) {
    return code.slice(0, index).split('\n').length;
  }

  function analyzeCode(code) {
    // Les regex tournent sur le code sans commentaires (même longueur, mêmes
    // retours à la ligne) pour ignorer "// new Guid()" ou "/* Guid.Parse(x) */" ;
    // le texte original (avec commentaires) sert pour shouldSkip et pour le
    // snippet affiché, les index restant valables dans les deux versions.
    const scanCode = stripComments(code);
    const findings = [];

    ANALYZER_RULES.forEach(rule => {
      const matches = [];
      if (rule.detect) {
        rule.detect(scanCode).forEach(h => matches.push(h));
      } else {
        let match;
        rule.regex.lastIndex = 0;
        while ((match = rule.regex.exec(scanCode)) !== null) {
          matches.push(match);
          if (rule.regex.lastIndex === match.index) rule.regex.lastIndex++; // garde-fou anti boucle infinie
        }
      }

      matches.forEach(match => {
        if (rule.shouldSkip && rule.shouldSkip(code, match)) return;
        findings.push({
          ruleId: rule.id,
          index: match.index,
          line: getLineNumber(code, match.index),
          severity: rule.severity,
          label: rule.label,
          message: rule.message(match),
          snippet: match[0],
          autoFix: rule.autoFix ? { replacement: rule.autoFix.replacement, description: rule.autoFix.description } : null,
        });
      });
    });

    return findings.sort((a, b) => a.index - b.index);
  }

  const SEVERITY_ORDER = { fail: 0, warn: 1, info: 2 };
  const SEVERITY_ICON = { fail: '🔴', warn: '🟡', info: '🔵' };

  global.AnalyzerRules = { ANALYZER_RULES, analyzeCode, getLineNumber, SEVERITY_ORDER, SEVERITY_ICON };
})(window);