/**
 * LOGITRACK PRINT AGENT — Configuração
 *
 * Fontes, em ordem:
 *   1. config.encrypted na pasta de dados (gerado na ativação ou na migração)
 *   2. .env na raiz do projeto — SÓ em desenvolvimento (fora do executável)
 *   3. nenhuma → o agente fica aguardando ativação
 *
 * No executável, um .env ao lado do .exe (versão 1.0.0) não é mais lido
 * diretamente: a migração o converte para config.encrypted e o apaga.
 */

const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
const { carregarConfig, existeConfig } = require('./config-store');
const { PASTA_PROGRAMA, PASTA_LOGS } = require('./paths');
const { version } = require('../package.json');

let configSource = 'none';
let loadedConfig = {};

if (existeConfig()) {
  const result = carregarConfig();
  if (result.success && result.config) {
    loadedConfig = result.config;
    configSource = 'encrypted';
  }
}

if (configSource === 'none' && !process.pkg) {
  const envPath = path.resolve(PASTA_PROGRAMA, '.env');
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath });
    if (process.env.SUPABASE_URL) {
      configSource = 'dotenv';
    }
  }
}

function inteiro(valor, padrao) {
  const n = parseInt(valor, 10);
  return Number.isFinite(n) && n > 0 ? n : padrao;
}

const config = {
  // Supabase
  supabaseUrl: loadedConfig.SUPABASE_URL || process.env.SUPABASE_URL,
  supabaseAnonKey: loadedConfig.SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY,

  // Agente
  agentId: loadedConfig.AGENT_ID || process.env.AGENT_ID,
  agentEmail: loadedConfig.AGENT_EMAIL || process.env.AGENT_EMAIL,
  agentPassword: loadedConfig.AGENT_PASSWORD || process.env.AGENT_PASSWORD,

  // Metadados
  agentNome: loadedConfig.AGENT_NOME || '',
  tenantId: loadedConfig.TENANT_ID || '',
  armazemId: loadedConfig.ARMAZEM_ID || '',

  // Intervalos
  pollingIntervalMs: inteiro(loadedConfig.POLLING_INTERVAL_MS || process.env.POLLING_INTERVAL_MS, 2000),
  heartbeatIntervalMs: inteiro(loadedConfig.HEARTBEAT_INTERVAL_MS || process.env.HEARTBEAT_INTERVAL_MS, 30000),
  printerCheckIntervalMs: inteiro(loadedConfig.PRINTER_CHECK_INTERVAL_MS || process.env.PRINTER_CHECK_INTERVAL_MS, 60000),

  // Jobs
  jobsPerCycle: inteiro(loadedConfig.JOBS_PER_CYCLE || process.env.JOBS_PER_CYCLE, 10),

  // Proxy: PROXY_URL na configuração tem prioridade sobre o proxy do Windows
  proxyUrl: loadedConfig.PROXY_URL || process.env.LT_PROXY_URL || '',

  // Interface local usada pelo aplicativo (127.0.0.1)
  apiPorta: inteiro(process.env.LT_API_PORTA, 17890),

  // Logging
  logLevel: loadedConfig.LOG_LEVEL || process.env.LOG_LEVEL || 'info',
  logDir: process.env.LOG_DIR || PASTA_LOGS,
  logMaxFiles: loadedConfig.LOG_MAX_FILES || process.env.LOG_MAX_FILES || '30d',

  version,
  configSource,
};

const OBRIGATORIOS = [
  ['supabaseUrl', 'SUPABASE_URL'],
  ['supabaseAnonKey', 'SUPABASE_ANON_KEY'],
  ['agentId', 'AGENT_ID'],
  ['agentEmail', 'AGENT_EMAIL'],
  ['agentPassword', 'AGENT_PASSWORD'],
];

/**
 * Lista o que falta na configuração (vazio quando está tudo certo).
 */
function validateConfig() {
  return OBRIGATORIOS.filter(([chave]) => !config[chave]).map(([, nome]) => `${nome} não configurado`);
}

function precisaAtivacao() {
  return configSource === 'none';
}

/**
 * Relê a configuração do disco (depois da ativação, da troca de chave
 * ou de uma migração). Devolve true se encontrou uma configuração válida.
 */
function recarregarConfig() {
  const result = carregarConfig();
  if (!(result.success && result.config)) {
    return false;
  }
  const c = result.config;
  config.supabaseUrl = c.SUPABASE_URL;
  config.supabaseAnonKey = c.SUPABASE_ANON_KEY;
  config.agentId = c.AGENT_ID;
  config.agentEmail = c.AGENT_EMAIL;
  config.agentPassword = c.AGENT_PASSWORD;
  config.agentNome = c.AGENT_NOME || '';
  config.tenantId = c.TENANT_ID || '';
  config.armazemId = c.ARMAZEM_ID || '';
  config.proxyUrl = c.PROXY_URL || process.env.LT_PROXY_URL || '';
  config.configSource = 'encrypted';
  configSource = 'encrypted';
  return true;
}

module.exports = { config, validateConfig, precisaAtivacao, recarregarConfig };
