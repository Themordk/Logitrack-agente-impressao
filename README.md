# LogiTrack Print Agent

Agent de impressão automatizada para o sistema WMS **CORE LogiTrack**.

Roda na rede local do cliente, conecta-se ao Supabase na nuvem, e envia etiquetas automaticamente para impressoras térmicas (Zebra, Argox, Elgin e compatíveis).

---

## Como funciona

```
  NUVEM (Supabase)                    REDE LOCAL DO CLIENTE
┌─────────────────┐                 ┌──────────────────────────┐
│  Coletor (PWA)  │── INSERT ──►    │   LOGITRACK PRINT AGENT  │
│  Painel (Web)   │  fila_impressao │                          │
└─────────────────┘                 │  1. Lê fila (Realtime)   │
                                    │  2. Renderiza ZPL/TSPL   │
                                    │  3. Envia para impressora │
                                    │  4. Reporta status        │
                                    └──────┬────────┬──────────┘
                                           │        │
                                      ┌────▼──┐ ┌──▼────┐
                                      │Zebra  │ │Argox  │
                                      │(Receb)│ │(Exped)│
                                      └───────┘ └───────┘
```

---

## Pré-requisitos

- **Node.js 18+** (apenas para desenvolvimento — o build gera executável autônomo)
- Impressora térmica conectada via **rede (porta 9100)** ou **USB**
- Acesso à internet (HTTPS porta 443)

---

## Instalação para desenvolvimento

```bash
# 1. Clonar o repositório
git clone <url-do-repo>
cd logitrack-print-agent

# 2. Instalar dependências
npm install

# 3. Configurar
cp .env.example .env
# Edite .env com as credenciais do cliente

# 4. Executar
npm start

# 5. Modo watch (reinicia ao salvar)
npm run dev
```

---

## Build (gerar executável)

```bash
# Windows (.exe)
npm run build:win

# Linux
npm run build:linux

# Ambos
npm run build:all
```

Os executáveis serão gerados em `dist/`.

---

## Instalação no cliente

### Windows

1. Copie `LogiTrackPrintAgent.exe` e `.env` para uma pasta
2. Execute `scripts/install-windows.bat` como Administrador
3. Edite `.env` com as credenciais
4. Execute o `.exe` para testar

### Linux

1. Copie `logitrack-print-agent` e `.env` para o servidor
2. Execute `sudo ./scripts/install-linux.sh`
3. Edite `/opt/logitrack-print-agent/.env`
4. `sudo systemctl start logitrack-print-agent`

---

## Configuração (.env)

| Variável | Descrição | Obrigatória |
|----------|-----------|:-----------:|
| `SUPABASE_URL` | URL do projeto Supabase | ✅ |
| `SUPABASE_ANON_KEY` | Chave anon do Supabase | ✅ |
| `AGENT_ID` | UUID do agent cadastrado no painel | ✅ |
| `AGENT_EMAIL` | Email do usuário do agent no Supabase Auth | ✅ |
| `AGENT_PASSWORD` | Senha do usuário do agent | ✅ |
| `POLLING_INTERVAL_MS` | Intervalo de polling (default: 2000) | |
| `HEARTBEAT_INTERVAL_MS` | Intervalo de heartbeat (default: 30000) | |
| `PRINTER_CHECK_INTERVAL_MS` | Verificação de impressoras (default: 60000) | |
| `JOBS_PER_CYCLE` | Jobs por ciclo de polling (default: 10) | |
| `LOG_LEVEL` | Nível de log: debug, info, warn, error (default: info) | |
| `LOG_DIR` | Diretório de logs (default: ./logs) | |

---

## Arquitetura

```
src/
├── index.js      → Ponto de entrada, lifecycle, retry
├── config.js     → Carrega e valida .env
├── logger.js     → Logging rotativo (winston)
├── supabase.js   → Cliente Supabase, auth, RPC wrapper
├── agent.js      → Classe principal: polling, heartbeat, realtime
├── printer.js    → Comunicação com impressoras (TCP/USB)
└── renderer.js   → Renderização de templates ZPL/TSPL
```

### Fluxo de execução

1. **Inicialização**: autentica no Supabase, carrega config (impressoras + templates)
2. **Polling** (a cada 2s): chama `buscar_jobs_pendentes()` — reserva jobs atomicamente
3. **Realtime** (instantâneo): recebe INSERT na `fila_impressao` e processa imediatamente
4. **Processamento**: renderiza template (ZPL) → envia para impressora (TCP/USB)
5. **Report**: chama `atualizar_status_jobs_batch()` com resultado
6. **Heartbeat** (a cada 30s): reporta status do agent e das impressoras

### Resiliência

- **Reconexão automática** se o Supabase desconectar
- **Retry com limite** (max 3 tentativas por job, 10 retries fatais)
- **Polling como fallback** se Realtime cair
- **Logging rotativo** com arquivo separado para erros
- **Graceful shutdown** via SIGINT/SIGTERM

---

## RPCs utilizadas

| RPC | Quem chama | Propósito |
|-----|------------|-----------|
| `obter_config_impressao` | Agent (init) | Carregar impressoras e templates |
| `buscar_jobs_pendentes` | Agent (polling) | Reservar jobs pendentes |
| `obter_template_renderizado` | Agent (fallback) | Renderizar template server-side |
| `atualizar_status_job` | Agent (report) | Reportar resultado de um job |
| `atualizar_status_jobs_batch` | Agent (report) | Reportar múltiplos resultados |
| `registrar_heartbeat_agent` | Agent (heartbeat) | Manter status ONLINE |

---

## Impressoras suportadas

| Marca | Modelos | Conexão | Linguagem |
|-------|---------|---------|-----------|
| **Zebra** | ZD220, ZD420, ZD621, GK420t, GC420t | Rede/USB | ZPL |
| **Argox** | OS-214plus, OS-2140, CP-2140 | Rede/USB | PPLA/ZPL |
| **Elgin** | L42, L42Pro, L42DT | Rede/USB | PPLA/ZPL |
| **Datamax** | E-Class, I-Class | Rede/USB | ZPL/DPL |
| **TSC** | TTP-244, TE200 | Rede/USB | TSPL/ZPL |
| **Qualquer** | Com suporte a porta 9100 | Rede | RAW |

---

## Logs

Os logs ficam no diretório `logs/` com rotação diária:

```
logs/
├── agent-2026-07-27.log        ← Todos os eventos
├── agent-error-2026-07-27.log  ← Apenas erros
```

Retenção padrão: 30 dias.

---

## Troubleshooting

| Problema | Causa provável | Solução |
|----------|----------------|---------|
| "Falha na autenticação" | Credenciais no .env incorretas | Verificar AGENT_EMAIL e AGENT_PASSWORD |
| "Agent não encontrado" | AGENT_ID inválido | Verificar UUID no painel > Impressão > Agents |
| "Timeout na porta 9100" | Impressora offline ou firewall | Verificar IP da impressora e regras de firewall |
| "Nenhuma impressora vinculada" | Agent sem impressoras | Cadastrar impressoras no painel e vincular ao agent |
| Agent fica OFFLINE no painel | Processo não está rodando | Verificar se o serviço está ativo |
