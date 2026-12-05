/**
 * Module : snippets.js
 * API exposée : window.UuidSnippets
 *   SNIPPETS  — objet { nom: (uuid) => code }
 *   render(name, uuid) — écrit le code dans #snippetContent
 *
 * Dépendances : window.UuidUtils.formatUUID (appelé à l'usage, pas au
 * chargement — uuid-utils.js doit être chargé avant ce module, ce qui
 * est garanti par l'ordre des <script> dans index.html).
 * Chaque entrée de SNIPPETS prend le GUID courant en paramètre plutôt
 * que de fermer sur une variable globale : l'état (quel GUID, quel
 * onglet actif) reste la responsabilité de script.js.
 */
(function (global) {
  'use strict';

  function fmt(uuid, format, uppercase) {
    return global.UuidUtils.formatUUID(uuid, format, uppercase);
  }

  const SNIPPETS = {
    basic: (uuid) => `using System;

// Générer un nouveau GUID
Guid id = Guid.NewGuid();
Console.WriteLine(id.ToString("D")); // → ${fmt(uuid, 'D', false)}
Console.WriteLine(id.ToString("N")); // → ${fmt(uuid, 'N', false)}
Console.WriteLine(id.ToString("B")); // → ${fmt(uuid, 'B', false)}

// Analyser depuis une chaîne
Guid parsed = Guid.Parse("${fmt(uuid, 'D', false)}");

// Analyse sécurisée (ne lève jamais d'exception)
if (Guid.TryParse(input, out Guid result))
{
    Console.WriteLine(result);
}

// Clause de garde — détecter les GUID non initialisés
if (id == Guid.Empty)
    throw new ArgumentException("L'ID doit être renseigné.");`,

    efcore: () => `// Entity Framework Core — clé primaire GUID
using Microsoft.EntityFrameworkCore;

public class Commande
{
    // EF Core génère automatiquement un nouveau GUID à l'insertion
    public Guid Id { get; set; }
    public string NomClient { get; set; } = string.Empty;
    public decimal Total { get; set; }
}

// Configuration explicite (optionnelle — EF Core détecte Guid Id par convention)
modelBuilder.Entity<Commande>()
    .Property(c => c.Id)
    .ValueGeneratedOnAdd();

// SQL Server : GUID séquentiels pour éviter la fragmentation d'index
modelBuilder.Entity<Commande>()
    .Property(c => c.Id)
    .HasDefaultValueSql("NEWSEQUENTIALID()");

// .NET 9+ — UUID v7 (trié dans le temps, élimine la fragmentation sans NEWSEQUENTIALID)
public Commande() { Id = Guid.CreateVersion7(); }`,

    aspnet: () => `// ASP.NET Core — GUID dans les routes et la liaison de modèle
using Microsoft.AspNetCore.Mvc;

[ApiController]
[Route("api/commandes")]
public class CommandesController : ControllerBase
{
    // La contrainte de route :guid valide automatiquement — les GUID invalides renvoient 400
    [HttpGet("{id:guid}")]
    public async Task<IActionResult> GetById(Guid id)
    {
        if (id == Guid.Empty)
            return BadRequest("L'ID de commande ne peut pas être vide.");

        var commande = await _repo.FindByIdAsync(id);
        return commande is null ? NotFound() : Ok(commande);
    }

    [HttpPost]
    public async Task<IActionResult> Create([FromBody] CreateCommandeDto dto)
    {
        var commande = new Commande { Id = Guid.NewGuid(), NomClient = dto.NomClient };
        await _repo.AddAsync(commande);
        // Renvoie 201 Created avec l'en-tête Location
        return CreatedAtAction(nameof(GetById), new { id = commande.Id }, commande);
    }
}

// Équivalent en API minimale
app.MapGet("/commandes/{id:guid}", async (Guid id, ICommandeRepo repo) =>
    await repo.FindByIdAsync(id) is Commande c ? Results.Ok(c) : Results.NotFound());`,

    dapper: () => `// Dapper — GUID comme clé primaire
using Dapper;
using System.Data;

// Insérer et renvoyer le nouvel ID
public async Task<Guid> CreerCommandeAsync(string nomClient, decimal total)
{
    var id = Guid.NewGuid();
    const string sql = @"
        INSERT INTO Commandes (Id, NomClient, Total, CreeLe)
        VALUES (@Id, @NomClient, @Total, GETUTCDATE())";

    await _connection.ExecuteAsync(sql, new { Id = id, NomClient = nomClient, Total = total });
    return id;
}

// Interroger par GUID — Dapper mappe Guid nativement sur SQL Server et PostgreSQL
public async Task<Commande?> GetCommandeAsync(Guid id)
{
    const string sql = "SELECT * FROM Commandes WHERE Id = @Id";
    return await _connection.QuerySingleOrDefaultAsync<Commande>(sql, new { Id = id });
}

// Insertion en lot avec des GUID générés
public async Task InsertionLotAsync(IEnumerable<string> noms)
{
    var commandes = noms.Select(n => new { Id = Guid.NewGuid(), NomClient = n });
    await _connection.ExecuteAsync("INSERT INTO Commandes (Id, NomClient) VALUES (@Id, @NomClient)", commandes);
}`,

    guard: (uuid) => `// Clauses de garde et modèles d'analyse sécurisée
using System;

// Clause de garde — valider à la frontière
public void TraiterCommande(Guid commandeId, Guid clientId)
{
    if (commandeId == Guid.Empty)
        throw new ArgumentException("L'ID de commande doit être renseigné.", nameof(commandeId));
    if (clientId == Guid.Empty)
        throw new ArgumentException("L'ID client doit être renseigné.", nameof(clientId));

    // ...
}

// Analyse sécurisée depuis une chaîne de requête HTTP ou une entrée de formulaire
public IActionResult Rechercher(string? idParam)
{
    if (!Guid.TryParse(idParam, out var id))
        return BadRequest("Format d'ID invalide. Un GUID valide est attendu.");
    return Ok(_repo.FindById(id));
}

// ParseExact pour des formats spécifiques (strict — échoue rapidement avec une erreur claire)
Guid depuisSansTirets = Guid.ParseExact("${fmt(uuid, 'N', false)}", "N");
Guid depuisAccolades = Guid.ParseExact("${fmt(uuid, 'B', false)}", "B");

// Comparaison de chaînes — toujours comparer en tant que Guid, jamais en tant que chaîne
Guid a = Guid.Parse("${fmt(uuid, 'D', false)}");
Guid b = Guid.Parse("${fmt(uuid, 'D', true)}"); // majuscules
Console.WriteLine(a == b); // ✅ True — Guid == est insensible à la casse
// Console.WriteLine(a.ToString() == b.ToString("D")); // ❌ False — la comparaison de chaînes est sensible à la casse`,
  };

  function render(name, uuid) {
    const content = document.getElementById('snippetContent');
    const fn = SNIPPETS[name];
    if (fn && content) content.textContent = fn(uuid);
  }

  global.UuidSnippets = { SNIPPETS, render };
})(window);