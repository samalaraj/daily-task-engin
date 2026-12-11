using Dapper;
using Microsoft.Extensions.Options;

namespace PlanAhead.Api.Auth;

/// <summary>Long-lived sign-in for one device. The app keeps the token; we keep only its hash.</summary>
public class SessionService(Db db, IOptions<AppOptions> opt)
{
    public async Task<string> CreateAsync(string userId, string? deviceLabel)
    {
        var token = Ids.Token();
        await using var c = await db.OpenAsync();
        await c.ExecuteAsync(
            "INSERT INTO app_session(id, user_id, token_hash, device_label) VALUES (@id,@userId,@hash,@deviceLabel)",
            new { id = Ids.New(), userId, hash = Ids.Hash(token), deviceLabel });
        return token;
    }

    /// <summary>The signed-in user for the Bearer token on the request, or null.</summary>
    public async Task<UserRow?> UserAsync(HttpContext ctx)
    {
        var h = ctx.Request.Headers.Authorization.ToString();
        if (!h.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase)) return null;
        var hash = Ids.Hash(h[7..].Trim());
        await using var c = await db.OpenAsync();
        var userId = await c.ExecuteScalarAsync<string?>(
            $"UPDATE app_session SET last_used_at = now() WHERE token_hash=@hash AND revoked_at IS NULL AND created_at > now() - make_interval(days => @days) RETURNING user_id",
            new { hash, days = opt.Value.SessionDays });
        if (userId is null) return null;
        return await c.QuerySingleOrDefaultAsync<UserRow>($"{UserRow.Select} WHERE u.id=@userId", new { userId });
    }

    public async Task RevokeAsync(HttpContext ctx)
    {
        var h = ctx.Request.Headers.Authorization.ToString();
        if (!h.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase)) return;
        await using var c = await db.OpenAsync();
        await c.ExecuteAsync("UPDATE app_session SET revoked_at = now() WHERE token_hash=@hash", new { hash = Ids.Hash(h[7..].Trim()) });
    }
}

/// <summary>Endpoint filter: every route in a group that uses it needs a signed-in user, available as ctx.Items["user"].</summary>
public class RequireUser(SessionService sessions) : IEndpointFilter
{
    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext ctx, EndpointFilterDelegate next)
    {
        var user = await sessions.UserAsync(ctx.HttpContext);
        if (user is null) return Results.Json(new { error = "Please sign in again." }, statusCode: 401);
        ctx.HttpContext.Items["user"] = user;
        return await next(ctx);
    }
}

public static class HttpContextUser
{
    public static UserRow Me(this HttpContext ctx) => (UserRow)ctx.Items["user"]!;
}
