using Dapper;
using Npgsql;

namespace PlanAhead.Api;

public class Db
{
    private readonly NpgsqlDataSource _ds;

    public Db(IConfiguration config)
    {
        var cs = config.GetConnectionString("Main")
                 ?? throw new InvalidOperationException("ConnectionStrings__Main is not set");
        _ds = NpgsqlDataSource.Create(cs);
        DefaultTypeMap.MatchNamesWithUnderscores = true;
    }

    public async Task<NpgsqlConnection> OpenAsync() => await _ds.OpenConnectionAsync();

    /// <summary>Runs every server/db/*.sql file that has not run yet, in name order.</summary>
    public async Task MigrateAsync(ILogger log)
    {
        // The database may still be starting when the API starts.
        for (var attempt = 1; ; attempt++)
        {
            try { await using var probe = await OpenAsync(); break; }
            catch (Exception e) when (attempt < 30)
            {
                log.LogWarning("Waiting for database ({Attempt}): {Message}", attempt, e.Message);
                await Task.Delay(2000);
            }
        }

        await using var c = await OpenAsync();
        await c.ExecuteAsync("CREATE TABLE IF NOT EXISTS schema_migration (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
        var done = (await c.QueryAsync<string>("SELECT name FROM schema_migration")).ToHashSet();
        var dir = Path.Combine(AppContext.BaseDirectory, "db");
        foreach (var file in Directory.GetFiles(dir, "*.sql").OrderBy(f => f))
        {
            var name = Path.GetFileName(file);
            if (done.Contains(name)) continue;
            log.LogInformation("Applying database migration {Name}", name);
            await using var tx = await c.BeginTransactionAsync();
            await c.ExecuteAsync(await File.ReadAllTextAsync(file), transaction: tx);
            await c.ExecuteAsync("INSERT INTO schema_migration(name) VALUES (@name)", new { name }, tx);
            await tx.CommitAsync();
        }
    }
}

public static class Ids
{
    public static string New() => Guid.NewGuid().ToString();

    public static string Hash(string value)
    {
        var bytes = System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(value));
        return Convert.ToHexString(bytes);
    }

    /// <summary>A random string of digits, like a 6-digit sign-in code.</summary>
    public static string Digits(int n) =>
        string.Concat(Enumerable.Range(0, n).Select(_ => System.Security.Cryptography.RandomNumberGenerator.GetInt32(10)));

    public static string Token() =>
        Microsoft.AspNetCore.WebUtilities.WebEncoders.Base64UrlEncode(System.Security.Cryptography.RandomNumberGenerator.GetBytes(32));
}
