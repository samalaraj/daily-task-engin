using System.Security.Cryptography;
using Dapper;

namespace PlanAhead.Api.Auth;

/// <summary>Everyday log-in PIN (4 to 6 digits). Hashed with PBKDF2; five wrong tries lock it for 15 minutes.</summary>
public class Pins(Db db)
{
    public const int MaxTries = 5;
    private const int Iterations = 150_000;
    public const string Locked = "Too many wrong tries. Tap \"Forgot your PIN?\" to get a code, or try again in 15 minutes.";

    public static bool Valid(string? pin) => pin is { Length: >= 4 and <= 6 } && pin.All(char.IsAsciiDigit);

    private static string Hash(string pin)
    {
        var salt = RandomNumberGenerator.GetBytes(16);
        var key = Rfc2898DeriveBytes.Pbkdf2(pin, salt, Iterations, HashAlgorithmName.SHA256, 32);
        return $"{Convert.ToBase64String(salt)}.{Convert.ToBase64String(key)}";
    }

    private static bool Matches(string pin, string stored)
    {
        var parts = stored.Split('.');
        if (parts.Length != 2) return false;
        var expected = Convert.FromBase64String(parts[1]);
        var key = Rfc2898DeriveBytes.Pbkdf2(pin, Convert.FromBase64String(parts[0]), Iterations, HashAlgorithmName.SHA256, 32);
        return CryptographicOperations.FixedTimeEquals(key, expected);
    }

    public async Task SetAsync(string userId, string pin)
    {
        await using var c = await db.OpenAsync();
        await c.ExecuteAsync(
            """
            INSERT INTO user_pin(user_id, pin_hash) VALUES (@userId, @hash)
            ON CONFLICT (user_id) DO UPDATE SET pin_hash=EXCLUDED.pin_hash, failed=0, locked_until=NULL, updated_at=now()
            """, new { userId, hash = Hash(pin) });
    }

    public async Task<bool> HasPinAsync(string userId)
    {
        await using var c = await db.OpenAsync();
        return await c.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM user_pin WHERE user_id=@userId)", new { userId });
    }

    /// <summary>Checks the PIN. Returns null when it matches, otherwise a message for the person.</summary>
    public async Task<string?> CheckAsync(string userId, string pin)
    {
        await using var c = await db.OpenAsync();
        var row = await c.QueryFirstOrDefaultAsync<(string PinHash, int Failed, DateTimeOffset? LockedUntil)>(
            "SELECT pin_hash, failed, locked_until FROM user_pin WHERE user_id=@userId", new { userId });
        if (row.PinHash is null) return "No PIN is set for this account yet. Tap \"Forgot your PIN?\" to get a code.";
        if (row.LockedUntil is { } until && until > DateTimeOffset.UtcNow) return Locked;
        if (Valid(pin) && Matches(pin, row.PinHash))
        {
            await c.ExecuteAsync("UPDATE user_pin SET failed=0, locked_until=NULL WHERE user_id=@userId", new { userId });
            return null;
        }
        // Count the wrong try in the database, so two tries at the same moment both count.
        var failed = await c.ExecuteScalarAsync<int>(
            "UPDATE user_pin SET failed = failed + 1 WHERE user_id=@userId RETURNING failed", new { userId });
        if (failed >= MaxTries)
        {
            await c.ExecuteAsync("UPDATE user_pin SET failed=0, locked_until=now() + interval '15 minutes' WHERE user_id=@userId", new { userId });
            return Locked;
        }
        var left = MaxTries - failed;
        return $"That PIN didn't match. {left} {(left == 1 ? "try" : "tries")} left before it locks for 15 minutes.";
    }
}
