/**
 * Module : exporters.js
 * API exposée : window.UuidExporters
 *   toLineByLine(guids), toCsvList(guids, column), toJsonArray(guids),
 *   toCSharpList(guids), toCSharpArrayLiteral(guids),
 *   toSqlInsertSqlServer(guids, table, column), toSqlInsertPostgres(guids, table, column),
 *   toPowerShell(guids),
 *   buildExport(format, guids, table, column),
 *   downloadTextFile(filename, text, mime)
 *
 * Dépendances : aucune (pur, hormis downloadTextFile qui utilise les
 * API navigateur Blob/URL — pas de dépendance aux autres modules).
 *
 * NB : le format "csharp" d'origine (Guid[] + Guid.Parse) est devenu
 * toCSharpList (vrai List<Guid>, pour que la sortie corresponde à son
 * libellé "C# List (Guid.Parse)") ; toCSharpArrayLiteral est le nouveau
 * format demandé séparément (Guid[] avec `new(...)` à typage ciblé, C# 9+).
 */
(function (global) {
  'use strict';

  function toLineByLine(guids) {
    return guids.join('\n');
  }

  function toCsvList(guids, column) {
    const c = column || 'Id';
    return `${c}\r\n` + guids.join('\r\n') + '\r\n';
  }

  function toJsonArray(guids) {
    return JSON.stringify(guids, null, 2);
  }

  function toCSharpList(guids) {
    const items = guids.map(g => `    Guid.Parse("${g}"),`).join('\n');
    return `using System;\nusing System.Collections.Generic;\n\nList<Guid> ids = new()\n{\n${items}\n};`;
  }

  function toCSharpArrayLiteral(guids) {
    // `new(...)` à typage ciblé (C# 9+) résout vers Guid(string) — plus concis
    // que Guid.Parse("...") répété, pour qui est déjà sur une base de code récente.
    const items = guids.map(g => `    new("${g}"),`).join('\n');
    return `using System;\n\nGuid[] ids = new Guid[]\n{\n${items}\n};`;
  }

  function toSqlInsertSqlServer(guids, table, column) {
    const t = table || 'MaTable', c = column || 'Id';
    // N'...' : convention SQL Server pour un littéral de chaîne explicitement
    // Unicode — usuel pour une colonne uniqueidentifier/nvarchar.
    const values = guids.map((g, i) => `    (N'${g}')${i < guids.length - 1 ? ',' : ';'}`).join('\n');
    return `INSERT INTO ${t} (${c}) VALUES\n${values}`;
  }

  function toSqlInsertPostgres(guids, table, column) {
    const t = table || 'ma_table', c = column || 'id';
    // PostgreSQL : guillemets simples standards, pas de préfixe N'...'.
    const values = guids.map((g, i) => `    ('${g}')${i < guids.length - 1 ? ',' : ';'}`).join('\n');
    return `INSERT INTO ${t} (${c}) VALUES\n${values}`;
  }

  function toPowerShell(guids) {
    const items = guids.map(g => `[Guid]'${g}'`).join(', ');
    return `$ids = @(${items})`;
  }

  function buildExport(format, guids, table, column) {
    switch (format) {
      case 'line': return { text: toLineByLine(guids), ext: 'txt', mime: 'text/plain' };
      case 'csv': return { text: toCsvList(guids, column), ext: 'csv', mime: 'text/csv' };
      case 'json': return { text: toJsonArray(guids), ext: 'json', mime: 'application/json' };
      case 'csharp-list': return { text: toCSharpList(guids), ext: 'cs', mime: 'text/plain' };
      case 'csharp-array': return { text: toCSharpArrayLiteral(guids), ext: 'cs', mime: 'text/plain' };
      case 'sql-server': return { text: toSqlInsertSqlServer(guids, table, column), ext: 'sql', mime: 'text/plain' };
      case 'sql-postgres': return { text: toSqlInsertPostgres(guids, table, column), ext: 'sql', mime: 'text/plain' };
      case 'powershell': return { text: toPowerShell(guids), ext: 'ps1', mime: 'text/plain' };
      default: throw new Error("Format d'export inconnu.");
    }
  }

  function downloadTextFile(filename, text, mime) {
    const blob = new Blob([text], { type: mime + ';charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  global.UuidExporters = {
    toLineByLine, toCsvList, toJsonArray,
    toCSharpList, toCSharpArrayLiteral,
    toSqlInsertSqlServer, toSqlInsertPostgres, toPowerShell,
    buildExport, downloadTextFile,
  };
})(window);