using PlanAhead.Api;
using PlanAhead.Api.Auth;
using PlanAhead.Api.Messaging;
using PlanAhead.Api.Sync;

var builder = WebApplication.CreateBuilder(args);

builder.Services.Configure<AppOptions>(builder.Configuration.GetSection("App"));
builder.Services.Configure<EmailOptions>(builder.Configuration.GetSection("Email"));

builder.Services.AddSingleton<Db>();
builder.Services.AddSingleton<SessionService>();
builder.Services.AddSingleton<LoginCodes>();
builder.Services.AddSingleton<Pins>();
builder.Services.AddSingleton<EmailSender>();
builder.Services.AddSingleton<PushSender>();
builder.Services.AddSingleton<RequireUser>();
builder.Services.AddSingleton<SigningKeys>();
builder.Services.AddSingleton<UploadHandler>();
builder.Services.AddHttpClient();
builder.Services.AddHostedService<SchedulerService>();

var origins = (builder.Configuration["App:AllowedOrigins"] ?? "")
    .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
builder.Services.AddCors(o => o.AddDefaultPolicy(p =>
{
    if (origins.Length == 0 || origins.Contains("*")) p.AllowAnyOrigin(); else p.WithOrigins(origins);
    p.AllowAnyHeader().AllowAnyMethod();
}));

builder.Services.ConfigureHttpJsonOptions(o =>
{
    o.SerializerOptions.PropertyNamingPolicy = System.Text.Json.JsonNamingPolicy.SnakeCaseLower;
});

var app = builder.Build();

// Create or update the database tables on start.
await app.Services.GetRequiredService<Db>().MigrateAsync(app.Logger);
// Make sure the Web Push key exists.
app.Services.GetRequiredService<PushSender>();
// Make sure the sync signing key exists (PowerSync fetches its public half on start).
app.Services.GetRequiredService<SigningKeys>();

app.UseCors();

// Unexpected errors: a plain message for the app, the details in the log.
app.Use(async (ctx, next) =>
{
    try { await next(); }
    catch (Microsoft.AspNetCore.Http.BadHttpRequestException)
    {
        ctx.Response.StatusCode = 400;
        await ctx.Response.WriteAsJsonAsync(new { error = "That request didn't look right." });
    }
});

app.MapGet("/api/health", async (Db db) =>
{
    await using var c = await db.OpenAsync();
    return Results.Ok(new { ok = true, time = DateTimeOffset.UtcNow });
});

app.MapGet("/api/info", (Microsoft.Extensions.Options.IOptions<AppOptions> o) =>
    Results.Ok(new { product = o.Value.ProductName }));

AuthEndpoints.Map(app);
MobileAuthEndpoints.Map(app);
PlanEndpoints.Map(app);
SyncEndpoints.Map(app);

app.Run();

public partial class Program { }
