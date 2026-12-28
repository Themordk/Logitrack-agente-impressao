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
const { salvarConfig, carregarConfig } = require('./config-store');
const proxy = require('./proxy');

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
  if (typeof chaveApi !== 'string' || !uuidRegex.test(chaveApi.trim())) {
    return {
      success: false,
      error: 'Formato de chave inválido. A chave deve ser um UUID (ex: a1b2c3d4-e5f6-7890-abcd-ef1234567890).',
      code: 'FORMATO_INVALIDO',
    };
  }

  // 2. Coletar informações da máquina
  const hostname = os.hostname();
  const ip = getIpLocal();

  // A troca de chave mantém o proxy definido manualmente, se houver
  const anterior = carregarConfig();
  const proxyAnterior = anterior.success && anterior.config ? anterior.config.PROXY_URL : undefined;

  // 3. Chamar Edge Function
  let response;
  try {
    response = await chamarEdgeFunction(chaveApi.trim(), hostname, ip, proxyAnterior);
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
  if (proxyAnterior) configData.PROXY_URL = proxyAnterior;

  const saveResult = salvarConfig(configData);

  if (!saveResult.success) {
    return {
      success: false,
      error: `Ativação bem-sucedida, mas erro ao salvar configuração: ${saveResult.error}`,
      detalhe: saveResult.error,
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
function chamarEdgeFunction(chaveApi, hostname, ip, proxyConfig) {
  return new Promise((resolve, reject) => {
    const url = new URL(ACTIVATION_URL);
    const agent = proxy.agenteHttps(proxy.resolverProxy({ proxyConfig }), url.hostname);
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
    if (agent) options.agent = agent;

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

// ============================================================
// MENSAGENS PARA O USUÁRIO (as mesmas do plano do instalador)
// ============================================================

const MENSAGENS = {
  FORMATO_INVALIDO: 'A chave tem 36 caracteres, com hífens. Copie de novo no WMS.',
  CHAVE_INVALIDA: 'Chave não encontrada. Confira se copiou a chave do agente certo.',
  CHAVE_JA_USADA: 'Esta chave já ativou outro computador. Gere uma nova chave no WMS.',
  CHAVE_EXPIRADA: 'Esta chave venceu. Gere uma nova chave no WMS.',
  AGENT_INATIVO: 'Este agente está desativado no WMS. Peça ao administrador para reativar.',
  NETWORK_ERROR: 'Sem conexão com o WMS. Verifique a internet deste computador.',
  SAVE_ERROR: 'A chave foi aceita, mas este computador não conseguiu gravar a configuração cifrada. Envie esta mensagem ao suporte; a mesma chave pode ser usada de novo.',
};

/**
 * Texto para o usuário. detalhe (opcional) entra no fim quando ajuda o
 * suporte a saber o que falhou, como na gravação da configuração.
 */
function mensagemAtivacao(codigo, padrao, detalhe) {
  const base = MENSAGENS[codigo] || padrao || 'Não foi possível ativar o agente. Tente de novo em instantes.';
  return detalhe && codigo === 'SAVE_ERROR' ? `${base} Detalhe: ${detalhe}` : base;
}

module.exports = {
  ativarAgent,
  solicitarChaveApi,
  mensagemAtivacao,
};
