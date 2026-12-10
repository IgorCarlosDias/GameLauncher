using System.Security.Cryptography;

namespace GameLauncher.Core.Security;

/// <summary>
/// Chave das rotas locais /host/pairing/* (gerar código, aprovar, desvincular, revogar).
/// Fica em %ProgramData%\GameLauncher\secure\local-admin.key, legível só por SYSTEM e Administradores:
/// o GameLauncher.exe (elevado) a envia no cabeçalho <see cref="HeaderName"/>; processos comuns e outras
/// contas do PC, mesmo chamando 127.0.0.1, não conseguem lê-la.
/// </summary>
public static class LocalAdminKey
{
    public const string HeaderName = "X-GL-Local-Key";
    private const int KeyBytes = 32;

    public static string GetPath(string dataDir) => Path.Combine(dataDir, "secure", "local-admin.key");

    /// <summary>Serviço: lê a chave existente ou cria uma nova. Como LocalSystem, protege a pasta "secure".</summary>
    public static string LoadOrCreate(string dataDir)
    {
        var path = GetPath(dataDir);
        EnsureSecureDirectory(dataDir);

        var existing = TryRead(dataDir);
        if (existing is not null) return existing;

        var key = Convert.ToHexString(RandomNumberGenerator.GetBytes(KeyBytes)).ToLowerInvariant();
        var tmp = path + ".tmp";
        File.WriteAllText(tmp, key);
        File.Move(tmp, path, overwrite: true);
        return key;
    }

    /// <summary>
    /// Pasta "secure" dos segredos locais. Como LocalSystem, cria (ou reaplica, se já existia)
    /// a ACL fechada de SYSTEM e Administradores antes de qualquer gravação.
    /// </summary>
    public static string EnsureSecureDirectory(string dataDir)
    {
        var dir = Path.Combine(dataDir, "secure");
        if (DataDirectoryAcl.IsLocalSystem())
        {
            var info = new DirectoryInfo(dir);
            if (info.Exists) info.SetAccessControl(DataDirectoryAcl.BuildRootSecurity());
            else info.Create(DataDirectoryAcl.BuildRootSecurity());
        }
        else
        {
            Directory.CreateDirectory(dir);
        }
        return dir;
    }

    /// <summary>GameLauncher.exe: lê a chave (precisa estar elevado). Devolve null se ausente ou inválida.</summary>
    public static string? TryRead(string dataDir)
    {
        try
        {
            var text = File.ReadAllText(GetPath(dataDir)).Trim();
            return IsWellFormed(text) ? text : null;
        }
        catch
        {
            return null;
        }
    }

    public static bool IsWellFormed(string? key)
        => key is { Length: KeyBytes * 2 } && key.All(Uri.IsHexDigit);

    /// <summary>Compara o cabeçalho recebido com a chave em tempo constante; chave vazia nunca autoriza.</summary>
    public static bool Matches(string? presented, string? expected)
        => IsWellFormed(expected) && SecurityGuard.VerifyTokenTimingSafe(presented, expected);
}
