using System.Net.Http.Json;
using System.Text.Json;
using Dapper;
using Microsoft.Extensions.Options;
using WebPush;

namespace PlanAhead.Api.Messaging;

/// <summary>
/// Reminders to phones (Expo push service, which reaches Android and iPhone) and browsers (Web Push).
/// The Web Push key pair is created on first start and kept on disk.
/// </summary>
public class PushSender
{
    private readonly Db _db;
    private readonly IHttpClientFactory _http;
    private readonly ILogger<PushSender> _log;
    private readonly VapidDetails _vapid;

    public PushSender(Db db, IHttpClientFactory http, IOptions<AppOptions> opt, ILogger<PushSender> log)
    {
        _db = db; _http = http; _log = log;
        var path = opt.Value.KeyPath;
        if (File.Exists(path))
        {
            var k = JsonSerializer.Deserialize<Dictionary<string, string>>(File.ReadAllText(path))!;
            _vapid = new VapidDetails(opt.Value.VapidSubject, k["public"], k["private"]);
        }
        else
        {
            var keys = VapidHelper.GenerateVapidKeys();
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.WriteAllText(path, JsonSerializer.Serialize(new Dictionary<string, string> { ["public"] = keys.PublicKey, ["private"] = keys.PrivateKey }));
            _vapid = new VapidDetails(opt.Value.VapidSubject, keys.PublicKey, keys.PrivateKey);
            log.LogInformation("Created a new Web Push key at {Path}", path);
        }
    }

    public string PublicKey => _vapid.PublicKey;

    private record Device(string Id, string Kind, string Token, string? P256dh, string? Auth);

    /// <summary>Sends to every device the person registered. Returns how many accepted it.</summary>
    public async Task<int> SendAsync(string userId, string title, string body)
    {
        await using var c = await _db.OpenAsync();
        var devices = (await c.QueryAsync<Device>("SELECT id, kind, token, p256dh, auth FROM push_device WHERE user_id=@userId", new { userId })).ToList();
        var sent = 0;
        var expo = devices.Where(d => d.Kind == "expo").ToList();
        if (expo.Count > 0)
        {
            try
            {
                var res = await _http.CreateClient().PostAsJsonAsync("https://exp.host/--/api/v2/push/send",
                    expo.Select(d => new { to = d.Token, title, body, sound = "default", channelId = "reminders" }));
                if (res.IsSuccessStatusCode) sent += expo.Count;
                else _log.LogWarning("Expo push refused: {Status}", (int)res.StatusCode);
            }
            catch (Exception e) { _log.LogWarning("Expo push failed: {Message}", e.Message); }
        }
        var client = new WebPushClient();
        foreach (var d in devices.Where(d => d.Kind == "webpush"))
        {
            try
            {
                await client.SendNotificationAsync(new PushSubscription(d.Token, d.P256dh, d.Auth), JsonSerializer.Serialize(new { title, body }), _vapid);
                sent++;
            }
            catch (WebPushException e) when ((int)e.StatusCode is 404 or 410)
            {
                // The browser dropped this subscription; forget it.
                await c.ExecuteAsync("DELETE FROM push_device WHERE id=@id", new { id = d.Id });
            }
            catch (Exception e) { _log.LogWarning("Web push failed: {Message}", e.Message); }
        }
        return sent;
    }
}
