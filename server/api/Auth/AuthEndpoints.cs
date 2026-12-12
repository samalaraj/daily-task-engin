using Dapper;
using Microsoft.Extensions.Options;
using PlanAhead.Api.Messaging;

namespace PlanAhead.Api.Auth;

public record SignUpRequest(string? Email, string? Password, string? Name);
public record LogInRequest(string? Email, string? Password, string? DeviceLabel);
public record EmailRequest(string? Email);
public record DeviceRequest(string Kind, string Token, PushKeys? Keys);
public record PushKeys(string P256dh, string Auth);
internal record LoginRow(string Id, string? PasswordHash, bool Verified);

/// <summary>Email + password accounts with an email verification link, and per-device sessions.</summary>
public static class AuthEndpoints
{
    private static string? CleanEmail(string? e)
    {
        e = e?.Trim().ToLowerInvariant();
        return e is { Length: > 3 } && e.Contains('@') && e.IndexOf('@') < e.Length - 1 ? e : null;
    }

    public static void Map(WebApplication app)
    {
        app.MapPost("/api/auth/signup", async (SignUpRequest req, Db db, HttpContext ctx, EmailSender email, IOptions<AppOptions> opt) =>
        {
            var addr = CleanEmail(req.Email);
            if (addr is null || string.IsNullOrEmpty(req.Password)) return Results.BadRequest(new { error = "Enter your email and a password." });
            if (req.Password.Length < 8) return Results.BadRequest(new { error = "Use a password of at least 8 characters." });
            await using var c = await db.OpenAsync();
            if (await c.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM app_user WHERE lower(email)=@addr)", new { addr }))
                return Results.Conflict(new { error = "An account with that email already exists. Try logging in." });

            var orgId = Ids.New();
            var userId = Ids.New();
            await using var tx = await c.BeginTransactionAsync();
            await c.ExecuteAsync("INSERT INTO organization(id, name, timezone) VALUES (@orgId, @addr, @tz)", new { orgId, addr, tz = opt.Value.TimeZone }, tx);
            await c.ExecuteAsync(
                "INSERT INTO app_user(id, org_id, name, email, password_hash, role) VALUES (@userId, @orgId, @name, @addr, @hash, 'owner')",
                new { userId, orgId, name = string.IsNullOrWhiteSpace(req.Name) ? addr.Split('@')[0] : req.Name.Trim(), addr, hash = Passwords.Hash(req.Password) }, tx);
            await tx.CommitAsync();
            var link = await SendVerificationAsync(c, userId, addr, ctx, email, opt.Value);
            return Results.Created("/api/me", new { ok = true, message = "Check your email for a verification link.", demo_link = opt.Value.DemoLinks ? link : null });
        });

        app.MapGet("/api/auth/verify", async (string? token, Db db, IOptions<AppOptions> opt) =>
        {
            await using var c = await db.OpenAsync();
            var id = token is null ? null : await c.ExecuteScalarAsync<string?>(
                "UPDATE app_user SET verified=true, verify_token_hash=NULL, verify_token_expires=NULL WHERE verify_token_hash=@hash AND verify_token_expires > now() RETURNING id",
                new { hash = Ids.Hash(token) });
            return id is null
                ? Page("Link expired or invalid", "Ask for a fresh verification email from the sign-in screen and try again.")
                : Page("Email verified", $"You can close this tab and log in to {opt.Value.ProductName} now.");
        });

        app.MapPost("/api/auth/resend", async (EmailRequest req, Db db, HttpContext ctx, EmailSender email, IOptions<AppOptions> opt) =>
        {
            var addr = CleanEmail(req.Email);
            await using var c = await db.OpenAsync();
            var id = addr is null ? null : await c.ExecuteScalarAsync<string?>("SELECT id FROM app_user WHERE lower(email)=@addr AND NOT verified", new { addr });
            // Same answer whether or not the account exists, so this can't be used to probe emails.
            if (id is not null) await SendVerificationAsync(c, id, addr!, ctx, email, opt.Value);
            return Results.Ok(new { ok = true, message = "If that email has an account waiting for verification, a new link was sent." });
        });

        app.MapPost("/api/auth/login", async (LogInRequest req, Db db, SessionService sessions) =>
        {
            var addr = CleanEmail(req.Email);
            await using var c = await db.OpenAsync();
            var row = addr is null ? null : await c.QuerySingleOrDefaultAsync<LoginRow>(
                "SELECT id, password_hash, verified FROM app_user WHERE lower(email)=@addr", new { addr });
            if (row is null || !Passwords.Verify(req.Password ?? "", row.PasswordHash))
                return Results.Json(new { error = "Incorrect email or password." }, statusCode: 401);
            if (!row.Verified) return Results.Json(new { error = "Please verify your email first. Check your inbox for the link." }, statusCode: 403);
            // Accounts moved from the old server carry its scrypt hash; store this one in the current format.
            if (Passwords.NeedsRehash(row.PasswordHash))
                await c.ExecuteAsync("UPDATE app_user SET password_hash=@hash WHERE id=@id", new { hash = Passwords.Hash(req.Password!), id = row.Id });
            var token = await sessions.CreateAsync(row.Id, req.DeviceLabel);
            var me = await c.QuerySingleAsync<UserRow>($"{UserRow.Select} WHERE u.id=@id", new { id = row.Id });
            return Results.Ok(new { session_token = token, me });
        });

        app.MapPost("/api/auth/signout", async (HttpContext ctx, SessionService sessions) =>
        {
            await sessions.RevokeAsync(ctx);
            return Results.Ok(new { ok = true });
        });

        app.MapGet("/api/push/vapid-public-key", (PushSender push) => Results.Ok(new { key = push.PublicKey }));

        var me = app.MapGroup("/api/me").AddEndpointFilter<RequireUser>();
        me.MapGet("", (HttpContext ctx) => Results.Ok(ctx.Me()));

        me.MapPatch("", async (Dictionary<string, System.Text.Json.JsonElement> body, HttpContext ctx, Db db) =>
        {
            string[] text = ["name", "phone", "work_start", "work_end", "lunch_start", "auto_generate_time", "quiet_start", "quiet_end",
                "notify_sound", "card_company", "card_title", "card_email", "card_linkedin"];
            string[] ints = ["lunch_dur_min", "reminder_lead_min"];
            string[] bools = ["notify_email", "notify_push"];
            string[] times = ["work_start", "work_end", "lunch_start", "auto_generate_time", "quiet_start", "quiet_end"];
            var sets = new List<string>();
            var args = new DynamicParameters(new { id = ctx.Me().Id });
            foreach (var (k, v) in body)
            {
                if (text.Contains(k))
                {
                    var s = v.ValueKind == System.Text.Json.JsonValueKind.Null ? null : v.GetString();
                    if (times.Contains(k) && !Engine.IsTime(s)) return Results.BadRequest(new { error = "Times should look like 09:00 or 18:30." });
                    if (k == "name" && string.IsNullOrWhiteSpace(s)) return Results.BadRequest(new { error = "A name is needed." });
                    args.Add(k, s);
                }
                else if (ints.Contains(k)) args.Add(k, Math.Clamp(v.GetInt32(), 0, 600));
                else if (bools.Contains(k)) args.Add(k, v.ValueKind == System.Text.Json.JsonValueKind.True || (v.ValueKind == System.Text.Json.JsonValueKind.Number && v.GetInt32() != 0));
                else continue;
                sets.Add($"{k}=@{k}");
            }
            await using var c = await db.OpenAsync();
            if (sets.Count > 0) await c.ExecuteAsync($"UPDATE app_user SET {string.Join(", ", sets)} WHERE id=@id", args);
            return Results.Ok(await c.QuerySingleAsync<UserRow>($"{UserRow.Select} WHERE u.id=@id", new { id = ctx.Me().Id }));
        });

        me.MapPost("/devices", async (DeviceRequest req, HttpContext ctx, Db db) =>
        {
            if (req.Kind is not ("expo" or "webpush") || string.IsNullOrWhiteSpace(req.Token)) return Results.BadRequest(new { error = "Unknown device." });
            if (req.Kind == "webpush" && req.Keys is null) return Results.BadRequest(new { error = "Browser push keys are missing." });
            await using var c = await db.OpenAsync();
            await c.ExecuteAsync(
                @"INSERT INTO push_device(id, user_id, kind, token, p256dh, auth) VALUES (@id, @userId, @kind, @token, @p256dh, @auth)
                  ON CONFLICT (user_id, token) DO UPDATE SET p256dh=excluded.p256dh, auth=excluded.auth",
                new { id = Ids.New(), userId = ctx.Me().Id, kind = req.Kind, token = req.Token, p256dh = req.Keys?.P256dh, auth = req.Keys?.Auth });
            return Results.Ok(new { ok = true });
        });

        me.MapPost("/test-push", async (HttpContext ctx, PushSender push) =>
            Results.Ok(new { sent = await push.SendAsync(ctx.Me().Id, "PlanAhead", "Test notification. Reminders are working.") }));
    }

    private static async Task<string> SendVerificationAsync(Npgsql.NpgsqlConnection c, string userId, string addr, HttpContext ctx, EmailSender email, AppOptions opt)
    {
        var token = Ids.Token();
        await c.ExecuteAsync("UPDATE app_user SET verify_token_hash=@hash, verify_token_expires=now() + interval '24 hours' WHERE id=@userId",
            new { hash = Ids.Hash(token), userId });
        var baseUrl = string.IsNullOrEmpty(opt.PublicUrl) ? $"{ctx.Request.Scheme}://{ctx.Request.Host}" : opt.PublicUrl.TrimEnd('/');
        var link = $"{baseUrl}/api/auth/verify?token={token}";
        await email.SendAsync(addr, $"Verify your {opt.ProductName} email",
            $"Welcome to {opt.ProductName}.\n\nVerify your email to finish setting up your account:\n{link}\n\nThe link works for 24 hours. If you didn't sign up, you can ignore this email.");
        return link;
    }

    private static IResult Page(string title, string message)
    {
        var t = System.Net.WebUtility.HtmlEncode(title);
        var m = System.Net.WebUtility.HtmlEncode(message);
        return Results.Content($$"""
            <!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
            <title>{{t}} · PlanAhead</title>
            <style>body{font-family:-apple-system,Segoe UI,Roboto,sans-serif;background:#f4f5f8;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;color:#1c2026}
            .card{background:#fff;border-radius:16px;padding:32px 28px;max-width:360px;text-align:center;box-shadow:0 1px 10px rgba(16,20,30,.08)}
            h1{font-size:18px;margin:0 0 8px}p{color:#6b7280;font-size:14px;line-height:1.5}</style></head>
            <body><div class="card"><h1>{{t}}</h1><p>{{m}}</p></div></body></html>
            """, "text/html");
    }
}
