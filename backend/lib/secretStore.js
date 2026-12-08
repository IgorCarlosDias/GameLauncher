const { execFileSync } = require("child_process");

const DPAPI_PREFIX = "dpapi:v1:";

/**
 * Protege um segredo local usando Windows DPAPI (CurrentUser) quando disponível.
 * Em outros sistemas ou se DPAPI estiver indisponível, preserva o valor sem quebrar testes.
 */
function protectSecret(plainText) {
  const value = String(plainText || "");
  if (!value) return "";
  if (value.startsWith(DPAPI_PREFIX)) return value;
  if (process.platform !== "win32" || process.env.GAMELAUNCHER_DISABLE_DPAPI === "1") {
    return value;
  }

  try {
    const b64Input = Buffer.from(value, "utf8").toString("base64");
    const script = [
      "Add-Type -AssemblyName System.Security;",
      `$bytes = [Convert]::FromBase64String('${b64Input}');`,
      "$enc = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);",
      "[Console]::Out.Write([Convert]::ToBase64String($enc));",
    ].join(" ");

    const out = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { encoding: "utf8", timeout: 4000, windowsHide: true }
    ).trim();

    return out ? `${DPAPI_PREFIX}${out}` : value;
  } catch {
    return value;
  }
}

/**
 * Desprotege um segredo salvo com DPAPI (ou retorna o valor legado em texto puro).
 */
function unprotectSecret(stored) {
  const value = String(stored || "");
  if (!value) return "";
  if (!value.startsWith(DPAPI_PREFIX)) return value;
  if (process.platform !== "win32") return "";

  try {
    const b64Cipher = value.slice(DPAPI_PREFIX.length).trim();
    if (!/^[A-Za-z0-9+/=]+$/.test(b64Cipher)) return "";

    const script = [
      "Add-Type -AssemblyName System.Security;",
      `$bytes = [Convert]::FromBase64String('${b64Cipher}');`,
      "$dec = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);",
      "[Console]::Out.Write([Text.Encoding]::UTF8.GetString($dec));",
    ].join(" ");

    return execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { encoding: "utf8", timeout: 4000, windowsHide: true }
    );
  } catch {
    return "";
  }
}

function isProtectedSecret(value) {
  return typeof value === "string" && value.startsWith(DPAPI_PREFIX);
}

module.exports = {
  DPAPI_PREFIX,
  protectSecret,
  unprotectSecret,
  isProtectedSecret,
};
