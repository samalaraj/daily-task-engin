namespace PlanAhead.Api;

public class AppOptions
{
    public string ProductName { get; set; } = "PlanAhead";
    /// <summary>Public address of PlanAhead, used in verification emails.</summary>
    public string PublicUrl { get; set; } = "";
    public string AllowedOrigins { get; set; } = "*";
    /// <summary>
    /// Demo mode: the email verification link is returned on screen instead of only being emailed.
    /// Only for trying the app before email is connected.
    /// </summary>
    public bool DemoLinks { get; set; }
    /// <summary>
    /// Show mobile sign-in codes on screen. There is no SMS yet, so this is how a new person (or someone
    /// who forgot their PIN) gets their code. Turn off once SMS sending is connected.
    /// </summary>
    public bool ShowCodes { get; set; } = true;
    /// <summary>Default time zone for new accounts and for reminders.</summary>
    public string TimeZone { get; set; } = "Asia/Kolkata";
    /// <summary>Where the Web Push (VAPID) key is kept. Must be on a persistent disk.</summary>
    public string KeyPath { get; set; } = "/data/keys/vapid.json";
    public string VapidSubject { get; set; } = "mailto:admin@example.com";
    public int SessionDays { get; set; } = 90;
    /// <summary>Where the key that signs sync (PowerSync) tokens is kept. Must be on a persistent disk.</summary>
    public string SyncKeyPath { get; set; } = "/data/keys/sync-signing-key.json";
    /// <summary>
    /// Public address of the PowerSync service, given to the apps. Empty means the same address as the API
    /// (the Docker setup: Caddy passes /sync/* and /write-checkpoint* to PowerSync).
    /// </summary>
    public string PowerSyncUrl { get; set; } = "";
}

public class EmailOptions
{
    /// <summary>SMTP (like SamalaCare). Leave Host empty to use Resend, or to only log emails.</summary>
    public string Host { get; set; } = "";
    public int Port { get; set; } = 587;
    public string User { get; set; } = "";
    public string Password { get; set; } = "";
    public string From { get; set; } = "";
    public string FromName { get; set; } = "PlanAhead";
    /// <summary>auto | ssl | starttls | none</summary>
    public string Security { get; set; } = "auto";
    /// <summary>Resend API key, used when Host is empty (the original PlanAhead setup).</summary>
    public string ResendApiKey { get; set; } = "";
    public string ResendFrom { get; set; } = "PlanAhead <onboarding@resend.dev>";
}
