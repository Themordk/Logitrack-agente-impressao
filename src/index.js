/**
 * LOGITRACK PRINT AGENT — Ponto de Entrada
 *
 * Inicializa o agent e gerencia o ciclo de vida:
 * - Detecta se precisa ativação (primeiro uso)
 * - Suporta flags de linha de comando (--activate, --reset, --status)
 * - Valida configuração
 * - Inicia o agent
 * - Trata sinais de shutdown (SIGINT, SIGTERM)
 * - Reconnect automático em caso de erro fatal
 */

const { config, validateConfig, precisaAtivacao, recarregarConfig } = require('./config');
const logger = require('./logger');
const LogiTrackPrintAgent = require('./agent');
const { ativarAgent, solicitarChaveApi } = require('./activation');
const { existeConfig, removerConfig, getConfigPath } = require('./config-store');

// Intervalo de retry em caso de erro fatal (30 segundos)
const RETRY_INTERVAL_MS = 30000;
// Máximo de retries consecutivos antes de parar
const MAX_RETRIES = 10;

let agent = null;
let retryCount = 0;

// ============================================================
// FLAGS DE LINHA DE COMANDO
// ============================================================

const args = process.argv.slice(2);
const FLAG_ACTIVATE = args.includes('--activate') || args.includes('-a');
const FLAG_RESET = args.includes('--reset');
const FLAG_STATUS = args.includes('--status') || args.includes('-s');
const FLAG_INSTALL_SERVICE = args.includes('--install-service');
const FLAG_UNINSTALL_SERVICE = args.includes('--uninstall-service');
const FLAG_HELP = args.includes('--help') || args.includes('-h');

// Extrair chave_api do argumento --key=UUID
const keyArg = args.find((a) => a.startsWith('--key='));
const FLAG_KEY = keyArg ? keyArg.split('=')[1] : null;

// ============================================================
// FUNÇÃO PRINCIPAL
// ============================================================

async function main() {
  // Ajuda
  if (FLAG_HELP) {
    exibirAjuda();
    process.exit(0);
  }

  // Status
  if (FLAG_STATUS) {
    exibirStatus();
    process.exit(0);
  }

  // Reset (apagar configuração para reativar)
  if (FLAG_RESET) {
    await executarReset();
    process.exit(0);
  }

  // Instalar como serviço Windows
  if (FLAG_INSTALL_SERVICE) {
    await executarInstalacaoServico();
    process.exit(0);
  }

  // Desinstalar serviço Windows
  if (FLAG_UNINSTALL_SERVICE) {
    await executarDesinstalacaoServico();
    process.exit(0);
  }

  // Banner
  exibirBanner();

  // Verificar se precisa ativação
  if (precisaAtivacao() || FLAG_ACTIVATE) {
    const sucesso = await executarAtivacao();
    if (!sucesso) {
      process.exit(1);
    }
    // Recarregar config após ativação
    recarregarConfig();
  }

  // Validar configuração
  const errors = validateConfig();
  if (errors.length > 0) {
    console.error('');
    console.error('  ❌ Erro de configuração:');
    console.error('');
    for (const err of errors) {
      console.error(`     • ${err}`);
    }
    console.error('');

    if (config.configSource === 'dotenv') {
      console.error('  Verifique o arquivo .env e tente novamente.');
    } else {
      console.error('  Execute com --reset para reativar o agent.');
    }
    console.error('');
    process.exit(1);
  }

  // Exibir fonte da configuração
  if (config.configSource === 'encrypted') {
    console.log(`  Config: ${getConfigPath()} (cifrada)`);
  } else if (config.configSource === 'dotenv') {
    console.log('  Config: .env (modo desenvolvimento)');
  }
  console.log('');

  // Iniciar agent
  await iniciarAgent();
}

// ============================================================
// ATIVAÇÃO
// ============================================================

async function executarAtivacao() {
  let chaveApi = FLAG_KEY;

  // Se não recebeu via flag, solicitar interativamente
  if (!chaveApi) {
    chaveApi = await solicitarChaveApi();
  }

  if (!chaveApi) {
    console.error('');
    console.error('  ❌ Nenhuma chave de ativação fornecida.');
    console.error('');
    return false;
  }

  const resultado = await ativarAgent(chaveApi);

  if (resultado.success) {
    console.log('');
    console.log('  ╔══════════════════════════════════════════════════════╗');
    console.log('  ║              ✅ AGENT ATIVADO COM SUCESSO            ║');
    console.log('  ╚══════════════════════════════════════════════════════╝');
    console.log('');
    console.log(`  Agent: ${resultado.agent?.nome || 'N/A'}`);
    console.log(`  ID: ${resultado.agent?.id || 'N/A'}`);
    console.log(`  Impressoras: ${resultado.agent?.impressoras?.length || 0}`);
    console.log(`  Config salva em: ${resultado.configPath}`);
    console.log(`  Método: ${resultado.configMethod}`);
    console.log('');

    if (resultado.agent?.impressoras?.length > 0) {
      console.log('  Impressoras vinculadas:');
      for (const imp of resultado.agent.impressoras) {
        console.log(`    📠 ${imp.nome} (${imp.codigo}) — ${imp.tipo_conexao} — ${imp.linguagem}`);
      }
      console.log('');
    }

    return true;
  } else {
    console.error('');
    console.error('  ❌ Falha na ativação:');
    console.error(`     ${resultado.error}`);
    console.error('');

    // Dicas por código de erro
    const dicas = {
      FORMATO_INVALIDO: '  Verifique se a chave está completa (formato UUID).',
      CHAVE_INVALIDA: '  Verifique se digitou a chave corretamente.',
      CHAVE_JA_USADA: '  Solicite uma nova chave ao administrador (Painel > Impressão > Agents > Regenerar).',
      CHAVE_EXPIRADA: '  A chave expirou. Solicite uma nova ao administrador.',
      AGENT_INATIVO: '  O agent foi desativado. Contate o administrador.',
      NETWORK_ERROR: '  Verifique sua conexão com a internet (precisa acessar HTTPS porta 443).',
    };

    if (dicas[resultado.code]) {
      console.error(dicas[resultado.code]);
      console.error('');
    }

    return false;
  }
}

// ============================================================
// RESET
// ============================================================

async function executarReset() {
  console.log('');
  console.log('  Removendo configuração do agent...');

  if (existeConfig()) {
    removerConfig();
    console.log('  ✅ Configuração removida com sucesso.');
    console.log('  Execute o agent novamente para reativar com uma nova chave.');
  } else {
    console.log('  ℹ️  Nenhuma configuração encontrada para remover.');
  }
  console.log('');
}

// ============================================================
// SERVIÇO WINDOWS
// ============================================================

async function executarInstalacaoServico() {
  try {
    const { instalarServico } = require('./service-install');
    await instalarServico();
  } catch (err) {
    console.error(`  ❌ Erro ao instalar serviço: ${err.message}`);
    process.exit(1);
  }
}

async function executarDesinstalacaoServico() {
  try {
    const { desinstalarServico } = require('./service-install');
    await desinstalarServico();
  } catch (err) {
    console.error(`  ❌ Erro ao desinstalar serviço: ${err.message}`);
    process.exit(1);
  }
}

// ============================================================
// INICIALIZAÇÃO DO AGENT
// ============================================================

async function iniciarAgent() {
  try {
    agent = new LogiTrackPrintAgent();
    await agent.iniciar();
    retryCount = 0;
  } catch (err) {
    retryCount++;
    logger.error(`Erro ao iniciar o agent (tentativa ${retryCount}/${MAX_RETRIES}): ${err.message}`);

    if (retryCount >= MAX_RETRIES) {
      logger.error(`Máximo de tentativas (${MAX_RETRIES}) atingido. Encerrando.`);
      logger.error('Verifique: conexão com internet, status do Supabase, config do agent.');
      process.exit(1);
    }

    logger.info(`Tentando novamente em ${RETRY_INTERVAL_MS / 1000} segundos...`);
    setTimeout(() => iniciarAgent(), RETRY_INTERVAL_MS);
  }
}

// ============================================================
// SHUTDOWN GRACIOSO
// ============================================================

async function shutdown(signal) {
  logger.info(`Sinal ${signal} recebido — encerrando...`);

  if (agent) {
    try {
      await agent.parar();
    } catch (err) {
      logger.error(`Erro ao parar o agent: ${err.message}`);
    }
  }

  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

process.on('uncaughtException', (err) => {
  logger.error(`Erro não capturado: ${err.message}`);
  logger.error(err.stack);

  if (agent) {
    agent.parar().catch(() => {});
  }

  retryCount++;
  if (retryCount < MAX_RETRIES) {
    logger.info(`Reiniciando em ${RETRY_INTERVAL_MS / 1000} segundos...`);
    setTimeout(() => iniciarAgent(), RETRY_INTERVAL_MS);
  } else {
    logger.error('Máximo de retries atingido após erro fatal. Encerrando.');
    process.exit(1);
  }
});

process.on('unhandledRejection', (reason) => {
  logger.error(`Promise rejeitada não tratada: ${reason}`);
});

// ============================================================
// EXIBIÇÃO
// ============================================================

function exibirBanner() {
  console.log('');
  console.log('  ╔══════════════════════════════════════════════════════╗');
  console.log(`  ║       LOGITRACK PRINT AGENT v${config.version}               ║`);
  console.log('  ║         Sistema de Impressão Automatizada            ║');
  console.log('  ╚══════════════════════════════════════════════════════╝');
  console.log('');
}

function exibirStatus() {
  console.log('');
  console.log('  LOGITRACK PRINT AGENT — Status');
  console.log('  ─────────────────────────────────');

  if (existeConfig()) {
    const { carregarConfig } = require('./config-store');
    const result = carregarConfig();
    if (result.success) {
      console.log(`  Estado: ✅ Ativado`);
      console.log(`  Agent: ${result.config.AGENT_NOME || result.config.AGENT_ID}`);
      console.log(`  Ativado em: ${result.config.ATIVADO_EM || 'N/A'}`);
      console.log(`  Hostname: ${result.config.ATIVADO_HOSTNAME || 'N/A'}`);
      console.log(`  Config: ${getConfigPath()}`);
      console.log(`  Método: ${result.method}`);
    } else {
      console.log(`  Estado: ⚠️  Config existe mas não pode ser lida`);
      console.log(`  Erro: ${result.error}`);
    }
  } else {
    console.log('  Estado: ❌ Não ativado');
    console.log('  Execute o agent para iniciar a ativação.');
  }
  console.log('');
}

function exibirAjuda() {
  console.log('');
  console.log('  LOGITRACK PRINT AGENT');
  console.log('  ─────────────────────');
  console.log('');
  console.log('  Uso: LogiTrackPrintAgent.exe [opções]');
  console.log('');
  console.log('  Opções:');
  console.log('    --activate, -a          Forçar ativação (mesmo se já ativado)');
  console.log('    --key=UUID              Ativar com chave específica (sem prompt)');
  console.log('    --reset                 Remover configuração (para reativar)');
  console.log('    --status, -s            Exibir status da configuração');
  console.log('    --install-service       Instalar como serviço Windows');
  console.log('    --uninstall-service     Remover serviço Windows');
  console.log('    --help, -h              Exibir esta ajuda');
  console.log('');
  console.log('  Primeiro uso:');
  console.log('    1. Execute o .exe sem argumentos');
  console.log('    2. Cole a chave de ativação fornecida pelo administrador');
  console.log('    3. O agent será configurado automaticamente');
  console.log('');
  console.log('  Ou ativação silenciosa (para scripts):');
  console.log('    LogiTrackPrintAgent.exe --key=a1b2c3d4-e5f6-7890-abcd-ef1234567890');
  console.log('');
}

// Iniciar
main().catch((err) => {
  console.error(`Erro fatal: ${err.message}`);
  process.exit(1);
});
