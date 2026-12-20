# CORE LogiTrack - Agente de impressão

Serviço que recebe as etiquetas do WMS CORE LogiTrack e envia para as impressoras térmicas do computador onde está instalado. Roda como serviço do Windows, inicia junto com o computador e imprime mesmo sem ninguém conectado.

Este repositório contém o serviço (Node.js). O aplicativo com janela e ícone na bandeja (Tauri) e o instalador entram na fase 2 do plano.

## Como funciona

1. O WMS grava um pedido de impressão em `fila_impressao`.
2. O agente recebe o aviso em tempo real (Realtime) ou na busca periódica (a cada 2 s).
3. Monta a etiqueta na linguagem da impressora (ZPL, EPL ou TSPL) e envia por rede (porta 9100), compartilhamento do Windows ou spooler (USB).
4. Informa o resultado ao WMS e manda um sinal de vida a cada 30 s.

## Pastas

| O quê | Windows (executável) | Desenvolvimento |
| --- | --- | --- |
| Programa | onde o instalador colocar o `.exe` | raiz do repositório |
| Configuração criptografada (DPAPI) | `C:\ProgramData\CORE LogiTrack\Agente de impressao\config.encrypted` | `./data/` |
| Logs (rotação diária, 20 MB por arquivo, 30 dias) | `...\Agente de impressao\logs\` | `./data/logs/` |
| Token da interface local | `...\Agente de impressao\api-token` | `./data/` |
| Última busca de impressoras | `...\Agente de impressao\impressoras-descobertas.json` | `./data/` |

`LT_DATA_DIR` troca a pasta de dados (usado nos testes). A pasta do ProgramData fica com acesso só para Sistema e Administradores; Usuários leem apenas o token, a busca de impressoras e os logs.

## Primeira ativação

O agente nunca pede credenciais do Supabase: ele recebe uma **chave do agente** (UUID, uso único) gerada no WMS e chama a função `ativar-agent`, que devolve as credenciais. Elas são gravadas criptografadas.

- **Pelo aplicativo** (fase 2): o serviço sobe sem chave, fica em `aguardando_ativacao` e o aplicativo envia a chave pela interface local.
- **Pelo terminal**: dê dois cliques no `.exe` e cole a chave, ou use `--key=UUID`.
- **Trocar a chave de um agente já ativado**: `LogiTrackPrintAgent.exe --trocar-chave --key=UUID --json`, como administrador. O comando avisa o serviço, que passa a usar a chave nova.

## Comandos

```
LogiTrackPrintAgent.exe                         inicia o agente
LogiTrackPrintAgent.exe --key=UUID              ativa e inicia
LogiTrackPrintAgent.exe --trocar-chave --key=UUID [--json]
LogiTrackPrintAgent.exe --descobrir [--rede] [--json]
LogiTrackPrintAgent.exe --migrar [--de=PASTA] [--json]
LogiTrackPrintAgent.exe --status [--json]
LogiTrackPrintAgent.exe --reset
LogiTrackPrintAgent.exe --install-service | --uninstall-service
```

## Interface local (para o aplicativo)

HTTP em `127.0.0.1:17890` (`LT_API_PORTA` muda a porta). Todo pedido precisa do cabeçalho `X-LT-Token` com o conteúdo do arquivo `api-token`. Pedidos com cabeçalho `Origin` (páginas da internet) ou com `Host` diferente de `127.0.0.1`/`localhost` são recusados.

| Rota | O que faz |
| --- | --- |
| `GET /v1/status` | fase, agente, impressoras, últimas impressões, proxy |
| `POST /v1/ativar` `{ "chave": "UUID" }` | primeira ativação (recusada se já houver chave) |
| `POST /v1/impressoras/procurar` `{ "rede": true }` | busca impressoras; `rede` também procura a porta 9100 na rede local |
| `GET /v1/impressoras/descobertas` | resultado da última busca |
| `POST /v1/impressoras/teste` `{ "impressoraId": "UUID" }` | imprime a etiqueta de teste |
| `POST /v1/recarregar` | relê a configuração do disco (depois de `--trocar-chave`) |

Fases em `status.fase`: `aguardando_ativacao`, `iniciando`, `conectado`, `sem_conexao`, `desativado`, `erro`.

## Migração das versões 1.0.0 e 1.1.0

Na primeira execução sem configuração no ProgramData, o agente procura a configuração antiga na pasta do serviço `LogiTrackPrintAgent` registrado e na pasta do próprio `.exe`:

- `config.encrypted` (1.1.0): copiado e renomeado para `config.encrypted.migrado-1.2.0`;
- `.env` (1.0.0): copiado criptografado e **apagado**, porque guardava a senha em texto puro.

A cópia é conferida antes de qualquer arquivo antigo ser mexido. Em desenvolvimento, a migração só roda com `--de=PASTA`.

## Proxy corporativo

Ordem de escolha: `PROXY_URL` na configuração → variável `HTTPS_PROXY` → proxy do Windows para serviços (`netsh winhttp show proxy`). O proxy do navegador de cada usuário não vale para serviços; quem administra a rede pode copiá-lo com `netsh winhttp import proxy source=ie`. Sem proxy, nada muda.

## Desativação no WMS

Quando o agente é desativado no WMS, as funções do banco respondem `AGENT_NAO_AUTORIZADO`. O agente para de buscar a fila, mostra a fase `desativado` e confere de novo a cada 5 minutos.

## Desenvolvimento

```bash
npm ci
npm test                 # testes (node:test)
cp .env.exemplo .env     # opcional: credenciais de um agente de teste
npm start
```

Requer Node.js 22.

## Compilação

```bash
npm run build:win        # dist/LogiTrackPrintAgent.exe (Node 22, @yao-pkg/pkg)
npm run build:linux
```

O GitHub Actions (`.github/workflows/agente.yml`) roda os testes no Linux e no Windows (com DPAPI e Get-Printer reais), compila o `.exe` numa máquina Windows, confere que ele abre e publica o arquivo com o sha256 como artefato.

## Impressoras e linguagens

O agente imprime em **ZPL, EPL e TSPL**. Na busca de impressoras, a linguagem é sugerida pelo driver:

| Driver | Sugestão |
| --- | --- |
| ZDesigner / Zebra | ZPL |
| ZDesigner TLP 2844, LP 2844, GC420 (EPL) | EPL |
| TSC (TTP, TDP, TE200/TE300) | TSPL |
| Argox, Elgin e genéricos | o usuário confirma no cadastro |

## Funções do banco usadas

| Função | Uso |
| --- | --- |
| `ativar-agent` (Edge Function) | ativação por chave |
| `obter_config_impressao` | impressoras e templates |
| `buscar_jobs_pendentes` | reservar pedidos da fila |
| `obter_template_renderizado` | renderização no servidor (reserva) |
| `atualizar_status_job` / `atualizar_status_jobs_batch` | resultado da impressão |
| `registrar_heartbeat_agent` | sinal de vida e status das impressoras |

## Problemas comuns

| Sintoma | Causa provável | O que fazer |
| --- | --- | --- |
| Fase `sem_conexao` | sem internet, proxy ou firewall | conferir saída HTTPS 443 e o proxy do Windows |
| Fase `desativado` | agente desativado no WMS | reativar no WMS |
| "Porta 17890 ocupada" | já existe um agente rodando | usar o serviço já instalado |
| Impressora não aparece na busca | impressora de rede ligada só ao perfil do usuário | cadastrar pelo IP, porta 9100 |
| "Timeout na porta 9100" | impressora desligada ou IP errado | conferir IP e cabo de rede |
