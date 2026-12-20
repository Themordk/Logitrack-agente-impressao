/**
 * LOGITRACK PRINT AGENT — Cliente Supabase
 * 
 * Gerencia conexão com o Supabase:
 * - Autenticação via email/senha do agent
 * - Reconexão automática se sessão expirar
 * - Wrapper para chamadas RPC
 */

const { createClient } = require('@supabase/supabase-js');
const WebSocket = require('ws');
const { config } = require('./config');
const logger = require('./logger');

let supabase = null;
let isAuthenticated = false;

/**
 * Inicializa o cliente Supabase e autentica o agent.
 */
async function initSupabase() {
  supabase = createClient(config.supabaseUrl, config.supabaseAnonKey, {
    auth: {
      autoRefreshToken: true,
      persistSession: false,
    },
    realtime: {
      params: {
        eventsPerSecond: 10,
      },
      transport: WebSocket,
    },
    global: {
      headers: {},
    },
  });

  await authenticate();
  return supabase;
}

/**
 * Autentica o agent no Supabase via email/senha.
 */
async function authenticate() {
  try {
    logger.info('Autenticando no Supabase...');

    const { data, error } = await supabase.auth.signInWithPassword({
      email: config.agentEmail,
      password: config.agentPassword,
    });

    if (error) {
      throw new Error(`Falha na autenticação: ${error.message}`);
    }

    isAuthenticated = true;
    logger.info('Autenticado com sucesso no Supabase');

    // Listener para renovação de token
    supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'TOKEN_REFRESHED') {
        logger.debug('Token de autenticação renovado');
      } else if (event === 'SIGNED_OUT') {
        logger.warn('Sessão expirada — tentando reconectar...');
        isAuthenticated = false;
        setTimeout(() => authenticate(), 5000);
      }
    });

    return data;
  } catch (err) {
    isAuthenticated = false;
    logger.error(`Erro na autenticação: ${err.message}`);
    throw err;
  }
}

/**
 * Chama uma RPC do Supabase com retry automático em caso de erro de auth.
 */
async function callRpc(functionName, params = {}) {
  if (!supabase) {
    throw new Error('Supabase não inicializado. Chame initSupabase() primeiro.');
  }

  try {
    const { data, error } = await supabase.rpc(functionName, params);

    if (error) {
      // Se erro de autenticação, tenta reautenticar e repetir
      if (error.message?.includes('JWT') || error.code === 'PGRST301') {
        logger.warn(`Erro de autenticação na RPC ${functionName} — reautenticando...`);
        await authenticate();
        const retry = await supabase.rpc(functionName, params);
        if (retry.error) throw new Error(retry.error.message);
        return retry.data;
      }
      throw new Error(error.message);
    }

    return data;
  } catch (err) {
    logger.error(`Erro na RPC ${functionName}: ${err.message}`);
    throw err;
  }
}

/**
 * Retorna o cliente Supabase para uso direto (ex: Realtime).
 */
function getClient() {
  return supabase;
}

/**
 * Verifica se o agent está autenticado.
 */
function getIsAuthenticated() {
  return isAuthenticated;
}

module.exports = {
  initSupabase,
  authenticate,
  callRpc,
  getClient,
  getIsAuthenticated,
};
