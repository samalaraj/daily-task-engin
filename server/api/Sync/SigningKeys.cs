using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;

namespace PlanAhead.Api.Sync;

/// <summary>
/// The key the API signs short-lived sync tokens with. PowerSync checks each token using the
/// public half, published at /.well-known/jwks.json. The key is made on first start and kept on disk
/// (App:SyncKeyPath, on the persistent "/data" volume), so tokens survive a restart.
/// </summary>
public class SigningKeys
{
    public const string Audience = "powersync";
    public const string Issuer = "planahead-api";
    public static readonly TimeSpan Lifetime = TimeSpan.FromMinutes(60);

    private readonly RSA _rsa = RSA.Create();
    private readonly string _kid;

    public SigningKeys(IOptions<AppOptions> opt, ILogger<SigningKeys> log)
    {
        var path = opt.Value.SyncKeyPath;
        if (File.Exists(path))
        {
            var stored = JsonSerializer.Deserialize<StoredKey>(File.ReadAllText(path))!;
            _rsa.ImportRSAPrivateKey(Convert.FromBase64String(stored.Pkcs1), out _);
            _kid = stored.Kid;
        }
        else
        {
            _rsa.KeySize = 2048;
            _kid = "pa-" + Convert.ToHexString(RandomNumberGenerator.GetBytes(6)).ToLowerInvariant();
            Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(path))!);
            File.WriteAllText(path, JsonSerializer.Serialize(new StoredKey(_kid, Convert.ToBase64String(_rsa.ExportRSAPrivateKey()))));
            log.LogInformation("Created a new sync signing key at {Path}", path);
        }
    }

    private record StoredKey(string Kid, string Pkcs1);

    public object Jwks()
    {
        var p = _rsa.ExportParameters(false);
        return new
        {
            keys = new[]
            {
                new Dictionary<string, string>
                {
                    ["kty"] = "RSA", ["alg"] = "RS256", ["use"] = "sig", ["kid"] = _kid,
                    ["n"] = Base64UrlEncoder.Encode(p.Modulus), ["e"] = Base64UrlEncoder.Encode(p.Exponent),
                },
            },
        };
    }

    public (string Token, DateTimeOffset ExpiresAt) SyncToken(string userId)
    {
        var now = DateTime.UtcNow;
        var expires = now.Add(Lifetime);
        var token = new JsonWebTokenHandler().CreateToken(new SecurityTokenDescriptor
        {
            Subject = new System.Security.Claims.ClaimsIdentity([new System.Security.Claims.Claim("sub", userId)]),
            Audience = Audience,
            Issuer = Issuer,
            IssuedAt = now,
            NotBefore = now.AddSeconds(-30),
            Expires = expires,
            SigningCredentials = new SigningCredentials(new RsaSecurityKey(_rsa) { KeyId = _kid }, SecurityAlgorithms.RsaSha256),
        });
        return (token, new DateTimeOffset(expires));
    }
}
