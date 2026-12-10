using System.Security.AccessControl;
using System.Security.Principal;

namespace GameLauncher.Core.Security;

/// <summary>
/// Restringe %ProgramData%\GameLauncher a SYSTEM e Administradores.
/// A pasta guarda a identidade do host (hashes dos tokens dos aparelhos), a configuração lida pelo
/// agente elevado e o banco com os caminhos dos jogos: escrita por usuários comuns permitia criar
/// um aparelho próprio, redirecionar atualizações e trocar executáveis.
/// </summary>
public static class DataDirectoryAcl
{
    private static readonly SecurityIdentifier SystemSid = new(WellKnownSidType.LocalSystemSid, null);
    private static readonly SecurityIdentifier AdminsSid = new(WellKnownSidType.BuiltinAdministratorsSid, null);

    /// <summary>Monta o descritor protegido (sem herança da ProgramData) aplicado à raiz dos dados.</summary>
    public static DirectorySecurity BuildRootSecurity()
    {
        var security = new DirectorySecurity();
        security.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
        foreach (var sid in new[] { SystemSid, AdminsSid })
        {
            security.AddAccessRule(new FileSystemAccessRule(
                sid,
                FileSystemRights.FullControl,
                InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
                PropagationFlags.None,
                AccessControlType.Allow));
        }
        security.SetOwner(AdminsSid);
        return security;
    }

    /// <summary>
    /// Aplica o descritor na raiz e faz arquivos/pastas existentes herdarem só dele (remove regras explícitas
    /// de versões antigas, como "Usuários: Modificar"). Só roda como LocalSystem; devolve quantos itens falharam.
    /// </summary>
    public static int Harden(string dataDir, Action<string>? log = null)
    {
        if (!IsLocalSystem() || string.IsNullOrWhiteSpace(dataDir) || !Directory.Exists(dataDir)) return 0;

        int failures = 0;
        try
        {
            new DirectoryInfo(dataDir).SetAccessControl(BuildRootSecurity());
        }
        catch (Exception ex)
        {
            log?.Invoke("[Segurança] Não foi possível proteger a pasta de dados: " + ex.Message);
            return 1;
        }

        foreach (var entry in new DirectoryInfo(dataDir).EnumerateFileSystemInfos("*", new EnumerationOptions
                 {
                     RecurseSubdirectories = true,
                     IgnoreInaccessible = true,
                     AttributesToSkip = FileAttributes.ReparsePoint
                 }))
        {
            try
            {
                switch (entry)
                {
                    case DirectoryInfo dir:
                        dir.SetAccessControl(InheritOnly(dir.GetAccessControl()));
                        break;
                    case FileInfo file:
                        file.SetAccessControl(InheritOnly(file.GetAccessControl()));
                        break;
                }
            }
            catch
            {
                failures++;
            }
        }

        if (failures > 0) log?.Invoke($"[Segurança] {failures} item(ns) da pasta de dados mantiveram permissões antigas.");
        return failures;
    }

    public static bool IsLocalSystem()
    {
        try
        {
            using var identity = WindowsIdentity.GetCurrent();
            return identity.User?.IsWellKnown(WellKnownSidType.LocalSystemSid) == true;
        }
        catch
        {
            return false;
        }
    }

    private static T InheritOnly<T>(T security) where T : FileSystemSecurity
    {
        security.SetAccessRuleProtection(isProtected: false, preserveInheritance: false);
        foreach (FileSystemAccessRule rule in security.GetAccessRules(includeExplicit: true, includeInherited: false, typeof(SecurityIdentifier)))
            security.RemoveAccessRuleSpecific(rule);
        return security;
    }
}
