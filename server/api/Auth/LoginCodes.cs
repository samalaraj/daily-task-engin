using System.Text.RegularExpressions;
using Dapper;
using Microsoft.Extensions.Options;

namespace PlanAhead.Api.Auth;

public record CodeStart(bool Ok, string? Error, string? Code, string? SentTo);

/// <summary>
/// One-time 6-digit codes that prove someone has a mobile number (and later, an email address).
/// Only a hash of each code is stored. There is no SMS yet, so while App:ShowCodes is on the code is
/// returned to the app and shown on screen. When SMS (or email) is connected, send the code from
/// <see cref="StartAsync"/> and turn ShowCodes off.
/// </summary>
public class LoginCodes(Db db, IOptions<AppOptions> opt)
{
    public const int CodeMinutes = 10;
    public const int MaxPerHour = 6;
    public const int MaxAttempts = 5;

    /// <summary>"98765 43210", "+91 98765-43210", "0919876543210" all become "+919876543210". India by default.</summary>
    public static string? NormaliseMobile(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        var digits = Regex.Replace(raw, "[^0-9+]", "");
        if (digits.StartsWith("00")) digits = "+" + digits[2..];
        if (!digits.StartsWith('+'))
        {
            digits = digits.TrimStart('0');
            if (digits.Length == 10) digits = "+91" + digits;
            else if (digits.Length == 12 && digits.StartsWith("91")) digits = "+" + digits;
            else digits = "+" + digits;
        }
        return Regex.IsMatch(digits, @"^\+[1-9][0-9]{7,14}$") ? digits : null;
    }

    public static string? NormaliseEmail(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        var e = raw.Trim().ToLowerInvariant();
        return Regex.IsMatch(e, @"^[^@\s]+@[^@\s]+\.[^@\s]+$") ? e : null;
    }

    /// <summary>+919876543210 → +9198•••••210; name@example.com → n•••e@example.com</summary>
    public static string Mask(string kind, string value)
    {
        if (kind == "mobile") return value.Length > 7 ? value[..5] + "•••••" + value[^3..] : value;
        var at = value.IndexOf('@');
        return at > 1 ? value[0] + "•••" + value[(at - 1)..] : value;
    }

    public async Task<CodeStart> StartAsync(string kind, string value)
    {
        await using var c = await db.OpenAsync();
        var recent = await c.ExecuteScalarAsync<int>(
            "SELECT count(*) FROM login_code WHERE kind=@kind AND value=@value AND created_at > now() - interval '1 hour'", new { kind, value });
        if (recent >= MaxPerHour) return new CodeStart(false, "Too many codes for this number. Please wait an hour and try again.", null, null);

        var code = Ids.Digits(6);
        await c.ExecuteAsync(
            "INSERT INTO login_code(id, kind, value, code_hash, expires_at) VALUES (@id, @kind, @value, @hash, now() + make_interval(mins => @mins))",
            new { id = Ids.New(), kind, value, hash = Ids.Hash($"{kind}:{value}:{code}"), mins = CodeMinutes });

        // SMS / email goes here once connected.
        if (!opt.Value.ShowCodes)
            return new CodeStart(false, "Sign-in codes can't be sent yet. Please ask the PlanAhead admin.", null, null);
        return new CodeStart(true, null, code, Mask(kind, value));
    }

    /// <summary>True once for the newest unused code; then it is used up. Five wrong tries and it stops working.</summary>
    public async Task<bool> VerifyAsync(string kind, string value, string? code)
    {
        await using var c = await db.OpenAsync();
        var row = await c.QueryFirstOrDefaultAsync<(string Id, string CodeHash, int Attempts)>(
            "SELECT id, code_hash, attempts FROM login_code WHERE kind=@kind AND value=@value AND used_at IS NULL AND expires_at > now() ORDER BY created_at DESC LIMIT 1",
            new { kind, value });
        if (row.Id is null || row.Attempts >= MaxAttempts) return false;
        var ok = row.CodeHash == Ids.Hash($"{kind}:{value}:{(code ?? "").Trim()}");
        // Mark it used in the same statement that checks it is still unused, so a code can't be used twice.
        var affected = await c.ExecuteAsync(ok
            ? "UPDATE login_code SET used_at = now() WHERE id=@Id AND used_at IS NULL"
            : "UPDATE login_code SET attempts = attempts + 1 WHERE id=@Id", new { row.Id });
        return ok && affected == 1;
    }
}
