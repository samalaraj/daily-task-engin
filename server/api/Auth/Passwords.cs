using System.Buffers.Binary;
using System.Numerics;
using System.Security.Cryptography;
using System.Text;

namespace PlanAhead.Api.Auth;

/// <summary>
/// PBKDF2-SHA256 password hashes, stored as "pbkdf2$iterations$salt$hash".
/// Also reads the old Node server's scrypt hashes (moved over from Render by deploy/migrate), stored as
/// "scrypt$N$r$p$salt$hash"; <see cref="NeedsRehash"/> tells the login to swap those for PBKDF2.
/// </summary>
public static class Passwords
{
    private const int Iterations = 210_000;

    public static string Hash(string password)
    {
        var salt = RandomNumberGenerator.GetBytes(16);
        var hash = Rfc2898DeriveBytes.Pbkdf2(password, salt, Iterations, HashAlgorithmName.SHA256, 32);
        return $"pbkdf2${Iterations}${Convert.ToBase64String(salt)}${Convert.ToBase64String(hash)}";
    }

    public static bool Verify(string password, string? stored)
    {
        if (stored is null) return false;
        var p = stored.Split('$');
        if (p.Length == 6 && p[0] == "scrypt") return VerifyLegacyScrypt(password, p);
        if (p.Length != 4 || p[0] != "pbkdf2" || !int.TryParse(p[1], out var iterations)) return false;
        var expected = Convert.FromBase64String(p[3]);
        var actual = Rfc2898DeriveBytes.Pbkdf2(password, Convert.FromBase64String(p[2]), iterations, HashAlgorithmName.SHA256, expected.Length);
        return CryptographicOperations.FixedTimeEquals(expected, actual);
    }

    /// <summary>True for a hash in an older format that should be replaced after a successful login.</summary>
    public static bool NeedsRehash(string? stored) => stored is not null && !stored.StartsWith("pbkdf2$");

    // Old Node server: crypto.scryptSync(password, saltHexText, 64). The salt was used as text, not decoded.
    private static bool VerifyLegacyScrypt(string password, string[] p)
    {
        if (!int.TryParse(p[1], out var n) || !int.TryParse(p[2], out var r) || !int.TryParse(p[3], out var par)) return false;
        if (n < 2 || n > 1 << 20 || (n & (n - 1)) != 0 || r < 1 || r > 32 || par < 1 || par > 16) return false;
        byte[] expected;
        try { expected = Convert.FromHexString(p[5]); } catch (FormatException) { return false; }
        if (expected.Length is 0 or > 128) return false;
        var actual = Scrypt(Encoding.UTF8.GetBytes(password), Encoding.UTF8.GetBytes(p[4]), n, r, par, expected.Length);
        return CryptographicOperations.FixedTimeEquals(expected, actual);
    }

    /// <summary>scrypt (RFC 7914), used only to check old passwords.</summary>
    internal static byte[] Scrypt(byte[] password, byte[] salt, int n, int r, int p, int dkLen)
    {
        var blockLen = 128 * r;
        var b = Rfc2898DeriveBytes.Pbkdf2(password, salt, 1, HashAlgorithmName.SHA256, p * blockLen);
        var x = new uint[32 * r];
        var v = new uint[32 * r * n];
        var t = new uint[32 * r];
        for (var i = 0; i < p; i++)
        {
            var off = i * blockLen;
            for (var k = 0; k < x.Length; k++) x[k] = BinaryPrimitives.ReadUInt32LittleEndian(b.AsSpan(off + k * 4));
            for (var j = 0; j < n; j++)
            {
                Array.Copy(x, 0, v, j * x.Length, x.Length);
                BlockMix(x, t, r);
            }
            for (var j = 0; j < n; j++)
            {
                var idx = (int)(x[(2 * r - 1) * 16] & (uint)(n - 1));
                for (var k = 0; k < x.Length; k++) x[k] ^= v[idx * x.Length + k];
                BlockMix(x, t, r);
            }
            for (var k = 0; k < x.Length; k++) BinaryPrimitives.WriteUInt32LittleEndian(b.AsSpan(off + k * 4), x[k]);
        }
        return Rfc2898DeriveBytes.Pbkdf2(password, b, 1, HashAlgorithmName.SHA256, dkLen);
    }

    private static void BlockMix(uint[] b, uint[] y, int r)
    {
        Span<uint> x = stackalloc uint[16];
        b.AsSpan((2 * r - 1) * 16, 16).CopyTo(x);
        for (var i = 0; i < 2 * r; i++)
        {
            for (var k = 0; k < 16; k++) x[k] ^= b[i * 16 + k];
            Salsa208(x);
            // Even blocks go to the first half, odd blocks to the second.
            x.CopyTo(y.AsSpan(((i & 1) * r + (i >> 1)) * 16, 16));
        }
        Array.Copy(y, b, y.Length);
    }

    private static void Salsa208(Span<uint> b)
    {
        Span<uint> x = stackalloc uint[16];
        b.CopyTo(x);
        for (var i = 0; i < 8; i += 2)
        {
            x[4] ^= BitOperations.RotateLeft(x[0] + x[12], 7); x[8] ^= BitOperations.RotateLeft(x[4] + x[0], 9);
            x[12] ^= BitOperations.RotateLeft(x[8] + x[4], 13); x[0] ^= BitOperations.RotateLeft(x[12] + x[8], 18);
            x[9] ^= BitOperations.RotateLeft(x[5] + x[1], 7); x[13] ^= BitOperations.RotateLeft(x[9] + x[5], 9);
            x[1] ^= BitOperations.RotateLeft(x[13] + x[9], 13); x[5] ^= BitOperations.RotateLeft(x[1] + x[13], 18);
            x[14] ^= BitOperations.RotateLeft(x[10] + x[6], 7); x[2] ^= BitOperations.RotateLeft(x[14] + x[10], 9);
            x[6] ^= BitOperations.RotateLeft(x[2] + x[14], 13); x[10] ^= BitOperations.RotateLeft(x[6] + x[2], 18);
            x[3] ^= BitOperations.RotateLeft(x[15] + x[11], 7); x[7] ^= BitOperations.RotateLeft(x[3] + x[15], 9);
            x[11] ^= BitOperations.RotateLeft(x[7] + x[3], 13); x[15] ^= BitOperations.RotateLeft(x[11] + x[7], 18);
            x[1] ^= BitOperations.RotateLeft(x[0] + x[3], 7); x[2] ^= BitOperations.RotateLeft(x[1] + x[0], 9);
            x[3] ^= BitOperations.RotateLeft(x[2] + x[1], 13); x[0] ^= BitOperations.RotateLeft(x[3] + x[2], 18);
            x[6] ^= BitOperations.RotateLeft(x[5] + x[4], 7); x[7] ^= BitOperations.RotateLeft(x[6] + x[5], 9);
            x[4] ^= BitOperations.RotateLeft(x[7] + x[6], 13); x[5] ^= BitOperations.RotateLeft(x[4] + x[7], 18);
            x[11] ^= BitOperations.RotateLeft(x[10] + x[9], 7); x[8] ^= BitOperations.RotateLeft(x[11] + x[10], 9);
            x[9] ^= BitOperations.RotateLeft(x[8] + x[11], 13); x[10] ^= BitOperations.RotateLeft(x[9] + x[8], 18);
            x[12] ^= BitOperations.RotateLeft(x[15] + x[14], 7); x[13] ^= BitOperations.RotateLeft(x[12] + x[15], 9);
            x[14] ^= BitOperations.RotateLeft(x[13] + x[12], 13); x[15] ^= BitOperations.RotateLeft(x[14] + x[13], 18);
        }
        for (var i = 0; i < 16; i++) b[i] += x[i];
    }
}
