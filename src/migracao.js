/**
 * LOGITRACK PRINT AGENT — Migração das versões 1.0.0 e 1.1.0
 *
 * As versões anteriores guardavam a configuração ao lado do .exe:
 *   - 1.1.0: config.encrypted (DPAPI)
 *   - 1.0.0: .env, com a senha do agente em texto puro
 *
 * Na primeira execução da 1.2.0 sem configuração na pasta de dados, este
 * módulo procura a configuração antiga, grava uma cópia criptografada na
 * pasta nova, confere que ela pode ser lida e, só então, apaga o .env.
 * O config.encrypted antigo fica onde está: o instalador remove a pasta
 * antiga quando trocar o serviço (fase 2).
 *
 * Este módulo NÃO pode depender de config.js nem de logger.js, porque roda
 * antes deles serem carregados. Ele devolve um relatório que o chamador
 * registra no log.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const dotenv = require('dotenv');
const { salvarConfig, carregarConfig, carregarConfigDe, existeConfig } = require('./config-store');
const { PASTA_PROGRAMA, PASTA_DADOS } = require('./paths');

const NOME_SERVICO = 'LogiTrackPrintAgent';

// Chaves aceitas de um .env da versão 1.0.0
const CHAVES_ENV = [
  'SUPABASE_URL', 'SUPABASE_ANON_KEY', 'AGENT_ID', 'AGENT_EMAIL', 'AGENT_PASSWORD',
  'POLLING_INTERVAL_MS', 'HEARTBEAT_INTERVAL_MS', 'PRINTER_CHECK_INTERVAL_MS',
  'JOBS_PER_CYCLE', 'LOG_LEVEL', 'LOG_MAX_FILES',
];
const OBRIGATORIAS = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'AGENT_ID', 'AGENT_EMAIL', 'AGENT_PASSWORD'];

/**
 * Pasta do executável registrado no serviço LogiTrackPrintAgent (NSSM),
 * lida do registro do Windows. Devolve null se não houver serviço.
 */
function pastaDoServicoRegistrado() {
  if (os.platform() !== 'win32') return null;

  const consultas = [
    [`HKLM\\SYSTEM\\CurrentControlSet\\Services\\${NOME_SERVICO}\\Parameters`, 'Application'],
    [`HKLM\\SYSTEM\\CurrentControlSet\\Services\\${NOME_SERVICO}`, 'ImagePath'],
  ];

  for (const [chave, valor] of consultas) {
    try {
      const saida = execFileSync('reg', ['query', chave, '/v', valor], { encoding: 'utf8', windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
      const caminho = extrairCaminhoDoRegistro(saida, valor);
      if (caminho && !/nssm\.exe$/i.test(caminho)) {
        return path.dirname(caminho);
      }
    } catch (_) {
      // serviço ou valor inexistente
    }
  }
  return null;
}

/**
 * Extrai o caminho de uma linha do "reg query", por exemplo:
 *   "    Application    REG_EXPAND_SZ    C:\LogiTrack\LogiTrackPrintAgent.exe"
 */
function extrairCaminhoDoRegistro(saida, valor) {
  const linha = saida.split(/\r?\n/).find((l) => l.trim().toLowerCase().startsWith(valor.toLowerCase()));
  if (!linha) return null;
  const partes = linha.trim().split(/\s{2,}|\t+/);
  let caminho = partes.slice(2).join(' ').trim();
  if (caminho.startsWith('"')) {
    caminho = caminho.slice(1, caminho.indexOf('"', 1));
  }
  return caminho || null;
}

function pastasCandidatas(pastaExtra) {
  // Fora do executável (desenvolvimento), só migra de uma pasta indicada,
  // para nunca apagar o .env de quem está programando.
  const automaticas = process.pkg ? [pastaDoServicoRegistrado(), PASTA_PROGRAMA] : [];
  const lista = [pastaExtra, ...automaticas]
    .filter(Boolean)
    .map((p) => path.resolve(p));
  const dados = path.resolve(PASTA_DADOS);
  return [...new Set(lista)].filter((p) => p !== dados);
}

function lerDotEnv(arquivo) {
  const parsed = dotenv.parse(fs.readFileSync(arquivo, 'utf8'));
  const dados = {};
  for (const chave of CHAVES_ENV) {
    if (parsed[chave]) dados[chave] = parsed[chave];
  }
  return OBRIGATORIAS.every((c) => dados[c]) ? dados : null;
}

/**
 * Sobrescreve o conteúdo antes de apagar, para a senha não ficar
 * recuperável no disco com facilidade.
 */
function apagarComSeguranca(arquivo) {
  try {
    const tamanho = fs.statSync(arquivo).size;
    fs.writeFileSync(arquivo, crypto.randomBytes(Math.max(tamanho, 64)));
  } catch (_) {
    // segue para o unlink
  }
  fs.unlinkSync(arquivo);
}

/**
 * Executa a migração se ainda não houver configuração na pasta de dados.
 * @param {{ pastaOrigem?: string }} opcoes
 * @returns {{ migrado: boolean, motivo?: string, origem?: string, pasta?: string, agentId?: string, envApagado?: boolean, erro?: string }}
 */
function migrarSeNecessario({ pastaOrigem } = {}) {
  if (existeConfig()) {
    return { migrado: false, motivo: 'ja_configurado' };
  }

  for (const pasta of pastasCandidatas(pastaOrigem)) {
    const arquivoCifrado = path.join(pasta, 'config.encrypted');
    const arquivoEnv = path.join(pasta, '.env');
    let dados = null;
    let origem = null;

    if (fs.existsSync(arquivoCifrado)) {
      const lido = carregarConfigDe(arquivoCifrado);
      if (lido.success && lido.config && lido.config.AGENT_ID) {
        dados = lido.config;
        origem = 'config.encrypted';
      }
    }

    if (!dados && fs.existsSync(arquivoEnv)) {
      try {
        dados = lerDotEnv(arquivoEnv);
        if (dados) origem = '.env';
      } catch (_) {
        dados = null;
      }
    }

    if (!dados) continue;

    const novo = { ...dados, MIGRADO_DE: pasta, MIGRADO_EM: new Date().toISOString() };
    const gravado = salvarConfig(novo);
    if (!gravado.success) {
      return { migrado: false, motivo: 'falha_ao_gravar', pasta, origem, erro: gravado.error };
    }

    const conferido = carregarConfig();
    if (!(conferido.success && conferido.config && conferido.config.AGENT_ID === dados.AGENT_ID)) {
      return { migrado: false, motivo: 'falha_na_conferencia', pasta, origem, erro: conferido.error || 'AGENT_ID diferente após gravar' };
    }

    let envApagado = false;
    if (fs.existsSync(arquivoEnv)) {
      try {
        apagarComSeguranca(arquivoEnv);
        envApagado = true;
      } catch (_) {
        envApagado = false;
      }
    }

    // Renomeia o config.encrypted antigo: evita que ele seja importado de
    // novo depois de um --reset e que o serviço antigo, se ainda existir,
    // volte a rodar com a mesma chave ao lado do novo.
    let antigoRenomeado = false;
    if (fs.existsSync(arquivoCifrado)) {
      try {
        fs.renameSync(arquivoCifrado, `${arquivoCifrado}.migrado-1.2.0`);
        antigoRenomeado = true;
      } catch (_) {
        antigoRenomeado = false;
      }
    }

    return { migrado: true, origem, pasta, agentId: dados.AGENT_ID, envApagado, antigoRenomeado };
  }

  return { migrado: false, motivo: 'nada_encontrado' };
}

module.exports = {
  migrarSeNecessario,
  // exportados para testes
  _extrairCaminhoDoRegistro: extrairCaminhoDoRegistro,
  _lerDotEnv: lerDotEnv,
};
