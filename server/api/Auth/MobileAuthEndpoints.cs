using Dapper;
using Microsoft.Extensions.Options;

namespace PlanAhead.Api.Auth;

public record LookupRequest(string? Kind, string? Value);
public record CodeRequest(string? Kind, string? Value);
public record CodeVerifyRequest(string? Kind, string? Value, string? Code, string? Name, string? DeviceLabel);
public record PinLoginRequest(string? Kind, string? Value, string? Pin, string? DeviceLabel);
public record PinSetRequest(string? Pin);

/// <summary>
/// Log in with a mobile number, like SamalaCare.
/// First time (or forgot PIN): number → 6-digit code (shown on screen until SMS is connected) → make a PIN.
/// Every time after: number → PIN.
/// Every route takes a "kind" so email can be added later as another way in ("email"), with the same steps.
/// </summary>
public static class MobileAuthEndpoints
{
    /// <summary>Kinds that can be used to log in today. Add "email" here when email codes are ready.</summary>
    private static readonly string[] Enabled = ["mobile"];

    private static (string kind, string? value, IResult? problem) Parse(string? kind, string? value)
    {
        var k = string.IsNullOrWhiteSpace(kind) ? "mobile" : kind.Trim().ToLowerInvariant();
        if (!Enabled.Contains(k))
            return (k, null, Results.BadRequest(new { error = k == "email" ? "Logging in with email is coming soon. Please use your mobile number." : "Unknown way to log in." }));
        var v = k == "email" ? LoginCodes.NormaliseEmail(value) : LoginCodes.NormaliseMobile(value);
        if (v is null)
            return (k, null, Results.BadRequest(new { error = k == "email" ? "That email address doesn't look right." : "That mobile number doesn't look right. Type the 10-digit number." }));
        return (k, v, null);
    }

    private static Task<string?> UserFor(Npgsql.NpgsqlConnection c, string kind, string value, Npgsql.NpgsqlTransaction? tx = null) =>
        c.ExecuteScalarAsync<string?>("SELECT user_id FROM sign_in_method WHERE kind=@kind AND value=@value AND removed_at IS NULL", new { kind, value }, tx);

    public static void Map(WebApplication app)
    {
        // Is there an account for this number, and does it have a PIN? Decides the next screen.
        app.MapPost("/api/auth/lookup", async (LookupRequest req, Db db, Pins pins) =>
        {
            var (kind, value, problem) = Parse(req.Kind, req.Value);
            if (problem is not null) return problem;
            await using var c = await db.OpenAsync();
            var userId = await UserFor(c, kind, value!);
            return Results.Ok(new { exists = userId is not null, has_pin = userId is not null && await pins.HasPinAsync(userId) });
        });

        // Make a one-time code for this number. For now the code comes back in the answer and the app shows it.
        app.MapPost("/api/auth/code", async (CodeRequest req, LoginCodes codes) =>
        {
            var (kind, value, problem) = Parse(req.Kind, req.Value);
            if (problem is not null) return problem;
            var r = await codes.StartAsync(kind, value!);
            return r.Ok ? Results.Ok(new { sent_to = r.SentTo, code = r.Code, expires_in_minutes = LoginCodes.CodeMinutes }) : Results.BadRequest(new { error = r.Error });
        });

        // Check the code and sign in. Makes the account the first time this number is used.
        app.MapPost("/api/auth/code/verify", async (CodeVerifyRequest req, Db db, LoginCodes codes, Pins pins, SessionService sessions, IOptions<AppOptions> opt) =>
        {
            var (kind, value, problem) = Parse(req.Kind, req.Value);
            if (problem is not null) return problem;
            if (!await codes.VerifyAsync(kind, value!, req.Code))
                return Results.BadRequest(new { error = "That code didn't work. Check it, or ask for a new one." });

            await using var c = await db.OpenAsync();
            await using var tx = await c.BeginTransactionAsync();
            var userId = await UserFor(c, kind, value!, tx);
            var isNew = userId is null;
            if (isNew)
            {
                userId = Ids.New();
                var orgId = Ids.New();
                var name = string.IsNullOrWhiteSpace(req.Name) ? "Me" : req.Name.Trim();
                await c.ExecuteAsync("INSERT INTO organization(id, name, timezone) VALUES (@orgId, @name, @tz)",
                    new { orgId, name, tz = opt.Value.TimeZone }, tx);
                await c.ExecuteAsync(
                    "INSERT INTO app_user(id, org_id, name, phone, email, verified, role) VALUES (@userId, @orgId, @name, @phone, @email, true, 'owner')",
                    new { userId, orgId, name, phone = kind == "mobile" ? value : null, email = kind == "email" ? value : null }, tx);
                await c.ExecuteAsync("INSERT INTO sign_in_method(id, user_id, kind, value) VALUES (@id, @userId, @kind, @value)",
                    new { id = Ids.New(), userId, kind, value }, tx);
            }
            await tx.CommitAsync();

            var token = await sessions.CreateAsync(userId!, req.DeviceLabel);
            var me = await c.QuerySingleAsync<UserRow>($"{UserRow.Select} WHERE u.id=@userId", new { userId });
            return Results.Ok(new { session_token = token, is_new = isNew, has_pin = await pins.HasPinAsync(userId!), me });
        });

        // Everyday log-in: number and PIN.
        app.MapPost("/api/auth/pin", async (PinLoginRequest req, Db db, Pins pins, SessionService sessions) =>
        {
            var (kind, value, problem) = Parse(req.Kind, req.Value);
            if (problem is not null) return problem;
            await using var c = await db.OpenAsync();
            var userId = await UserFor(c, kind, value!);
            if (userId is null) return Results.BadRequest(new { error = "No account found for this number. Go back and continue to make one." });
            var wrong = await pins.CheckAsync(userId, req.Pin ?? "");
            if (wrong is not null) return Results.Json(new { error = wrong }, statusCode: 401);
            var token = await sessions.CreateAsync(userId, req.DeviceLabel);
            var me = await c.QuerySingleAsync<UserRow>($"{UserRow.Select} WHERE u.id=@userId", new { userId });
            return Results.Ok(new { session_token = token, me });
        });

        // Make or change your PIN (signed in).
        app.MapPost("/api/me/pin", async (PinSetRequest req, HttpContext ctx, Pins pins) =>
        {
            if (!Pins.Valid(req.Pin)) return Results.BadRequest(new { error = "Please choose 4 to 6 numbers." });
            await pins.SetAsync(ctx.Me().Id, req.Pin!);
            return Results.Ok(new { ok = true });
        }).AddEndpointFilter<RequireUser>();
    }
}
