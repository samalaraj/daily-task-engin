using Microsoft.Extensions.Options;
using PlanAhead.Api.Auth;

namespace PlanAhead.Api.Sync;

/// <summary>
/// The three things offline sync needs from the API:
/// - GET  /.well-known/jwks.json  public key PowerSync uses to check sync tokens (read by the powersync container)
/// - POST /api/auth/token         a short sync token for the signed-in device, and where PowerSync is
/// - POST /api/sync/upload        changes the device made (while online or offline), saved to Postgres
/// </summary>
public static class SyncEndpoints
{
    public static void Map(WebApplication app)
    {
        app.MapGet("/.well-known/jwks.json", (SigningKeys keys) => Results.Json(keys.Jwks()));

        var api = app.MapGroup("/api").AddEndpointFilter<RequireUser>();

        api.MapPost("/auth/token", (HttpContext ctx, SigningKeys keys, IOptions<AppOptions> opt) =>
        {
            var (token, expires) = keys.SyncToken(ctx.Me().Id);
            // Empty means "the same address as the API": Caddy passes PowerSync's paths on (deploy/Caddyfile).
            return Results.Ok(new { token, expires_at = expires, powersync_url = opt.Value.PowerSyncUrl });
        });

        api.MapPost("/sync/upload", async (UploadRequest req, HttpContext ctx, UploadHandler h) =>
        {
            var (applied, skipped) = await h.ApplyAsync(ctx.Me(), req.Batch ?? []);
            return Results.Ok(new { ok = true, applied, skipped });
        });
    }
}
