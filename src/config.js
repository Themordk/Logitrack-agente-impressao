/**
 * LOGITRACK PRINT AGENT — Configuração
 *
 * Carrega configuração do agent com a seguinte prioridade:
 *   1. config.encrypted (DPAPI/ofuscado) — gerado na ativação
 *   2. .env (backward compatibility — modo desenvolvimento)
 *   3. Nenhum → requer ativação via chave_api
 *
 * Todas as configs do sistema ficam centralizadas aqui.
 */

const path = require('path');
const dotenv = require('dotenv');
const { carregarConfig, existeConfig } = require('./config-store');

// Diretório base: ao lado do executável (pkg) ou raiz do projeto (dev)
const BASE_DIR = process.pkg
  ? path.dirname(process.execPath)
  : path.resolve(__dirname, '..');

// ============================================================
// ESTADO DA CONFIGURAÇÃO
// ============================================================

/**
 * Fonte da configuração carregada:
 * - 'encrypted' → config.encrypted (produção)
 * - 'dotenv'    → .env (desenvolvimento/legacy)
 * - 'none'      → não configurado (requer ativação)
 */
let configSource = 'none';

// ============================================================
// CARREGAR CONFIGURAÇÃO
// ============================================================

// Tentar carregar config cifrada primeiro
let loadedConfig = {};

if (existeConfig()) {
  const result = carregarConfig();
  if (result.success && result.config) {
    loadedConfig = result.config;
    configSource = 'encrypted';
  }
}

// Se não achou config cifrada, tentar .env (backward compatibility)
if (configSource === 'none') {
  const envPath = path.resolve(BASE_DIR, '.env');
  const dotenvResult = dotenv.config({ path: envPath });

  if (!dotenvResult.error && process.env.SUPABASE_URL) {
    configSource = 'dotenv';
  }
}

// ============================================================
// OBJETO DE CONFIGURAÇÃO
// ============================================================

const config = {
  // Supabase
  supabaseUrl: loadedConfig.SUPABASE_URL || process.env.SUPABASE_URL,
  supabaseAnonKey: loadedConfig.SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY,

  // Agent
  agentId: loadedConfig.AGENT_ID || process.env.AGENT_ID,
  agentEmail: loadedConfig.AGENT_EMAIL || process.env.AGENT_EMAIL,
  agentPassword: loadedConfig.AGENT_PASSWORD || process.env.AGENT_PASSWORD,

  // Metadados (disponíveis apenas com config cifrada)
  agentNome: loadedConfig.AGENT_NOME || '',
  tenantId: loadedConfig.TENANT_ID || '',
  armazemId: loadedConfig.ARMAZEM_ID || '',

  // Intervalos (config cifrada pode sobrescrever, ou usar .env, ou defaults)
  pollingIntervalMs: parseInt(
    loadedConfig.POLLING_INTERVAL_MS || process.env.POLLING_INTERVAL_MS || '2000',
    10
  ),
  heartbeatIntervalMs: parseInt(
    loadedConfig.HEARTBEAT_INTERVAL_MS || process.env.HEARTBEAT_INTERVAL_MS || '30000',
    10
  ),
  printerCheckIntervalMs: parseInt(
    loadedConfig.PRINTER_CHECK_INTERVAL_MS || process.env.PRINTER_CHECK_INTERVAL_MS || '60000',
    10
  ),

  // Jobs
  jobsPerCycle: parseInt(
    loadedConfig.JOBS_PER_CYCLE || process.env.JOBS_PER_CYCLE || '10',
    10
  ),

  // Logging
  logLevel: loadedConfig.LOG_LEVEL || process.env.LOG_LEVEL || 'info',
  logDir: loadedConfig.LOG_DIR || process.env.LOG_DIR || path.resolve(BASE_DIR, 'logs'),
  logMaxFiles: loadedConfig.LOG_MAX_FILES || process.env.LOG_MAX_FILES || '30d',

  // Versão
  version: '1.1.0',

  // Fonte da configuração (para exibir ao usuário)
  configSource: configSource,
};

// ============================================================
// VALIDAÇÃO
// ============================================================

/**
 * Valida que todas as configurações obrigatórias estão presentes.
 * Retorna lista de erros ou array vazio se tudo OK.
 */
function validateConfig() {
  const errors = [];
  const required = [
    ['supabaseUrl', 'SUPABASE_URL'],
    ['supabaseAnonKey', 'SUPABASE_ANON_KEY'],
    ['agentId', 'AGENT_ID'],
    ['agentEmail', 'AGENT_EMAIL'],
    ['agentPassword', 'AGENT_PASSWORD'],
  ];

  for (const [key, envName] of required) {
    if (!config[key]) {
      errors.push(`${envName} não configurado`);
    }
  }

  return errors;
}

/**
 * Verifica se o agent precisa de ativação (nenhuma config encontrada).
 */
function precisaAtivacao() {
  return configSource === 'none';
}

/**
 * Recarrega a configuração após ativação.
 * Chamada internamente após a chave_api ser validada e a config salva.
 */
function recarregarConfig() {
  const result = carregarConfig();
  if (result.success && result.config) {
    config.supabaseUrl = result.config.SUPABASE_URL;
    config.supabaseAnonKey = result.config.SUPABASE_ANON_KEY;
    config.agentId = result.config.AGENT_ID;
    config.agentEmail = result.config.AGENT_EMAIL;
    config.agentPassword = result.config.AGENT_PASSWORD;
    config.agentNome = result.config.AGENT_NOME || '';
    config.tenantId = result.config.TENANT_ID || '';
    config.armazemId = result.config.ARMAZEM_ID || '';
    config.configSource = 'encrypted';
    configSource = 'encrypted';
    return true;
  }
  return false;
}

module.exports = { config, validateConfig, precisaAtivacao, recarregarConfig };
