# Política de Privacidade — GameLauncher

Última atualização: Dezembro de 2026

O **GameLauncher** respeita a sua privacidade. Esta política explica quais dados são coletados, como são utilizados e como você pode excluí-los a qualquer momento.

## 1. Dados coletados
- **Conta e Autenticação**: Ao entrar com Google ou Steam, armazenamos seu identificador de conta (`user_id`), nome de exibição, avatar e (quando aplicável) seu `SteamID64`.
- **Vínculo de PC Host**: Armazenamos o `hostname`, endereços de rede local/Tailscale (`lan_ip`, `tailscale_ip`), porta e endereço MAC (Wake-on-LAN) dos computadores vinculados à sua conta, exclusivamente para permitir a conexão automática entre o app e o seu PC.
- **Biblioteca, Estatísticas e Saves**: Lista de jogos, tempo jogado, conquistas e backups de saves sincronizados por você.

## 2. Uso e Compartilhamento
- Todos os dados são isolados por usuário usando **Row Level Security (RLS)** no Supabase.
- **Não vendemos, alugamos ou compartilhamos** seus dados pessoais com terceiros ou redes de anúncios.

## 3. Exclusão de Conta e Dados
- Você pode excluir permanentemente sua conta e **todos os dados associados** (PCs vinculados, jogos, estatísticas e saves) diretamente dentro do aplicativo em **Configurações → Supabase Cloud → Excluir minha conta e dados**.

## 4. Contato
Para dúvidas ou solicitações relacionadas à privacidade, abra uma issue no repositório oficial: https://github.com/IgorCarlosDias/GameLauncher
