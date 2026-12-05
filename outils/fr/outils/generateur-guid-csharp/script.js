/**
 * Module : script.js (orchestration — pas une IIFE avec API exposée,
 * c'est le point d'entrée de la page)
 *
 * Dépendances (dans cet ordre, voir index.html) :
 *   uuid-utils.js, analyzer-rules.js, exporters.js, snippets.js,
 *   share-link.js, i18n.js — tous chargés avant ce fichier.
 *
 * Contient : le state applicatif, le câblage de tous les onglets
 * existants (Générer/Lot/Valider/Analyseur/ID typé/Court/Comparer/
 * Historique/Extraits de code), et la logique du nouvel onglet
 * "🤔 v4 ou v7 ?" (questionnaire + moteur de recommandation).
 *
 * Portée i18n : les chaînes de chrome réutilisable viennent de
 * window.I18n.fr.*. Le CONTENU du décideur (intitulés des questions/
 * options, paragraphes "Pourquoi", mises en garde, liens) est une
 * donnée métier propre à cette fonctionnalité, pas du chrome générique
 * — elle reste définie ici (DQ_QUESTIONS / VERDICTS), au même titre que
 * les extraits de code vivent dans snippets.js plutôt que dans i18n.js.
 */
(function () {
'use strict';

const U = window.UuidUtils;
const A = window.AnalyzerRules;
const E = window.UuidExporters;
const S = window.UuidSnippets;
const L = window.ShareLink;
const T = window.I18n.fr;

/* ── THÈME ── */
function toggleTheme() {
  const dark = document.body.classList.toggle('dark');
  document.getElementById('themeBtn').textContent = dark ? '☀️ Clair' : '🌙 Sombre';
  localStorage.setItem('devtoolbox-theme', dark ? 'dark' : 'light');
}
window.toggleTheme = toggleTheme;
(function () {
  const s = localStorage.getItem('devtoolbox-theme') ||
    (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  if (s === 'dark') { document.body.classList.add('dark'); document.getElementById('themeBtn').textContent = '☀️ Clair'; }
})();

/* ── TOAST ── */
function toast(msg, dur = 1800) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), dur);
}

async function copyText(text, label) {
  const l = label || T.toast.copied;
  try {
    await navigator.clipboard.writeText(text);
    toast('✅ ' + l);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    toast('✅ ' + l);
  }
}

/* ── ÉTAT ── */
let currentUUID = U.generateUUIDv4();
let currentVersion = 'v4';
let currentFormat = 'D';
let currentUppercase = false;
let batchFormat = 'D';
let batchVersion = 'v4';
let batchGuids = [];
let batchSeedState = null; // { version, count, seed, ts } du dernier lot généré — alimente "Partager ce lot"
const history = [];
let currentSnippet = 'basic';

/* ── CHANGEMENT DE SECTION ── */
const sections = ['generate','batch','validate','analyzer','typedid','shortguid','compare','decideur','history','snippets'];
function showSection(name) {
  sections.forEach(s => {
    document.getElementById(`sec-${s}`).style.display = s === name ? '' : 'none';
  });
  document.querySelectorAll('.section-tab').forEach(t => {
    t.classList.toggle('active', t.dataset.section === name);
  });
  if (name === 'history') renderHistory();
  if (name === 'snippets') S.render(currentSnippet, currentUUID);
}
document.querySelectorAll('.section-tab').forEach(t => {
  t.addEventListener('click', () => showSection(t.dataset.section));
});

/* ── SECTION GÉNÉRER ── */
function updateGuidDisplay() {
  const el = document.getElementById('guidDisplay');
  el.textContent = U.formatUUID(currentUUID, currentFormat, currentUppercase);
  el.classList.remove('fresh');
  void el.offsetWidth;
  el.classList.add('fresh');
  document.getElementById('formatDesc').textContent = T.format[currentFormat] || '';
  // Le rendu de l'extrait de code se fait uniquement en arrivant sur l'onglet
  // Extraits de code (voir showSection), pas à chaque génération — inutile de
  // recalculer un snippet affiché nulle part tant qu'on n'est pas sur cet onglet.
}

function generate() {
  currentUUID = U.generateByVersion(currentVersion);
  updateGuidDisplay();
  addToHistory(currentUUID);
}

document.getElementById('generateBtn').addEventListener('click', generate);
document.getElementById('copyGuidBtn').addEventListener('click', () => {
  copyText(U.formatUUID(currentUUID, currentFormat, currentUppercase), T.toast.guidCopied);
});
document.getElementById('shareLinkBtn').addEventListener('click', () => {
  copyText(L.buildShareLink({ uuid: currentUUID, format: currentFormat, uppercase: currentUppercase }), T.toast.linkCopied);
});

document.querySelectorAll('[data-version]').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-version]').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    currentVersion = btn.dataset.version;
    generate();
  });
});

document.querySelectorAll('.fmt-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.fmt-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    currentFormat = btn.dataset.format;
    updateGuidDisplay();
  });
});

document.getElementById('uppercaseCheck').addEventListener('change', e => {
  currentUppercase = e.target.checked;
  updateGuidDisplay();
});

/* ── RACCOURCI CLAVIER ── */
document.addEventListener('keydown', e => {
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'g' || e.key === 'G') generate();
});

/* ── SECTION LOT ── */
document.querySelectorAll('[data-bfmt]').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-bfmt]').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    batchFormat = btn.dataset.bfmt;
    renderBatch();
  });
});

document.querySelectorAll('[data-bversion]').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-bversion]').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    batchVersion = btn.dataset.bversion;
  });
});

function generateBatch(count, version, seed, ts) {
  batchSeedState = { version, count, seed: seed.toString(), ts };
  batchGuids = U.generateBatchFromSeed(batchSeedState);
}

document.getElementById('batchGenBtn').addEventListener('click', () => {
  const count = parseInt(document.getElementById('batchCount').value);
  const upper = document.getElementById('batchUppercase').checked;
  generateBatch(count, batchVersion, U.randomSeed64(), Date.now());
  batchGuids.forEach(g => addToHistory(g));
  renderBatch(upper);
  document.getElementById('copyAllBtn').style.display = '';
  document.getElementById('batchExportRow').style.display = '';
  document.getElementById('shareBatchBtn').style.display = '';
  refreshExportPreview();
});

document.getElementById('shareBatchBtn').addEventListener('click', () => {
  if (!batchSeedState) return;
  copyText(L.buildBatchShareLink(batchSeedState), T.toast.linkCopied);
});

function renderBatch(upper) {
  const u = upper !== undefined ? upper : document.getElementById('batchUppercase').checked;
  const list = document.getElementById('batchOutput');
  if (!batchGuids.length) { list.innerHTML = ''; return; }
  list.innerHTML = `<div class="batch-list">${
    batchGuids.map((g, i) => {
      const formatted = U.formatUUID(g, batchFormat, u);
      const escaped = formatted.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
      return `<div class="batch-item">
        <span class="batch-num">${i + 1}</span>
        <span class="batch-val">${escaped}</span>
        <button class="batch-copy" data-val="${escaped}">Copier</button>
      </div>`;
    }).join('')
  }</div>`;
  list.querySelectorAll('.batch-copy').forEach(btn => {
    btn.addEventListener('click', () => copyText(btn.dataset.val, T.toast.copied));
  });
}

document.getElementById('batchUppercase').addEventListener('change', () => { renderBatch(); if (batchGuids.length) refreshExportPreview(); });
document.getElementById('copyAllBtn').addEventListener('click', () => {
  const upper = document.getElementById('batchUppercase').checked;
  const all = batchGuids.map(g => U.formatUUID(g, batchFormat, upper)).join('\n');
  copyText(all, T.toast.batchCopied(batchGuids.length));
});

/* ── SECTION VALIDER ── */
// Construit la ligne de métadonnées (version/variant/horodatage) ET les
// avertissements contextuels à partir du résultat de U.inspectGuid(). Partagé
// par le validateur simple ; le mode batch reste volontairement plus sobre
// (juste la colonne "version"), les callouts n'ayant pas leur place dans un tableau.
function buildValidatorMeta(meta) {
  const now = new Date();
  let metaLine = T.validator.versionLine(meta.version, meta.variant);

  if (meta.timestamp) {
    const iso = meta.timestamp.toISOString().replace('T', ' ').replace('Z', ' UTC');
    const rel = U.relativeTimeFr(meta.timestamp, now);
    metaLine += `<br>${T.validator.createdAt(iso)} ${T.validator.createdAtRelative(rel)}`;
  } else if (meta.version === 4) {
    metaLine += `<br>${T.validator.v4NoTimestamp}`;
  }

  let warnings = '';
  if (meta.version === 4 && meta.variantCode !== 'rfc') {
    warnings += `<div class="callout callout-warn">⚠️ ${T.validator.nonStandardVariant}</div>`;
  }
  if (meta.version === 7 && meta.timestamp) {
    const FIVE_MIN_MS = 5 * 60 * 1000;
    if (meta.timestamp.getTime() - now.getTime() > FIVE_MIN_MS) {
      warnings += `<div class="callout callout-warn">⚠️ ${T.validator.futureTimestamp}</div>`;
    }
  }
  if (meta.version === 0) {
    warnings += `<div class="callout callout-info">ℹ️ ${T.validator.versionZero}</div>`;
  }

  return { metaLine, warnings };
}

document.getElementById('validatorInput').addEventListener('input', function () {
  const s = this.value.trim();
  const result = document.getElementById('validatorResult');
  const fmtSection = document.getElementById('validatorFormats');
  const btnContainer = document.getElementById('vfmtBtns');
  const converted = document.getElementById('convertedOutput');

  if (!s) {
    this.classList.remove('valid', 'invalid');
    result.className = 'validator-result';
    fmtSection.style.display = 'none';
    return;
  }

  const { valid, format } = U.detectGuidFormat(s);
  if (valid) {
    this.classList.add('valid');
    this.classList.remove('invalid');
    const hex = U.extractHex(s);
    const canonical = `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
    const meta = U.inspectGuid(hex);
    const { metaLine, warnings } = buildValidatorMeta(meta);
    result.className = 'validator-result ok show';
    result.innerHTML = `${T.validator.valid(format)}<br>${metaLine}${warnings}`;
    fmtSection.style.display = '';
    btnContainer.innerHTML = ['D','N','B','P','X'].map(f =>
      `<button class="vfmt-chip${f===format?' active':''}" data-vfmt="${f}" data-uuid="${canonical}">${f}</button>`
    ).join('');
    converted.innerHTML = '';
    btnContainer.querySelectorAll('.vfmt-chip').forEach(btn => {
      btn.addEventListener('click', () => {
        btnContainer.querySelectorAll('.vfmt-chip').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        const out = U.formatUUID(btn.dataset.uuid, btn.dataset.vfmt, false);
        const escapedOut = out.replace(/'/g, "\\'");
        converted.innerHTML = `<div style="display:flex;align-items:center;gap:8px;margin-top:4px">
          <code style="background:var(--code-bg);color:var(--code-color);padding:8px 12px;border-radius:8px;font-family:var(--mono);font-size:.83rem;flex:1;word-break:break-all">${out}</code>
          <button class="btn btn-sm" onclick="navigator.clipboard.writeText('${escapedOut}').then(()=>document.getElementById('toast').textContent='✅ Copié !',document.getElementById('toast').classList.add('show'),setTimeout(()=>document.getElementById('toast').classList.remove('show'),1800))">Copier</button>
        </div>`;
      });
    });
  } else {
    this.classList.add('invalid');
    this.classList.remove('valid');
    result.className = 'validator-result err show';
    result.textContent = T.validator.invalid;
    fmtSection.style.display = 'none';
  }
});

/* ── SECTION VALIDER : MODE BATCH ── */
let batchInvalidGuids = [];

function runBatchValidate() {
  const raw = document.getElementById('validatorBatchInput').value;
  const resultsEl = document.getElementById('batchValidateResults');
  const summaryEl = document.getElementById('batchValidateSummary');
  const copyBtn = document.getElementById('batchCopyInvalidBtn');

  const nonEmptyLines = raw.split('\n')
    .map((text, i) => ({ lineNo: i + 1, text }))
    .filter(l => l.text.trim() !== '');

  if (!nonEmptyLines.length) {
    resultsEl.innerHTML = '';
    summaryEl.textContent = '';
    copyBtn.style.display = 'none';
    batchInvalidGuids = [];
    return;
  }

  let validCount = 0;
  const invalidList = [];
  const esc = s => s.replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const rows = nonEmptyLines.map(({ lineNo, text }) => {
    const trimmed = text.trim();
    const { valid, format } = U.detectGuidFormat(trimmed);
    let versionCell = '—';
    if (valid) {
      validCount++;
      versionCell = String(U.inspectGuid(U.extractHex(trimmed)).version);
    } else {
      invalidList.push(trimmed);
    }
    return `<tr>
      <td>${lineNo}</td>
      <td style="font-family:var(--mono);word-break:break-all">${esc(trimmed)}</td>
      <td>${valid ? T.validator.batchValidYes : T.validator.batchValidNo}</td>
      <td>${valid ? format : '—'}</td>
      <td>${versionCell}</td>
    </tr>`;
  }).join('');

  resultsEl.innerHTML = `<div style="overflow-x:auto"><table class="plain-table">
    <thead><tr>
      <th>${T.validator.batchColLine}</th><th>${T.validator.batchColGuid}</th>
      <th>${T.validator.batchColValid}</th><th>${T.validator.batchColFormat}</th><th>${T.validator.batchColVersion}</th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;

  summaryEl.textContent = T.validator.batchSummary(validCount, nonEmptyLines.length);
  batchInvalidGuids = invalidList;
  copyBtn.style.display = invalidList.length ? '' : 'none';
}

document.getElementById('validatorBatchInput').addEventListener('input', runBatchValidate);
document.getElementById('batchCopyInvalidBtn').addEventListener('click', () => {
  if (!batchInvalidGuids.length) { toast(T.validator.batchNoInvalid); return; }
  copyText(batchInvalidGuids.join('\n'), T.toast.copied);
});

/* ── SECTION ANALYSEUR (linter interactif : règles, auto-fix, diff) ── */
const ANALYZER_STORAGE_KEY = 'devtoolbox-analyzer-code';

// analyzerBaseline = code tel qu'il était au dernier "Analyser" explicite
// (clic sur Analyser, chargement d'un exemple, ou restauration depuis un
// lien/localStorage). Le diff AVANT/APRÈS compare toujours cette référence
// à l'état courant du textarea — les corrections (unitaires ou en masse)
// ne la modifient jamais, seul un nouveau clic sur "Analyser" le fait.
let analyzerBaseline = null;
let diffVisible = false;

function persistAnalyzerCode(code) {
  try { localStorage.setItem(ANALYZER_STORAGE_KEY, code); } catch (e) { /* stockage indisponible : on continue sans persister */ }
}

function renderFindings(findings) {
  const container = document.getElementById('analyzerResults');
  const summary = document.getElementById('analyzeSummary');

  if (!findings.length) {
    summary.textContent = '';
    container.innerHTML = `<div class="callout callout-pass">${T.analyzer.none}</div>`;
    document.getElementById('fixAllBtn').style.display = 'none';
    return;
  }

  const counts = { fail: 0, warn: 0, info: 0 };
  findings.forEach(f => counts[f.severity]++);
  summary.textContent = T.analyzer.summary(counts.fail, counts.warn, counts.info);
  document.getElementById('fixAllBtn').style.display = findings.some(f => f.autoFix) ? '' : 'none';

  container.innerHTML = findings.map(f => {
    const cls = f.severity === 'fail' ? 'callout-fail' : f.severity === 'warn' ? 'callout-warn' : 'callout-info';
    const escapedSnippet = f.snippet.replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const fixBtn = f.autoFix
      ? `<br><button class="finding-apply-btn" data-fix-index="${f.index}" data-fix-length="${f.snippet.length}" data-fix-replacement="${encodeURIComponent(f.autoFix.replacement)}">${T.analyzer.applyFixBtn}</button>`
      : '';
    return `<div class="callout ${cls}" style="margin:0 0 10px">
      <strong>${A.SEVERITY_ICON[f.severity]} Ligne ${f.line} — ${f.label}</strong><br>
      ${f.message}<br>
      <code style="margin-top:6px;display:inline-block">${escapedSnippet}</code>
      ${fixBtn}
    </div>`;
  }).join('');

  container.querySelectorAll('[data-fix-index]').forEach(btn => {
    btn.addEventListener('click', () => {
      applyFixAt(parseInt(btn.dataset.fixIndex, 10), parseInt(btn.dataset.fixLength, 10), decodeURIComponent(btn.dataset.fixReplacement));
    });
  });
}

function renderDiff(before, after) {
  const esc = s => s.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const linesBefore = before.split('\n'), linesAfter = after.split('\n');
  const max = Math.max(linesBefore.length, linesAfter.length);
  let left = '', right = '';
  for (let i = 0; i < max; i++) {
    const a = linesBefore[i] !== undefined ? linesBefore[i] : '';
    const b = linesAfter[i] !== undefined ? linesAfter[i] : '';
    const changed = a !== b;
    left += `<div class="diff-line${changed ? ' diff-removed' : ''}"><span class="diff-lineno">L${i + 1}</span><span class="diff-code">${esc(a) || ' '}</span></div>`;
    right += `<div class="diff-line${changed ? ' diff-added' : ''}"><span class="diff-lineno">L${i + 1}</span><span class="diff-code">${esc(b) || ' '}</span></div>`;
  }
  document.getElementById('analyzerDiff').innerHTML = `<div class="diff-wrap">
    <div class="diff-col diff-col-before"><div class="diff-col-header">${T.analyzer.diffBefore}</div>${left}</div>
    <div class="diff-col diff-col-after"><div class="diff-col-header">${T.analyzer.diffAfter}</div>${right}</div>
  </div>`;
}

function updateDiffAvailability() {
  const current = document.getElementById('analyzerInput').value;
  const hasDiff = analyzerBaseline !== null && current !== analyzerBaseline;
  const btn = document.getElementById('showDiffBtn');
  btn.style.display = hasDiff ? '' : 'none';
  if (!hasDiff) {
    diffVisible = false;
    btn.textContent = T.analyzer.showDiff;
    document.getElementById('analyzerDiff').style.display = 'none';
  } else if (diffVisible) {
    renderDiff(analyzerBaseline, current); // garder le diff à jour s'il était déjà ouvert
  }
}

function runAnalysis() {
  const code = document.getElementById('analyzerInput').value;
  renderFindings(A.analyzeCode(code));
  updateDiffAvailability();
}

function applyFixAt(index, length, replacement) {
  const textarea = document.getElementById('analyzerInput');
  const code = textarea.value;
  textarea.value = code.slice(0, index) + replacement + code.slice(index + length);
  persistAnalyzerCode(textarea.value);
  toast(T.toast.fixApplied);
  runAnalysis();
}

document.getElementById('analyzeBtn').addEventListener('click', () => {
  analyzerBaseline = document.getElementById('analyzerInput').value;
  document.getElementById('fixSummaryLine').textContent = '';
  persistAnalyzerCode(analyzerBaseline);
  runAnalysis();
});

document.getElementById('fixAllBtn').addEventListener('click', () => {
  const textarea = document.getElementById('analyzerInput');
  const code = textarea.value;
  const findings = A.analyzeCode(code);
  // bas en haut (index décroissant) pour qu'une correction n'invalide jamais
  // l'index déjà calculé d'une correction plus haut dans le fichier
  const fixable = findings.filter(f => f.autoFix).sort((a, b) => b.index - a.index);
  let fixedCode = code;
  fixable.forEach(f => {
    fixedCode = fixedCode.slice(0, f.index) + f.autoFix.replacement + fixedCode.slice(f.index + f.snippet.length);
  });
  textarea.value = fixedCode;
  persistAnalyzerCode(fixedCode);
  document.getElementById('fixSummaryLine').textContent = T.analyzer.fixSummary(fixable.length, findings.length - fixable.length);
  runAnalysis();
});

document.getElementById('showDiffBtn').addEventListener('click', () => {
  diffVisible = !diffVisible;
  document.getElementById('showDiffBtn').textContent = diffVisible ? T.analyzer.hideDiff : T.analyzer.showDiff;
  document.getElementById('analyzerDiff').style.display = diffVisible ? '' : 'none';
  if (diffVisible) renderDiff(analyzerBaseline, document.getElementById('analyzerInput').value);
});

document.getElementById('analyzerInput').addEventListener('input', () => {
  persistAnalyzerCode(document.getElementById('analyzerInput').value);
  updateDiffAvailability();
});

document.getElementById('shareAnalysisBtn').addEventListener('click', () => {
  const { url, truncated } = L.buildAnalyzeShareLink(document.getElementById('analyzerInput').value);
  copyText(url, truncated ? T.analyzer.shareAnalysisTruncated : T.analyzer.shareAnalysisCopied);
});

/* ── Exemples prêts à coller (15-25 lignes, déclenchent des règles précises) ── */
const ANALYZER_EXAMPLES = {
  1: `using System;
using Microsoft.EntityFrameworkCore;

public class Commande
{
    public Guid Id { get; set; } = new Guid();
    public string Client { get; set; } = string.Empty;
    public decimal Total { get; set; }
    public DateTime CreeLe { get; set; }
}

public class AppDbContext : DbContext
{
    public DbSet<Commande> Commandes { get; set; } = null!;

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.Entity<Commande>()
            .Property(c => c.Id)
            .ValueGeneratedOnAdd();
    }
}`,

  2: `using Microsoft.AspNetCore.Mvc;

[ApiController]
[Route("api/commandes")]
public class CommandesController : ControllerBase
{
    private readonly ICommandeRepository _repo;

    public CommandesController(ICommandeRepository repo)
    {
        _repo = repo;
    }

    [HttpGet]
    public async Task<IActionResult> GetById([FromQuery] string requestId)
    {
        var id = Guid.Parse(requestId);
        var commande = await _repo.FindByIdAsync(id);
        return commande is null ? NotFound() : Ok(commande);
    }
}`,

  3: `public class Session
{
    public Guid Id { get; set; } = new Guid();                    // bug 1 : empty-ctor
    public Guid UserId { get; set; }
    public string Token { get; set; } = string.Empty;

    public bool EstVide()
    {
        return Id == default(Guid);                                // bug 2 : default-guid-compare
    }

    public string IdCompact()
    {
        return Id.ToString().Replace("-", "");                     // bug 3 : manual-strip
    }

    public string IdAffiche()
    {
        return Id.ToString("D").ToLower();                          // bug 4 : magic-format-lower
    }

    public bool EstIdConnu()
    {
        return Id.ToString() == "11111111-1111-1111-1111-111111111111";    // bug 5 : string-guid-equality
    }
}`,
};

function loadAnalyzerExample(n) {
  const code = ANALYZER_EXAMPLES[n];
  document.getElementById('analyzerInput').value = code;
  analyzerBaseline = code;
  document.getElementById('fixSummaryLine').textContent = '';
  persistAnalyzerCode(code);
  runAnalysis();
}
document.getElementById('exampleBtn1').addEventListener('click', () => loadAnalyzerExample(1));
document.getElementById('exampleBtn2').addEventListener('click', () => loadAnalyzerExample(2));
document.getElementById('exampleBtn3').addEventListener('click', () => loadAnalyzerExample(3));

/* ── Restauration au chargement (localStorage — voir aussi loadFromHash
   plus bas, qui a priorité si un lien #analyze= explicite est présent) ── */
function restoreAnalyzerFromStorage() {
  let saved = null;
  try { saved = localStorage.getItem(ANALYZER_STORAGE_KEY); } catch (e) { /* stockage indisponible */ }
  if (!saved) return;
  document.getElementById('analyzerInput').value = saved;
  analyzerBaseline = saved;
  runAnalysis();
}

function applyAnalyzeCode(code) {
  document.getElementById('analyzerInput').value = code;
  analyzerBaseline = code;
  document.getElementById('fixSummaryLine').textContent = '';
  persistAnalyzerCode(code);
  showSection('analyzer');
  runAnalysis();
}

/* ── SECTION ID TYPÉ ── */
// Mots réservés C# — un identifiant qui matche exactement l'un d'eux ne compile pas
// sans préfixe verbatim @ (ex. "class" -> "@class").
const CSHARP_KEYWORDS = new Set([
  'abstract','as','base','bool','break','byte','case','catch','char','checked','class',
  'const','continue','decimal','default','delegate','do','double','else','enum','event',
  'explicit','extern','false','finally','fixed','float','for','foreach','goto','if',
  'implicit','in','int','interface','internal','is','lock','long','namespace','new',
  'null','object','operator','out','override','params','private','protected','public',
  'readonly','ref','return','sbyte','sealed','short','sizeof','stackalloc','static',
  'string','struct','switch','this','throw','true','try','typeof','uint','ulong',
  'unchecked','unsafe','ushort','using','virtual','void','volatile','while',
]);

// Nettoie une entrée utilisateur en identifiant C# valide. Un identifiant C# ne peut
// pas commencer par un chiffre ; un mot-clé réservé doit être préfixé par @ (verbatim)
// pour rester utilisable comme nom de type. Renvoie aussi un indicateur "changed" pour
// que l'UI puisse prévenir l'utilisateur plutôt que de corriger en silence.
function sanitizeIdentifier(raw, fallback) {
  const original = raw || '';
  let name = original.replace(/[^A-Za-z0-9_]/g, '');
  if (!name) name = fallback;
  if (/^[0-9]/.test(name)) name = '_' + name;
  if (CSHARP_KEYWORDS.has(name)) name = '@' + name;
  return { name, changed: name !== original.trim() && original.trim() !== '' };
}

function generateTypedIdCode(rawName) {
  const { name, changed } = sanitizeIdentifier(rawName, 'CommandeId');
  const bareName = name.replace(/^@/, '');
  const entity = bareName.endsWith('Id') ? bareName.slice(0, -2) : bareName;
  const propName = entity || bareName;
  const warning = changed
    ? `// ⚠️ Nom ajusté en "${name}" pour rester un identifiant C# valide (saisi : "${(rawName || '').trim()}")\n\n`
    : '';

  return `${warning}using System;
using System.ComponentModel;
using System.Text.Json;
using System.Text.Json.Serialization;

// Strongly-Typed ID — empêche de confondre un ${name} avec n'importe quel autre Guid
// (ex. passer un ClientId là où un ${name} est attendu ne compile plus).
[TypeConverter(typeof(${bareName}TypeConverter))]
[JsonConverter(typeof(${bareName}JsonConverter))]
public readonly record struct ${name}(Guid Value) : IComparable<${name}>
{
    public static ${name} New() => new(Guid.NewGuid());
    public static readonly ${name} Empty = new(Guid.Empty);

    public static bool TryParse(string? input, out ${name} result)
    {
        if (Guid.TryParse(input, out var guid))
        {
            result = new ${name}(guid);
            return true;
        }
        result = default;
        return false;
    }

    public int CompareTo(${name} other) => Value.CompareTo(other.Value);
    public override string ToString() => Value.ToString();
}

// Sérialisation JSON — se comporte comme un Guid brut dans les réponses API
public sealed class ${bareName}JsonConverter : JsonConverter<${name}>
{
    public override ${name} Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
        => new(reader.GetGuid());

    public override void Write(Utf8JsonWriter writer, ${name} value, JsonSerializerOptions options)
        => writer.WriteStringValue(value.Value);
}

// TypeConverter — nécessaire pour la liaison de route ASP.NET Core ([HttpGet("{id}")])
public sealed class ${bareName}TypeConverter : TypeConverter
{
    public override bool CanConvertFrom(ITypeDescriptorContext? context, Type sourceType)
        => sourceType == typeof(string) || base.CanConvertFrom(context, sourceType);

    public override object? ConvertFrom(ITypeDescriptorContext? context, System.Globalization.CultureInfo? culture, object value)
        => value is string s && Guid.TryParse(s, out var g) ? new ${name}(g) : base.ConvertFrom(context, culture, value);
}

// ── Entity Framework Core — à ajouter dans OnModelCreating ──
// modelBuilder.Entity<${propName}>()
//     .Property(e => e.Id)
//     .HasConversion(id => id.Value, value => new ${name}(value));

// ── Utilisation ──
// public class ${propName} { public ${name} Id { get; set; } = ${name}.New(); }`;
}

function renderTypedId() {
  const name = document.getElementById('typedIdName').value.trim();
  document.getElementById('typedIdOutput').textContent = generateTypedIdCode(name);
}

document.getElementById('typedIdGenBtn').addEventListener('click', renderTypedId);
document.getElementById('typedIdName').addEventListener('keydown', e => { if (e.key === 'Enter') renderTypedId(); });
document.getElementById('typedIdCopyBtn').addEventListener('click', () => {
  copyText(document.getElementById('typedIdOutput').textContent, T.toast.codeCopied);
});

/* ── SECTION GUID COURT ── */
function shakeInvalid(inputEl) {
  inputEl.classList.add('invalid', 'input-shake');
  setTimeout(() => inputEl.classList.remove('input-shake'), 200);
}
function clearInvalid(inputEl) {
  inputEl.classList.remove('invalid');
}
function isUsableResult(text) {
  return !!text && text !== '—' && !text.startsWith('❌');
}

document.getElementById('sgToShortBtn').addEventListener('click', () => {
  const input = document.getElementById('sgFromGuid');
  const out = document.getElementById('sgShortResult');
  try {
    out.textContent = U.guidToShort(input.value);
    out.style.color = '';
    clearInvalid(input);
  } catch (e) {
    out.textContent = '❌ ' + e.message;
    out.style.color = 'var(--fail)';
    shakeInvalid(input);
  }
});

document.getElementById('sgToGuidBtn').addEventListener('click', () => {
  const input = document.getElementById('sgFromShort');
  const out = document.getElementById('sgGuidResult');
  try {
    out.textContent = U.shortToGuid(input.value);
    out.style.color = '';
    clearInvalid(input);
  } catch (e) {
    out.textContent = '❌ ' + e.message;
    out.style.color = 'var(--fail)';
    shakeInvalid(input);
  }
});

document.getElementById('sgCopyShortBtn').addEventListener('click', () => {
  const text = document.getElementById('sgShortResult').textContent;
  if (isUsableResult(text)) copyText(text, T.toast.copied);
});
document.getElementById('sgCopyGuidBtn').addEventListener('click', () => {
  const text = document.getElementById('sgGuidResult').textContent;
  if (isUsableResult(text)) copyText(text, T.toast.copied);
});

// Échange le contenu des deux champs de saisie (entre les deux blocs) puis
// relance les deux conversions avec les nouvelles valeurs.
document.getElementById('sgSwapBtn').addEventListener('click', () => {
  const fromGuidInput = document.getElementById('sgFromGuid');
  const fromShortInput = document.getElementById('sgFromShort');
  const tmp = fromGuidInput.value;
  fromGuidInput.value = fromShortInput.value;
  fromShortInput.value = tmp;
  document.getElementById('sgToShortBtn').click();
  document.getElementById('sgToGuidBtn').click();
});

/* ── SECTION COMPARATEUR (automatique, debounce 300 ms) ── */
function runCompare() {
  const aVal = document.getElementById('cmpGuidA').value;
  const bVal = document.getElementById('cmpGuidB').value;
  const resultEl = document.getElementById('cmpResult');
  const actionEl = document.getElementById('cmpAction');

  if (!aVal.trim() || !bVal.trim()) {
    resultEl.innerHTML = '';
    actionEl.innerHTML = '';
    return;
  }

  try {
    const r = U.compareGuids(aVal, bVal);
    const rows = [
      [r.logicallyEqual ? T.comparator.equalYes : T.comparator.equalNo, T.comparator.rowLogicalEqual],
      [r.strictStringEqual ? T.comparator.sameYes : T.comparator.sameNo, T.comparator.rowStrictEqual],
      [r.dotNetOrder === 0 ? T.comparator.orderEqual : r.dotNetOrder < 0 ? T.comparator.orderLess : T.comparator.orderGreater, T.comparator.rowDotNetOrder],
      [r.stringOrder === 0 ? T.comparator.orderEqual : r.stringOrder < 0 ? T.comparator.orderLess : T.comparator.orderGreater, T.comparator.rowStringOrder],
      [r.sqlServerOrder === 0 ? T.comparator.orderEqual : r.sqlServerOrder < 0 ? T.comparator.orderLess : T.comparator.orderGreater, T.comparator.rowSqlServerOrder],
    ];
    let html = `<table class="plain-table"><tbody>` +
      rows.map(([v,l]) => `<tr><td style="font-weight:700;white-space:nowrap">${v}</td><td>${l}</td></tr>`).join('') +
      `</tbody></table>`;
    if (!r.logicallyEqual && r.sqlOrderDiffers) {
      html += `<div class="callout callout-warn">${T.comparator.sqlOrderDiffers}</div>`;
    }
    if (!r.logicallyEqual && r.orderDiffers) {
      html += `<div class="callout callout-warn">${T.comparator.orderDiffers}</div>`;
    }
    if (r.logicallyEqual) {
      html += `<div class="callout callout-pass">${T.comparator.equalNote}</div>`;
    }
    resultEl.innerHTML = html;

    // Zone d'action : rien à faire si identiques ; sinon, permettre de partager
    // le cas quand au moins un des deux ordres (chaîne vs .NET, ou chaîne vs SQL
    // Server) diverge — c'est précisément le genre de piège qu'on veut pouvoir
    // montrer à un collègue.
    if (r.logicallyEqual) {
      actionEl.innerHTML = `<div class="callout callout-pass">${T.comparator.noActionNeeded}</div>`;
    } else if (r.orderDiffers || r.sqlOrderDiffers) {
      actionEl.innerHTML = `<button class="btn btn-sm btn-primary" id="cmpShareBtn">${T.comparator.sharePitfallBtn}</button>`;
      document.getElementById('cmpShareBtn').addEventListener('click', () => {
        copyText(L.buildCompareShareLink(aVal, bVal), T.comparator.pitfallCopied);
      });
    } else {
      actionEl.innerHTML = '';
    }
  } catch (e) {
    resultEl.innerHTML = `<div class="callout callout-fail">❌ ${e.message}</div>`;
    actionEl.innerHTML = '';
  }
}

let cmpDebounceTimer = null;
function scheduleCompare() {
  clearTimeout(cmpDebounceTimer);
  cmpDebounceTimer = setTimeout(runCompare, 300);
}
document.getElementById('cmpGuidA').addEventListener('input', scheduleCompare);
document.getElementById('cmpGuidB').addEventListener('input', scheduleCompare);

document.getElementById('cmpSwapBtn').addEventListener('click', () => {
  const aInput = document.getElementById('cmpGuidA');
  const bInput = document.getElementById('cmpGuidB');
  const tmp = aInput.value;
  aInput.value = bInput.value;
  bInput.value = tmp;
  runCompare(); // immédiat, pas de debounce : c'est une action explicite, pas une frappe
});

/* ── EXPORT MULTI-FORMAT DU LOT ── */
function currentExportGuids() {
  const upper = document.getElementById('batchUppercase').checked;
  return batchGuids.map(g => U.formatUUID(g, 'D', upper)); // formats structurés (SQL/C#) : toujours D canonique
}

function refreshExportPreview() {
  if (!batchGuids.length) return;
  const format = document.getElementById('exportFormatSel').value;
  const table = document.getElementById('exportTableName').value;
  const column = document.getElementById('exportColumnName').value;
  const { text } = E.buildExport(format, currentExportGuids(), table, column);
  document.getElementById('exportPreview').textContent = text;
  document.getElementById('exportPreviewWrap').style.display = '';
  const lineCount = text.split('\n').length;
  document.getElementById('exportCounter').textContent = `${text.length} caractère(s) · ${lineCount} ligne(s)`;
}

const SQL_FORMATS = ['sql-server', 'sql-postgres'];
document.getElementById('exportFormatSel').addEventListener('change', function () {
  const needsTable = SQL_FORMATS.includes(this.value);
  const needsColumn = SQL_FORMATS.includes(this.value) || this.value === 'csv';
  document.getElementById('exportTableName').style.display = needsTable ? '' : 'none';
  document.getElementById('exportColumnName').style.display = needsColumn ? '' : 'none';
  refreshExportPreview();
});
document.getElementById('exportTableName').addEventListener('input', refreshExportPreview);
document.getElementById('exportColumnName').addEventListener('input', refreshExportPreview);

document.getElementById('exportCopyBtn').addEventListener('click', () => {
  if (!batchGuids.length) { toast(T.toast.generateFirstBatch); return; }
  refreshExportPreview();
  copyText(document.getElementById('exportPreview').textContent, T.toast.exportCopied);
});

document.getElementById('exportDownloadBtn').addEventListener('click', () => {
  if (!batchGuids.length) { toast(T.toast.generateFirstBatch); return; }
  const format = document.getElementById('exportFormatSel').value;
  const table = document.getElementById('exportTableName').value;
  const column = document.getElementById('exportColumnName').value;
  const { text, ext, mime } = E.buildExport(format, currentExportGuids(), table, column);
  E.downloadTextFile(`guids.${ext}`, text, mime);
  toast(T.toast.fileDownloaded);
});

/* ── HISTORIQUE ── */
function addToHistory(uuid) {
  history.unshift({ uuid, time: new Date() });
  if (history.length > 20) history.pop();
}

function renderHistory() {
  const list = document.getElementById('historyList');
  if (!history.length) {
    list.innerHTML = `<div class="history-empty">${T.history.empty}</div>`;
    return;
  }
  const now = Date.now();
  list.innerHTML = history.map(({ uuid, time }) => {
    const diff = Math.round((now - time) / 1000);
    const rel = diff < 60 ? T.history.relSeconds(diff) : diff < 3600 ? T.history.relMinutes(Math.floor(diff/60)) : T.history.earlier;
    return `<div class="history-item">
      <span class="history-val">${uuid}</span>
      <button class="batch-copy" onclick="navigator.clipboard.writeText('${uuid.replace(/'/g,"\\'")}').then(()=>{})">Copier</button>
      <span class="history-time">${rel}</span>
    </div>`;
  }).join('');
}

document.getElementById('clearHistoryBtn').addEventListener('click', () => {
  history.length = 0;
  renderHistory();
});

/* ── EXTRAITS DE CODE ── */
document.querySelectorAll('.snip-tab').forEach(t => {
  t.addEventListener('click', () => {
    document.querySelectorAll('.snip-tab').forEach(x => x.classList.remove('active'));
    t.classList.add('active');
    currentSnippet = t.dataset.snip;
    S.render(currentSnippet, currentUUID);
  });
});

document.getElementById('snippetCopyBtn').addEventListener('click', () => {
  copyText(document.getElementById('snippetContent').textContent, T.toast.snippetCopied);
});

/* ══════════════════════════════════════════════════════════════════
   DÉCIDEUR v4 ou v7 ?
   ══════════════════════════════════════════════════════════════════ */

const DQ_QUESTIONS = [
  {
    id: 'usage',
    title: 'Ces GUID servent à quoi ?',
    options: [
      { value: 'pk', label: 'Clé primaire de base de données' },
      { value: 'public', label: 'Identifiant public exposé (URL, API publique)' },
      { value: 'token', label: 'Jeton de session / jeton de sécurité' },
      { value: 'shard', label: 'Clé de partitionnement / sharding' },
      { value: 'other', label: 'Autre / je ne sais pas' },
    ],
  },
  {
    id: 'dotnet',
    title: 'Quelle version de .NET utilisez-vous ?',
    options: [
      { value: 'net9', label: '.NET 9 ou plus récent' },
      { value: 'net6_8', label: '.NET 6, 7 ou 8' },
      { value: 'legacy', label: '.NET Framework ou .NET Core antérieur' },
      { value: 'unknown', label: 'Je ne sais pas' },
    ],
  },
  {
    id: 'db',
    title: 'Quel est votre moteur de base de données principal ?',
    options: [
      { value: 'sqlserver', label: 'SQL Server' },
      { value: 'postgres', label: 'PostgreSQL' },
      { value: 'mysql', label: 'MySQL / MariaDB' },
      { value: 'sqlite', label: 'SQLite' },
      { value: 'other', label: 'Autre / pas de BDD' },
    ],
  },
];

// ── Moteur de décision — implémente exactement le tableau de la spec ──
function decide(answers) {
  const { usage, dotnet, db } = answers;
  if (usage === 'token') return 'token';
  if (usage === 'public') return 'public';
  if (usage === 'shard') return 'shard';
  if (usage === 'other' || !usage) return 'default';
  // usage === 'pk'
  if (dotnet === 'net9') return 'pk-net9';
  switch (db) {
    case 'sqlserver': return 'pk-legacy-sqlserver';
    case 'postgres': return 'pk-legacy-postgres';
    case 'mysql': return 'pk-legacy-mysql';
    case 'sqlite': return 'pk-legacy-sqlite';
    default: return 'pk-legacy-other';
  }
}

function dotnetNote(dotnet) {
  if (dotnet === 'net9') return '';
  const label = (DQ_QUESTIONS[1].options.find(o => o.value === dotnet) || {}).label || 'une version antérieure';
  return `\n// ⚠️ nécessite .NET 9 ou plus récent — vous avez indiqué : ${label}`;
}

const FURTHER_GUIDE = { label: 'Guide GUID C# complet (EF Core, ASP.NET Core, pièges SQL Server, UUID v7)', href: '/fr/blog/guide-guid-csharp/' };
const FURTHER_BENCH = { label: 'Benchmarks UUID v4 vs v7 à 100M lignes', href: '/fr/blog/uuid-v4-vs-uuid-v7/' };
const FURTHER_VALIDATE = { label: 'Décoder le timestamp d\'un GUID v7/v1 existant', action: 'validate' };
const FURTHER_SHORT = { label: 'Raccourcir un identifiant public (onglet "Court")', action: 'shortguid' };

const VERDICTS = {
  'pk-net9': {
    version: 'v7',
    why: [
      "UUID v7 encode un timestamp en millisecondes dans les 48 premiers bits, ce qui garantit que les nouvelles valeurs sont (quasi) croissantes dans le temps.",
      "Pour une clé primaire CLUSTERED (SQL Server) ou une table ordonnée par clé, ça élimine la fragmentation d'index que cause un GUID v4 purement aléatoire : chaque insertion va en fin d'index au lieu de se disperser.",
      "Guid.CreateVersion7() est intégré nativement à partir de .NET 9, sans dépendance ni configuration de base de données particulière — contrairement à NEWSEQUENTIALID(), spécifique à SQL Server.",
      "C'est donc l'option la plus simple et la plus portable pour une clé primaire sur une stack récente.",
    ],
    attention: [
      "v7 expose approximativement l'heure de création dans l'ID lui-même. Ce n'est pas un problème pour une clé primaire interne, mais évitez de l'exposer tel quel si l'ordre de création est une information sensible côté client.",
    ],
    code: (dotnet) => `using System;

public class Commande
{
    public Guid Id { get; set; } = Guid.CreateVersion7();${dotnetNote(dotnet)}
}

// EF Core — pas de configuration DB nécessaire, la valeur est générée côté app
modelBuilder.Entity<Commande>()
    .Property(c => c.Id)
    .ValueGeneratedNever(); // on fournit déjà la valeur via CreateVersion7()`,
    further: [FURTHER_GUIDE, FURTHER_BENCH, FURTHER_VALIDATE],
  },

  'pk-legacy-sqlserver': {
    version: 'v4',
    why: [
      "Sans .NET 9, vous n'avez pas Guid.CreateVersion7() en natif — mais le problème de fragmentation reste réel sur SQL Server avec un v4 aléatoire comme clé CLUSTERED.",
      "NEWSEQUENTIALID() génère les valeurs côté SQL Server dans un ordre croissant pour l'instance en cours, ce qui limite la fragmentation d'index sans changer votre code C#.",
      "Ce n'est pas un vrai UUID v4 au sens strict (pas conforme RFC), mais c'est l'équivalent pratique pour cet usage précis sur cette plateforme.",
      "Si vous migrez vers .NET 9 plus tard, vous pourrez basculer vers Guid.CreateVersion7() et retirer cette configuration.",
    ],
    attention: [
      "NEWSEQUENTIALID() n'est prévisible qu'au sein d'un redémarrage du service SQL Server — ne vous en servez pas comme garantie de sécurité, seulement comme optimisation d'index.",
    ],
    code: () => `// EF Core — génération séquentielle côté SQL Server
modelBuilder.Entity<Commande>()
    .Property(c => c.Id)
    .HasDefaultValueSql("NEWSEQUENTIALID()");

// Le C# reste simple : EF Core laisse SQL Server générer la valeur à l'insertion
public class Commande
{
    public Guid Id { get; set; } // pas besoin d'assigner Guid.NewGuid() ici
}`,
    further: [FURTHER_GUIDE, FURTHER_BENCH],
  },

  'pk-legacy-postgres': {
    version: 'v4',
    why: [
      "PostgreSQL n'a pas d'équivalent direct de NEWSEQUENTIALID(), mais gen_random_uuid() (natif depuis PG13+) génère des UUID v4 standards directement en SQL.",
      "La fragmentation d'index B-tree existe aussi sur PostgreSQL avec des UUID aléatoires comme clé primaire, mais l'impact est généralement moins sévère qu'avec un index CLUSTERED SQL Server : PostgreSQL n'impose pas de clustering physique par défaut.",
      "Pour un vrai besoin de tri temporel, la solution la plus propre reste de migrer vers .NET 9 et Guid.CreateVersion7(), ou d'utiliser une colonne created_at séparée et indexée.",
    ],
    attention: [
      "N'utilisez gen_random_uuid() que si vous acceptez que la génération se fasse côté base plutôt que côté application — ça complique l'écriture de tests unitaires qui vérifient l'ID avant insertion.",
    ],
    code: () => `-- PostgreSQL 13+ : gen_random_uuid() est disponible nativement
CREATE TABLE commandes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    nom_client TEXT NOT NULL
);

-- Côté C#, Guid.NewGuid() reste la génération standard si vous préférez générer en app
public class Commande
{
    public Guid Id { get; set; } = Guid.NewGuid();
}`,
    further: [FURTHER_GUIDE, FURTHER_BENCH],
  },

  'pk-legacy-mysql': {
    version: 'v4',
    why: [
      "MySQL/MariaDB n'a pas de type GUID natif efficace : stocker un GUID en CHAR(36) coûte cher en espace et en performance d'index.",
      "La technique standard consiste à stocker le GUID en BINARY(16) via UUID_TO_BIN(UUID(), 1) — le flag swap (1) réordonne les octets pour que les valeurs restent globalement croissantes dans l'index, réduisant la fragmentation InnoDB.",
      "Sans ce swap, un GUID v4 aléatoire stocké tel quel fragmente l'index InnoDB exactement comme sur SQL Server.",
    ],
    attention: [
      "N'oubliez pas BIN_TO_UUID(id, 1) (même flag) pour relire la valeur — un flag incohérent entre écriture et lecture corrompt silencieusement l'ordre, pas la valeur elle-même.",
    ],
    code: () => `-- MySQL 8+ : BINARY(16) + swap-flag pour limiter la fragmentation InnoDB
CREATE TABLE commandes (
    id BINARY(16) PRIMARY KEY DEFAULT (UUID_TO_BIN(UUID(), 1)),
    nom_client VARCHAR(255) NOT NULL
);

-- Relecture : même flag obligatoire
SELECT BIN_TO_UUID(id, 1) AS id, nom_client FROM commandes;`,
    further: [FURTHER_GUIDE, FURTHER_BENCH],
  },

  'pk-legacy-sqlite': {
    version: 'v4',
    why: [
      "SQLite n'impose pas de clustering physique par clé primaire de la même façon que SQL Server : une clé TEXT/BLOB comme un GUID n'entraîne pas la même pénalité de fragmentation B-tree qu'un index CLUSTERED.",
      "Pour la grande majorité des usages SQLite (applications desktop/mobile, bases locales), l'argument de fragmentation d'index qui pousse vers v7 ailleurs est beaucoup moins déterminant.",
      "Guid.NewGuid() (v4) reste donc un choix simple et suffisant ici.",
    ],
    attention: [
      "Si votre base SQLite grossit énormément (plusieurs millions de lignes) et que les perfs d'écriture deviennent un sujet, garder Guid.CreateVersion7() (.NET 9+) sous le coude reste une option.",
    ],
    code: () => `public class Commande
{
    public Guid Id { get; set; } = Guid.NewGuid();
}
// Stockage recommandé : colonne TEXT (36 car., format D) — SQLite n'a pas de type GUID natif`,
    further: [FURTHER_GUIDE],
  },

  'pk-legacy-other': {
    version: 'v4',
    why: [
      "Sans moteur de base de données précis identifié, le choix par défaut le plus sûr pour une clé primaire sans .NET 9 est un UUID v4 standard — aucune dépendance, portable partout.",
      "Si votre moteur impose un stockage ordonné (clustering physique par clé), recherchez son équivalent de « séquentialisation » d'UUID (NEWSEQUENTIALID pour SQL Server, UUID_TO_BIN swap pour MySQL, etc.).",
      "Sinon, Guid.NewGuid() seul suffit.",
    ],
    attention: [
      "Si vous migrez vers .NET 9, Guid.CreateVersion7() simplifie ce choix en le rendant indépendant du moteur de base de données.",
    ],
    code: () => `public class Commande
{
    public Guid Id { get; set; } = Guid.NewGuid();
}`,
    further: [FURTHER_GUIDE, FURTHER_BENCH],
  },

  'public': {
    version: 'v4',
    why: [
      "Un identifiant exposé publiquement (URL, réponse d'API publique) ne doit idéalement révéler aucune information sur votre système — ni le nombre d'enregistrements, ni l'ordre ou la date de création.",
      "v4 est purement aléatoire : 122 bits d'entropie, aucune structure exploitable.",
      "v7 encode un timestamp en clair dans les premiers caractères — un tiers peut en déduire approximativement quand la ressource a été créée, et parfois estimer un volume de création entre deux ID connus.",
    ],
    attention: [
      "Besoin d'un identifiant public plus court dans une URL ? Utilisez l'onglet « Court » de cet outil — ça reste un v4, juste encodé en 22 caractères au lieu de 36.",
    ],
    code: () => `public class Commande
{
    public Guid Id { get; set; } = Guid.NewGuid();
}

[HttpGet("{id:guid}")]
public async Task<IActionResult> GetById(Guid id) =>
    await _repo.FindByIdAsync(id) is { } c ? Ok(c) : NotFound();`,
    further: [FURTHER_GUIDE, FURTHER_SHORT],
  },

  'token': {
    version: 'v4',
    why: [
      "Un jeton de session ou de sécurité doit être imprévisible pour un attaquant — c'est la propriété la plus importante ici.",
      "v4 utilise un générateur aléatoire cryptographique (122 bits d'entropie effective) : impossible à deviner, même en connaissant d'autres jetons déjà émis.",
      "v7 encode volontairement un timestamp en clair : un attaquant qui connaît approximativement l'heure d'émission réduit drastiquement l'espace de recherche pour deviner ou forger un jeton valide.",
    ],
    attention: [
      "⚠️ N'utilisez JAMAIS v7 (ni aucun identifiant partiellement séquentiel) pour un jeton de session, un token de réinitialisation de mot de passe ou toute valeur de sécurité. La prévisibilité temporelle est exactement ce qu'un attaquant exploite pour deviner l'ordre — et donc la plage — de jetons valides.",
    ],
    code: () => `// Jeton opaque, imprévisible — jamais v7 ici
string token = Guid.NewGuid().ToString("N"); // 32 car., sans tirets

// Stockage : hashé côté serveur si c'est un token longue durée (ex. reset password)
string tokenHash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(token)));`,
    further: [FURTHER_GUIDE],
  },

  'shard': {
    version: 'v7',
    why: [
      "Une clé de partitionnement bénéficie d'un ordre temporel croissant pour répartir les écritures de façon prévisible entre partitions (notamment par plage de temps), et pour faciliter les requêtes du type « dernières données ».",
      "v7 donne cet ordre nativement, sans colonne de date séparée à synchroniser.",
      "C'est aussi le principe que suivent la plupart des identifiants distribués modernes (Snowflake ID, ULID) : combiner timestamp + aléatoire.",
    ],
    attention: [
      "Si une partie de votre stack tourne encore sur une version de .NET antérieure à 9, vous n'avez pas Guid.CreateVersion7() nativement — générez le v7 manuellement ou envisagez un format dédié comme ULID en attendant la migration.",
    ],
    code: (dotnet) => `public Guid NouvelleClePartition() => Guid.CreateVersion7();${dotnetNote(dotnet)}`,
    further: [FURTHER_GUIDE, FURTHER_BENCH],
  },

  'default': {
    version: 'v7',
    why: [
      "Sans cas d'usage précis, UUID v7 est le choix par défaut le plus raisonnable aujourd'hui pour un nouvel identifiant : il garde l'essentiel d'un v4 (quasi-unicité garantie) tout en ajoutant un ordre temporel utile pour le debug, le tri et les performances d'index.",
      "La seule exception ferme est un jeton de sécurité (voir le cas « Jeton de session / jeton de sécurité » dans ce questionnaire) — si c'est votre cas, relancez le questionnaire avec cette réponse à la première question.",
    ],
    attention: [
      "Si ces GUID finissent exposés publiquement ou utilisés comme secret, relancez le questionnaire avec la bonne réponse à la première question : la recommandation change.",
    ],
    code: (dotnet) => `public Guid Id { get; set; } = Guid.CreateVersion7();${dotnetNote(dotnet)}`,
    further: [FURTHER_GUIDE, FURTHER_BENCH],
  },
};

/* ── État du décideur ── */
let dqStep = 0;
let dqAnswers = { usage: null, dotnet: null, db: null };

function dqProgressUpdate() {
  const shown = Math.min(dqStep + 1, 3);
  document.getElementById('dqProgressLabel').textContent = T.decideur.progress(shown, 3);
  document.getElementById('dqProgressFill').style.width = `${(shown / 3) * 100}%`;
}

function dqRenderQuestion() {
  document.getElementById('dqResult').style.display = 'none';
  document.getElementById('dqWizard').style.display = '';
  dqProgressUpdate();

  const q = DQ_QUESTIONS[dqStep];
  const current = dqAnswers[q.id];
  const container = document.getElementById('dqQuestion');
  container.innerHTML = `<div class="dq-question-title" id="dqQuestionTitle">${q.title}</div>
    <div class="dq-options">
      ${q.options.map(o => `
        <label class="dq-option${current === o.value ? ' checked' : ''}">
          <input type="radio" name="dq-${q.id}" value="${o.value}" ${current === o.value ? 'checked' : ''}>
          <span>${o.label}</span>
        </label>`).join('')}
    </div>`;

  const nextBtn = document.getElementById('dqNextBtn');
  nextBtn.textContent = T.decideur.next;
  nextBtn.disabled = !current;

  container.querySelectorAll(`input[name="dq-${q.id}"]`).forEach(input => {
    input.addEventListener('change', () => {
      dqAnswers[q.id] = input.value;
      container.querySelectorAll('.dq-option').forEach(opt => {
        opt.classList.toggle('checked', opt.querySelector('input').checked);
      });
      nextBtn.disabled = false;
    });
  });
}

function dqRenderResult() {
  document.getElementById('dqWizard').style.display = 'none';
  const resultEl = document.getElementById('dqResult');
  resultEl.style.display = '';

  const key = decide(dqAnswers);
  const v = VERDICTS[key];
  const badgeClass = v.version === 'v7' ? 'dq-badge-v7' : 'dq-badge-v4';
  const badgeLabel = v.version === 'v7' ? T.decideur.badgeV7 : T.decideur.badgeV4;
  const code = v.code(dqAnswers.dotnet);
  const escapedCode = code.replace(/</g, '&lt;').replace(/>/g, '&gt;');

  resultEl.innerHTML = `
    <span class="dq-result-badge ${badgeClass}">${badgeLabel}</span>
    <div class="dq-result-title">${T.decideur.recommendationTitle(v.version)}</div>

    <div class="dq-section-label">${T.decideur.whyTitle}</div>
    <div class="dq-why">${v.why.map(p => `<p>${p}</p>`).join('')}</div>

    ${v.attention.length ? `<div class="dq-section-label">${T.decideur.warningTitle}</div>
    <div class="callout callout-warn">${v.attention.join('<br><br>')}</div>` : ''}

    <div class="dq-section-label">${T.decideur.codeTitle}</div>
    <div class="snippet-code">
      <pre><code id="dqCodeOutput">${escapedCode}</code></pre>
      <button class="snippet-copy" id="dqCodeCopyBtn">Copier</button>
    </div>

    <div class="dq-section-label">${T.decideur.furtherTitle}</div>
    <div class="dq-further"><ul>
      ${v.further.map(f => f.action
        ? `<li><a href="#" data-dq-action="${f.action}">${f.label}</a></li>`
        : `<li><a href="${f.href}">${f.label}</a></li>`
      ).join('')}
    </ul></div>

    <div class="dq-result-actions">
      <button class="btn btn-sm" id="dqRestartBtn">${T.decideur.restart}</button>
      <button class="btn btn-sm btn-primary" id="dqShareBtn">${T.decideur.share}</button>
    </div>
  `;

  document.getElementById('dqCodeCopyBtn').addEventListener('click', () => {
    copyText(code, T.toast.codeCopied);
  });
  resultEl.querySelectorAll('[data-dq-action]').forEach(a => {
    a.addEventListener('click', (e) => {
      e.preventDefault();
      showSection(a.dataset.dqAction);
    });
  });
  document.getElementById('dqRestartBtn').addEventListener('click', dqRestart);
  document.getElementById('dqShareBtn').addEventListener('click', () => {
    copyText(L.buildDecideurShareLink(dqAnswers), T.toast.linkCopied);
  });
}

function dqRestart() {
  dqStep = 0;
  dqAnswers = { usage: null, dotnet: null, db: null };
  dqRenderQuestion();
}

document.getElementById('dqNextBtn').addEventListener('click', () => {
  const q = DQ_QUESTIONS[dqStep];
  if (!dqAnswers[q.id]) return; // garde-fou — le bouton est normalement désactivé
  if (dqStep < DQ_QUESTIONS.length - 1) {
    dqStep++;
    dqRenderQuestion();
  } else {
    dqRenderResult();
  }
});

// Premier rendu (sera éventuellement écrasé par la restauration de hash, voir INIT)
dqRenderQuestion();

/* ── PARTAGE (restauration au chargement — générateur simple ET décideur) ── */
function applyGeneratorState(state) {
  if (state.format) {
    currentFormat = state.format;
    document.querySelectorAll('.fmt-btn').forEach(b => b.classList.toggle('active', b.dataset.format === state.format));
  }
  if (state.uuid) currentUUID = state.uuid;
  if (state.uppercase !== undefined) {
    currentUppercase = state.uppercase;
    document.getElementById('uppercaseCheck').checked = state.uppercase;
  }
  updateGuidDisplay();
}

function applyDecideurAnswers(answers) {
  dqAnswers = { usage: answers.usage || null, dotnet: answers.dotnet || null, db: answers.db || null };
  dqStep = DQ_QUESTIONS.length - 1;
  showSection('decideur');
  dqRenderResult();
}

function applyComparePair(a, b) {
  document.getElementById('cmpGuidA').value = a;
  document.getElementById('cmpGuidB').value = b;
  showSection('compare');
  runCompare();
}

function applyBatchSeedState(seedState) {
  batchVersion = seedState.version;
  document.querySelectorAll('[data-bversion]').forEach(b => b.classList.toggle('active', b.dataset.bversion === seedState.version));
  const countSel = document.getElementById('batchCount');
  if ([...countSel.options].some(o => o.value === String(seedState.count))) countSel.value = String(seedState.count);
  generateBatch(seedState.count, seedState.version, seedState.seed, seedState.ts);
  batchGuids.forEach(g => addToHistory(g));
  renderBatch();
  document.getElementById('copyAllBtn').style.display = '';
  document.getElementById('batchExportRow').style.display = '';
  document.getElementById('shareBatchBtn').style.display = '';
  refreshExportPreview();
  showSection('batch');
}

function loadFromHash() {
  const parsed = L.parseHash(window.location.hash);
  if (!parsed) return;
  if (parsed.type === 'section') showSection(parsed.section);
  else if (parsed.type === 'decideur') applyDecideurAnswers(parsed.answers);
  else if (parsed.type === 'analyze') applyAnalyzeCode(parsed.code);
  else if (parsed.type === 'compare') applyComparePair(parsed.a, parsed.b);
  else if (parsed.type === 'batch') applyBatchSeedState(parsed.seedState);
  else if (parsed.type === 'generator') applyGeneratorState(parsed.state);
}

/* ── INIT ── */
generate();
restoreAnalyzerFromStorage();
loadFromHash(); // a priorité sur localStorage si un lien de partage explicite est présent

})();