using System.Net.Http.Json;
using MailKit.Net.Smtp;
using MailKit.Security;
using Microsoft.Extensions.Options;
using MimeKit;

namespace PlanAhead.Api.Messaging;

/// <summary>
/// Sends email through your own mail account (SMTP, as in SamalaCare), or through Resend
/// (PlanAhead's original setup) when only a Resend key is set. Without either, it only logs.
/// </summary>
public class EmailSender(IOptions<EmailOptions> opt, IHttpClientFactory http, ILogger<EmailSender> log)
{
    public bool IsDemo => string.IsNullOrWhiteSpace(opt.Value.Host) && string.IsNullOrWhiteSpace(opt.Value.ResendApiKey);

    public async Task<bool> SendAsync(string to, string subject, string text)
    {
        var o = opt.Value;
        if (IsDemo)
        {
            log.LogInformation("[demo email, not sent] {Subject}", subject);
            return true;
        }
        try
        {
            if (string.IsNullOrWhiteSpace(o.Host)) return await ResendAsync(o, to, subject, text);

            var msg = new MimeMessage();
            msg.From.Add(new MailboxAddress(o.FromName, string.IsNullOrEmpty(o.From) ? o.User : o.From));
            msg.To.Add(MailboxAddress.Parse(to));
            msg.Subject = subject;
            msg.Body = new TextPart("plain") { Text = text };

            using var smtp = new SmtpClient();
            var security = o.Security.ToLowerInvariant() switch
            {
                "ssl" => SecureSocketOptions.SslOnConnect,
                "starttls" => SecureSocketOptions.StartTls,
                "none" => SecureSocketOptions.None,
                _ => SecureSocketOptions.Auto,
            };
            await smtp.ConnectAsync(o.Host, o.Port, security);
            if (!string.IsNullOrEmpty(o.User)) await smtp.AuthenticateAsync(o.User, o.Password);
            await smtp.SendAsync(msg);
            await smtp.DisconnectAsync(true);
            return true;
        }
        catch (Exception e)
        {
            log.LogError(e, "Email could not be sent");
            return false;
        }
    }

    private async Task<bool> ResendAsync(EmailOptions o, string to, string subject, string text)
    {
        using var req = new HttpRequestMessage(HttpMethod.Post, "https://api.resend.com/emails")
        {
            Content = JsonContent.Create(new { from = o.ResendFrom, to = new[] { to }, subject, text }),
        };
        req.Headers.Authorization = new("Bearer", o.ResendApiKey);
        var res = await http.CreateClient().SendAsync(req);
        if (!res.IsSuccessStatusCode) log.LogError("Resend refused the email: {Status}", (int)res.StatusCode);
        return res.IsSuccessStatusCode;
    }
}
