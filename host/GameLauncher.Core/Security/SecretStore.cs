using System.Security.Cryptography;
using System.Text;

namespace GameLauncher.Core.Security;

/// <summary>
/// Protege segredos locais com Windows DPAPI nativo (ProtectedData, sem spawn de PowerShell).
/// Mantém compatibilidade de formato "dpapi:v1:<base64>" com host-identity.json legado.
/// </summary>
public static class SecretStore
{
    public const string DpapiPrefix = "dpapi:v1:";

    public static bool IsProtected(string? value)
        => !string.IsNullOrEmpty(value) && value.StartsWith(DpapiPrefix, StringComparison.Ordinal);

    public static string Protect(string? plainText)
    {
        var value = plainText ?? string.Empty;
        if (string.IsNullOrEmpty(value)) return string.Empty;
        if (IsProtected(value)) return value;

        if (!OperatingSystem.IsWindows() ||
            string.Equals(Environment.GetEnvironmentVariable("GAMELAUNCHER_DISABLE_DPAPI"), "1", StringComparison.Ordinal))
        {
            return value;
        }

        try
        {
            var bytes = Encoding.UTF8.GetBytes(value);
            var encrypted = ProtectedData.Protect(bytes, null, DataProtectionScope.CurrentUser);
            return DpapiPrefix + Convert.ToBase64String(encrypted);
        }
        catch
        {
            return value;
        }
    }

    public static string Unprotect(string? stored)
    {
        var value = stored ?? string.Empty;
        if (string.IsNullOrEmpty(value)) return string.Empty;
        if (!IsProtected(value)) return value;
        if (!OperatingSystem.IsWindows()) return string.Empty;

        try
        {
            var b64 = value[DpapiPrefix.Length..].Trim();
            var cipher = Convert.FromBase64String(b64);
            var decrypted = ProtectedData.Unprotect(cipher, null, DataProtectionScope.CurrentUser);
            return Encoding.UTF8.GetString(decrypted);
        }
        catch
        {
            return string.Empty;
        }
    }
}
