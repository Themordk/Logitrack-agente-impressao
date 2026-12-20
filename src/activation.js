/**
 * LOGITRACK PRINT AGENT — Módulo de Ativação
 *
 * Gerencia o fluxo de ativação do agent via chave_api (Activation Token):
 *   1. Recebe a chave_api do usuário (via stdin ou parâmetro)
 *   2. Chama a Edge Function `ativar-agent` no Supabase
 *   3. Recebe as credenciais completas (URL, anon key, email, senha, agent_id)
 *   4. Salva tudo cifrado via config-store
 *
 * O cliente nunca precisa saber a URL do Supabase, a anon key,
 * nem criar credenciais manualmente.
 */

const https = require('https');
const os = require('os');
const { salvarConfig } = require('./config-store');

// URL da Edge Function de ativação
// Em produção, esta URL é fixa e embarcada no executável
const ACTIVATION_URL = 'https://dcpmykhxysvxnpgmlyli.supabase.co/functions/v1/ativar-agent';

// ============================================================
// ATIVAÇÃO PRINCIPAL
// ============================================================

/**
 * Ativa o agent usando a chave_api fornecida.
 *
 * @param {string} chaveApi - UUID da chave de ativação
 * @returns {Promise<{ success: boolean, agent?: Object, error?: string, code?: string }>}
 */
async function ativarAgent(chaveApi) {
  // 1. Validar formato
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuidRegex.test(chaveApi.trim())) {
    return {
      success: false,
      error: 'Formato de chave inválido. A chave deve ser um UUID (ex: a1b2c3d4-e5f6-7890-abcd-ef1234567890).',
      code: 'FORMATO_INVALIDO',
    };
  }

  // 2. Coletar informações da máquina
  const hostname = os.hostname();
  const ip = getIpLocal();

  // 3. Chamar Edge Function
  console.log('');
  console.log('  Conectando ao servidor LogiTrack...');

  let response;
  try {
    response = await chamarEdgeFunction(chaveApi.trim(), hostname, ip);
  } catch (err) {
    return {
      success: false,
      error: `Erro de conexão: ${err.message}. Verifique sua internet.`,
      code: 'NETWORK_ERROR',
    };
  }

  // 4. Tratar resposta
  if (!response.success) {
    return {
      success: false,
      error: response.error || 'Erro desconhecido na ativação.',
      code: response.code || 'ACTIVATION_ERROR',
    };
  }

  // 5. Salvar configuração cifrada
  const configData = {
    SUPABASE_URL: response.config.SUPABASE_URL,
    SUPABASE_ANON_KEY: response.config.SUPABASE_ANON_KEY,
    AGENT_ID: response.config.AGENT_ID,
    AGENT_EMAIL: response.config.AGENT_EMAIL,
    AGENT_PASSWORD: response.config.AGENT_PASSWORD,
    // Metadados extras (não sensíveis mas úteis)
    AGENT_NOME: response.agent?.nome || '',
    TENANT_ID: response.agent?.tenant_id || '',
    ARMAZEM_ID: response.agent?.armazem_id || '',
    ATIVADO_EM: new Date().toISOString(),
    ATIVADO_HOSTNAME: hostname,
    ATIVADO_IP: ip,
  };

  const saveResult = salvarConfig(configData);

  if (!saveResult.success) {
    return {
      success: false,
      error: `Ativação bem-sucedida, mas erro ao salvar configuração: ${saveResult.error}`,
      code: 'SAVE_ERROR',
    };
  }

  return {
    success: true,
    agent: response.agent,
    configPath: saveResult.path,
    configMethod: saveResult.method,
  };
}

// ============================================================
// CHAMADA À EDGE FUNCTION
// ============================================================

/**
 * Chama a Edge Function ativar-agent via HTTPS POST.
 * Não depende do Supabase client — usa https nativo para mínimas dependências.
 */
function chamarEdgeFunction(chaveApi, hostname, ip) {
  return new Promise((resolve, reject) => {
    const url = new URL(ACTIVATION_URL);
    const body = JSON.stringify({
      chave_api: chaveApi,
      hostname: hostname,
      ip: ip,
    });

    const options = {
      hostname: url.hostname,
      port: 443,
      path: url.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      },
      timeout: 30000,
    };

    const req = https.request(options, (res) => {
      let data = '';

      res.on('data', (chunk) => {
        data += chunk;
      });

      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          resolve(parsed);
        } catch (parseErr) {
          reject(new Error(`Resposta inválida do servidor (HTTP ${res.statusCode})`));
        }
      });
    });

    req.on('error', (err) => {
      reject(err);
    });

    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Timeout: servidor não respondeu em 30 segundos'));
    });

    req.write(body);
    req.end();
  });
}

// ============================================================
// LEITURA DE CHAVE VIA STDIN (modo interativo)
// ============================================================

/**
 * Solicita a chave_api ao usuário via terminal.
 * @returns {Promise<string>} A chave digitada
 */
function solicitarChaveApi() {
  return new Promise((resolve) => {
    const readline = require('readline');
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });

    console.log('');
    console.log('  ╔══════════════════════════════════════════════════════╗');
    console.log('  ║           LOGITRACK PRINT AGENT — ATIVAÇÃO           ║');
    console.log('  ╚══════════════════════════════════════════════════════╝');
    console.log('');
    console.log('  Este agent ainda não foi ativado.');
    console.log('  Solicite a chave de ativação ao administrador do LogiTrack.');
    console.log('  (Painel > Impressão > Agents > Gerar Chave)');
    console.log('');

    rl.question('  Chave de ativação: ', (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

// ============================================================
// UTILITÁRIOS
// ============================================================

/**
 * Obtém o IP local da máquina (primeira interface não-loopback IPv4).
 */
function getIpLocal() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return '127.0.0.1';
}

module.exports = {
  ativarAgent,
  solicitarChaveApi,
};
