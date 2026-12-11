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
        if (!IsLocalSystem() || string.IsNullOrWhiteSpace(dataDir)) return 0;

        // Pré-criação ("squatting"): um usuário comum pode criar %ProgramData%\GameLauncher antes da instalação
        // como junction para uma pasta dele. Link que não foi criado por SYSTEM/Administradores é desfeito
        // e a pasta recriada vazia (os dados apontados pelo link pertencem a quem o criou).
        try
        {
            var rootInfo = new DirectoryInfo(dataDir);
            if (rootInfo.Exists && (rootInfo.Attributes & FileAttributes.ReparsePoint) != 0 && !IsTrustedOwner(rootInfo.GetAccessControl()))
            {
                log?.Invoke("[Segurança] Pasta de dados era um link criado por outra conta: link removido e pasta recriada.");
                Directory.Delete(dataDir, recursive: false); // remove só o link, não o destino
                Directory.CreateDirectory(dataDir);
            }
        }
        catch (Exception ex)
        {
            log?.Invoke("[Segurança] Não foi possível conferir o link da pasta de dados: " + ex.Message);
            return 1;
        }
        if (!Directory.Exists(dataDir)) return 0;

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

        failures += RemoveUntrustedLinks(dataDir, log);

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
                        dir.SetAccessControl(InheritOnly(dir.GetAccessControl(AccessControlSections.Access | AccessControlSections.Owner)));
                        break;
                    case FileInfo file:
                        file.SetAccessControl(InheritOnly(file.GetAccessControl(AccessControlSections.Access | AccessControlSections.Owner)));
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

    /// <summary>
    /// Junctions/links plantados dentro da pasta antes da proteção (ex.: covers -> C:\Windows\System32)
    /// fariam o serviço gravar como SYSTEM fora dela. Links de outras contas são desfeitos (só o link).
    /// </summary>
    private static int RemoveUntrustedLinks(string root, Action<string>? log)
    {
        int failures = 0;
        var pending = new Stack<string>();
        pending.Push(root);
        while (pending.Count > 0)
        {
            var dir = pending.Pop();
            IEnumerable<FileSystemInfo> entries;
            try { entries = new DirectoryInfo(dir).EnumerateFileSystemInfos("*", new EnumerationOptions { IgnoreInaccessible = true, AttributesToSkip = 0 }).ToList(); }
            catch { failures++; continue; }

            foreach (var entry in entries)
            {
                bool isLink = (entry.Attributes & FileAttributes.ReparsePoint) != 0;
                if (!isLink)
                {
                    if (entry is DirectoryInfo sub) pending.Push(sub.FullName);
                    continue;
                }
                try
                {
                    var sec = entry is DirectoryInfo d ? (FileSystemSecurity)d.GetAccessControl(AccessControlSections.Owner)
                                                       : ((FileInfo)entry).GetAccessControl(AccessControlSections.Owner);
                    if (IsTrustedOwner(sec)) continue;
                    if (entry is DirectoryInfo) Directory.Delete(entry.FullName, recursive: false);
                    else File.Delete(entry.FullName);
                    log?.Invoke($"[Segurança] Link de outra conta removido da pasta de dados: {entry.Name}");
                }
                catch
                {
                    failures++;
                }
            }
        }
        return failures;
    }

    private const FileSystemRights WriteLikeRights =
        FileSystemRights.WriteData | FileSystemRights.AppendData | FileSystemRights.WriteExtendedAttributes |
        FileSystemRights.DeleteSubdirectoriesAndFiles | FileSystemRights.Delete |
        FileSystemRights.ChangePermissions | FileSystemRights.TakeOwnership;

    /// <summary>
    /// Pastas (a de instalação e a de cima) em que uma conta que não é SYSTEM/Administradores/TrustedInstaller
    /// pode gravar, apagar ou trocar permissões. Na pasta do serviço isso permite trocar binários e DLLs
    /// carregados como SYSTEM; na de cima, renomear a pasta inteira e pôr outra no lugar.
    /// </summary>
    public static List<string> FindNonAdminWritableAncestors(string installDir)
    {
        var problems = new List<string>();
        string? current;
        try { current = Path.GetFullPath(installDir).TrimEnd('\\'); }
        catch { return problems; }

        for (int depth = 0; depth < 2 && !string.IsNullOrEmpty(current); depth++)
        {
            try
            {
                var rules = new DirectoryInfo(current).GetAccessControl(AccessControlSections.Access)
                    .GetAccessRules(includeExplicit: true, includeInherited: true, typeof(SecurityIdentifier));
                foreach (FileSystemAccessRule rule in rules)
                {
                    if (rule.AccessControlType != AccessControlType.Allow) continue;
                    if ((rule.FileSystemRights & WriteLikeRights) == 0) continue;
                    if (rule.IdentityReference is not SecurityIdentifier sid || IsPrivilegedSid(sid)) continue;
                    // Na pasta de cima, só importa quem pode apagar/renomear filhos (DeleteSubdirectoriesAndFiles/WriteData)
                    if (depth == 1 && (rule.FileSystemRights & (FileSystemRights.DeleteSubdirectoriesAndFiles | FileSystemRights.ChangePermissions | FileSystemRights.TakeOwnership)) == 0)
                        continue;
                    // CREATOR OWNER só vale para o que a própria conta criar
                    if (sid.IsWellKnown(WellKnownSidType.CreatorOwnerSid)) continue;
                    problems.Add($"{current} ({SafeName(sid)}: {rule.FileSystemRights})");
                    break;
                }
            }
            catch
            {
                // Sem permissão para ler a ACL: nada a afirmar
            }
            current = Path.GetDirectoryName(current);
        }
        return problems;
    }

    private static bool IsPrivilegedSid(SecurityIdentifier sid)
        => sid.Equals(SystemSid) || sid.Equals(AdminsSid) ||
           string.Equals(sid.Value, TrustedInstallerSid, StringComparison.OrdinalIgnoreCase);

    private static string SafeName(SecurityIdentifier sid)
    {
        try { return sid.Translate(typeof(NTAccount)).Value; }
        catch { return sid.Value; }
    }

    /// <summary>Dono confiável: SYSTEM, Administradores ou TrustedInstaller.</summary>
    public static bool IsTrustedOwner(FileSystemSecurity security)
    {
        try
        {
            var owner = security.GetOwner(typeof(SecurityIdentifier)) as SecurityIdentifier;
            if (owner is null) return false;
            return owner.Equals(SystemSid) || owner.Equals(AdminsSid) ||
                   string.Equals(owner.Value, TrustedInstallerSid, StringComparison.OrdinalIgnoreCase);
        }
        catch
        {
            return false;
        }
    }

    private const string TrustedInstallerSid = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";

    private static T InheritOnly<T>(T security) where T : FileSystemSecurity
    {
        // Arquivo pré-criado por um usuário comum continuaria dele: o dono sempre pode reescrever a DACL.
        // Todo item passa a ser dos Administradores.
        security.SetOwner(AdminsSid);
        security.SetAccessRuleProtection(isProtected: false, preserveInheritance: false);
        foreach (FileSystemAccessRule rule in security.GetAccessRules(includeExplicit: true, includeInherited: false, typeof(SecurityIdentifier)))
            security.RemoveAccessRuleSpecific(rule);
        return security;
    }
}
