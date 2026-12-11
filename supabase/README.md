# Supabase Setup — GameLauncher (Play Store Ready)

Esta pasta contém a infraestrutura de nuvem da **Fase 1**:
- `migrations/001_initial_playstore_schema.sql`: tabelas multi-usuário com **Row Level Security (RLS)**, RPC `claim_host_pairing_code` (código de 6 dígitos) e RPC `delete_my_account` (exclusão de conta Play Store).
- `functions/auth-steam/index.ts`: Edge Function para **Login com Steam (OpenID 2.0)**.
- `functions/host-pairing/index.ts`: Edge Function para o **PC Host** gerar o código de 6 dígitos, aguardar pareamento (`poll`) e enviar `heartbeat` (atualização automática de IP/MAC).
  - Desde a v1.41.0 o `poll` também devolve `claimed_by_name` (nome do perfil ou e-mail mascarado de quem usou o código). O PC usa isso para pedir aprovação quando outra conta tenta entrar como convidado. Sem publicar a função nova, o recurso funciona igual, só que o PC mostra um identificador curto no lugar do nome.

---

## 1. Aplicar o Schema SQL (Migration)

### Opção A — Pelo Supabase Dashboard (mais rápido)
1. Acesse o **SQL Editor** do seu projeto no [Supabase Dashboard](https://supabase.com/dashboard).
2. Copie e execute, em ordem, o conteúdo de cada arquivo em `supabase/migrations/` (`001_…` até o mais recente, atualmente `013_pairing_abuse_and_storage_limits.sql`). Não pule nenhuma: a `010` depende das colunas criadas pela `003`.
3. A `007` muda a forma como o segredo do PC é validado: logo depois dela, publique as Edge Functions `host-pairing` e `host-sync` (`npx supabase functions deploy host-pairing host-sync`). Entre os dois passos, o heartbeat dos PCs falha por alguns minutos e se recupera sozinho.
4. A `008` cria `local_game_playtime` (tempo de jogos locais/não Steam por conta, separado de `games`, que é da Steam). Publique em seguida a `host-sync` (`npx supabase functions deploy host-sync --no-verify-jwt`). Até lá, os PCs v1.43+ mantêm os tempos como pendentes no SQLite e enviam sozinhos depois — nada se perde.
5. A `009` guarda o nome do celular e o ID de instalação ao usar o código de pareamento (nova sobrecarga `claim_host_pairing_code(p_code, p_device_name, p_device_install_id)`; a versão de 1 argumento continua igual para apps antigos). Publique em seguida a `host-pairing` (`npx supabase functions deploy host-pairing --no-verify-jwt`) para o PC receber o nome no `poll`. Sem a 009, o app v1.44+ volta sozinho para a chamada antiga.
6. A `010` impede o usuário de gravar `profiles.steam_id64` (só a função `auth-steam`, com service role, grava após a Steam provar a posse) e cria `steam_link_states` e `steam_openid_nonces`. Publique junto a `auth-steam` (`npx supabase functions deploy auth-steam --no-verify-jwt`): o app v1.46.1+ vincula a Steam por `POST ?action=link_start`, que a função antiga não conhece.
7. A `011` deixa `hosts` só para leitura/remoção pelo dono, fecha as tabelas legadas da v1.x sem `user_id` (`game_sessions`, `games_playtime`, `launcher_meta`; dados preservados, só service role), faz o limite global do pareamento não travar quem já tem PC e versiona as políticas do bucket `game-saves`. Publique junto `host-sync` e `auth-steam` (`npx supabase functions deploy host-sync auth-steam --no-verify-jwt`).
8. A `012` guarda a porta HTTPS e o SHA-256 da chave pública do certificado de cada PC (`hosts.tls_port`, `hosts.tls_spki_sha256`), que o app Android fixa para falar com o PC por HTTPS/WSS na rede local. **Aplique a 012 antes** de publicar a nova `host-pairing` (`npx supabase functions deploy host-pairing --no-verify-jwt`): a função grava essas colunas.
9. A `013` limita a criação de códigos de pareamento (5 por rede a cada 10 min, no máximo 20 mil pendentes, campos com tamanho e formato validados), impede que um código com o mesmo nome sobrescreva um PC ativo da conta (`PAIRING_HOST_CONFLICT`), só isenta do limite global contas com PC há mais de 7 dias e adiciona limites de tamanho e de linhas por conta nas tabelas graváveis pelo app. **Aplique a 013 antes** de publicar a nova `host-pairing` (`npx supabase functions deploy host-pairing --no-verify-jwt`): a função chama `host_pairing_create_guard`, criada pela migration; na ordem inversa, gerar código no PC dá erro 503. As restrições novas são `NOT VALID` e não barram dados antigos.

### Opção B — Via Supabase CLI
```powershell
npx supabase login
npx supabase link --project-ref <SEU_PROJECT_REF>
npx supabase db push
```

---

## 2. Ativar Login com Google (OAuth 2.0)

1. No [Google Cloud Console](https://console.cloud.google.com/apis/credentials), crie um **OAuth 2.0 Client ID** (tipo *Web application*).
2. Adicione como **Authorized redirect URI**:
   `https://<SEU_PROJECT_REF>.supabase.co/auth/v1/callback`
3. No Supabase Dashboard → **Authentication → Providers → Google**:
   - Ative o provedor e cole o **Client ID** e **Client Secret**.
4. Em **Authentication → URL Configuration → Redirect URLs**, adicione:
   - `com.gamelauncher.app://auth/callback`
   - `http://localhost:8060/*`

---

## 3. Deploy das Edge Functions (Steam OpenID + Steam Proxy + Código de 6 Dígitos)

```powershell
# Configure a STEAM_API_KEY unificada do servidor (somente leitura, nunca vai para o APK)
npx supabase secrets set STEAM_API_KEY=<SUA_STEAM_WEB_API_KEY>

npx supabase functions deploy auth-steam --no-verify-jwt
npx supabase functions deploy host-pairing --no-verify-jwt
npx supabase functions deploy host-sync --no-verify-jwt
npx supabase functions deploy steam-proxy
```

> As variáveis `SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY` são injetadas automaticamente pelo Supabase nas Edge Functions.

### Testando o fluxo
- **Login Steam**: abra `https://<SEU_PROJECT_REF>.supabase.co/functions/v1/auth-steam?action=start`
- **Gerar código de 6 dígitos (PC Host)**:
  ```powershell
  Invoke-RestMethod -Method Post `
    -Uri "https://<SEU_PROJECT_REF>.supabase.co/functions/v1/host-pairing" `
    -ContentType "application/json" `
    -Body '{"action":"create","hostname":"MEU-PC","host_secret":"segredo-teste","lan_ip":"192.168.1.50","port":3060}'
  ```
- **Reivindicar código no App Android** (usuário logado):
  ```js
  const { data, error } = await supabase.rpc("claim_host_pairing_code", { p_code: "123456" });
  ```
