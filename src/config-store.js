/**
 * LOGITRACK PRINT AGENT — Config Store (Armazenamento Seguro)
 *
 * Salva e carrega a configuração do agente:
 * - Windows: criptografa via DPAPI (escopo LocalMachine) — só este
 *   computador consegue decifrar.
 * - Linux: arquivo com permissão 0600 e ofuscação simples.
 *
 * Desde a 1.2.0:
 * - o arquivo fica na pasta de dados (ProgramData), não ao lado do .exe;
 * - as credenciais nunca passam por arquivo temporário em texto puro:
 *   vão ao lt-ajudante.exe pela entrada padrão (ou, na reserva, ao
 *   PowerShell por variável de ambiente), em base64, e voltam pela saída
 *   padrão;
 * - a gravação é atômica (arquivo temporário + rename) para não deixar
 *   configuração pela metade se o computador desligar no meio.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const powershell = require('./powershell');
const ajudante = require('./ajudante');
const { ARQUIVO_CONFIG, garantirPastas } = require('./paths');

// ============================================================
// DPAPI (Windows)
// ============================================================

const SCRIPT_CIFRAR = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$dados = [Convert]::FromBase64String($env:LT_DADOS)
$cifrado = [System.Security.Cryptography.ProtectedData]::Protect($dados, $null, [System.Security.Cryptography.DataProtectionScope]::LocalMachine)
[Console]::Out.Write([Convert]::ToBase64String($cifrado))
`;

const SCRIPT_DECIFRAR = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$cifrado = [Convert]::FromBase64String($env:LT_DADOS)
$dados = [System.Security.Cryptography.ProtectedData]::Unprotect($cifrado, $null, [System.Security.Cryptography.DataProtectionScope]::LocalMachine)
[Console]::Out.Write([Convert]::ToBase64String($dados))
`;

const TEMPO_DPAPI = 30000;
let ultimoCaminho = null; // por onde passou a última cifra (diagnóstico)

/**
 * Chama o DPAPI: primeiro pelo lt-ajudante.exe (1.2.2, sem PowerShell);
 * se ele faltar ou falhar, pelo PowerShell, com uma segunda tentativa
 * quando o PowerShell existe mas falhou (máquina lenta no primeiro uso).
 * O erro final diz o que deu errado em cada caminho.
 */
function chamarDpapi(acao, entradaBase64) {
  const falhas = [];
  if (ajudante.disponivel()) {
    try {
      const r = ajudante.executarSync([acao], { entrada: entradaBase64, timeout: TEMPO_DPAPI });
      ultimoCaminho = ajudante.NOME;
      return r;
    } catch (err) {
      falhas.push(`${ajudante.NOME}: ${err.message}`);
    }
  } else if (os.platform() === 'win32') {
    falhas.push(`${ajudante.NOME} não encontrado`);
  }

  const script = acao === 'dpapi-cifrar' ? SCRIPT_CIFRAR : SCRIPT_DECIFRAR;
  let ultimo;
  for (let tentativa = 0; tentativa < 2; tentativa++) {
    try {
      const r = powershell.executarSync(script, { env: { LT_DADOS: entradaBase64 }, timeout: TEMPO_DPAPI });
      ultimoCaminho = 'PowerShell';
      return r;
    } catch (err) {
      ultimo = err;
      if (err.code === 'ENOENT') break;
    }
  }
  falhas.push(`PowerShell: ${powershell.descreverFalha(ultimo, TEMPO_DPAPI)}`);
  throw new Error(falhas.join('; '));
}

function cifrarDpapi(texto) {
  const entrada = Buffer.from(texto, 'utf8').toString('base64');
  const saida = chamarDpapi('dpapi-cifrar', entrada);
  if (!/^[A-Za-z0-9+/=]+$/.test(saida)) {
    throw new Error('Resposta inesperada do DPAPI ao cifrar');
  }
  return saida;
}

function decifrarDpapi(base64Cifrado) {
  const saida = chamarDpapi('dpapi-decifrar', base64Cifrado.trim());
  return Buffer.from(saida, 'base64').toString('utf8');
}

// ============================================================
// OFUSCAÇÃO XOR (Linux e reserva no Windows)
// Não é criptografia forte: só impede leitura casual. No Windows, o DPAPI é
// o método principal; esta reserva existe para ler arquivos antigos.
// ============================================================

const XOR_KEY = 'L0g1Tr4ckPr1ntAg3nt!2026@S3cur3';

function xor(buffer) {
  const chave = Buffer.from(XOR_KEY, 'utf8');
  const resultado = Buffer.alloc(buffer.length);
  for (let i = 0; i < buffer.length; i++) {
    resultado[i] = buffer[i] ^ chave[i % chave.length];
  }
  return resultado;
}

function ofuscar(texto) {
  return xor(Buffer.from(texto, 'utf8')).toString('base64');
}

function desofuscar(base64) {
  return xor(Buffer.from(base64, 'base64')).toString('utf8');
}

// ============================================================
// GRAVAÇÃO ATÔMICA
// ============================================================

function gravarAtomico(arquivo, conteudo) {
  const temporario = `${arquivo}.${process.pid}.tmp`;
  fs.writeFileSync(temporario, conteudo, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temporario, arquivo);
}

// ============================================================
// API PÚBLICA
// ============================================================

/**
 * Salva a configuração do agente de forma segura.
 * @param {Object} configData
 * @returns {{ success: boolean, path: string, method: string, error?: string }}
 */
function salvarConfig(configData) {
  const json = JSON.stringify(configData, null, 2);

  try {
    garantirPastas();
  } catch (err) {
    return { success: false, path: ARQUIVO_CONFIG, method: 'none', error: `Não foi possível criar a pasta de dados: ${err.message}` };
  }

  if (os.platform() === 'win32') {
    try {
      gravarAtomico(ARQUIVO_CONFIG, cifrarDpapi(json));
      return { success: true, path: ARQUIVO_CONFIG, method: 'DPAPI' };
    } catch (err) {
      return { success: false, path: ARQUIVO_CONFIG, method: 'DPAPI', error: `Não foi possível cifrar a configuração (${err.message})` };
    }
  }

  try {
    gravarAtomico(ARQUIVO_CONFIG, ofuscar(json));
    return { success: true, path: ARQUIVO_CONFIG, method: 'file-permissions' };
  } catch (err) {
    return { success: false, path: ARQUIVO_CONFIG, method: 'file-permissions', error: err.message };
  }
}

/**
 * Lê e decifra um arquivo de configuração em qualquer caminho.
 * Usado também pela migração das versões 1.0.0 e 1.1.0.
 * @returns {{ success: boolean, config?: Object, method: string, error?: string }}
 */
function carregarConfigDe(arquivo) {
  if (!fs.existsSync(arquivo)) {
    return { success: false, method: 'none', error: 'Arquivo de configuração não encontrado' };
  }

  const conteudo = fs.readFileSync(arquivo, { encoding: 'utf8' });

  if (os.platform() === 'win32') {
    try {
      return { success: true, config: JSON.parse(decifrarDpapi(conteudo)), method: 'DPAPI' };
    } catch (_) {
      // Pode ser um arquivo gravado pela reserva XOR da 1.1.0
    }
  }

  try {
    return { success: true, config: JSON.parse(desofuscar(conteudo)), method: os.platform() === 'win32' ? 'obfuscation-fallback' : 'file-permissions' };
  } catch (err) {
    return { success: false, method: 'unknown', error: `Configuração ilegível: ${err.message}` };
  }
}

function carregarConfig() {
  return carregarConfigDe(ARQUIVO_CONFIG);
}

function existeConfig() {
  return fs.existsSync(ARQUIVO_CONFIG);
}

function removerConfig() {
  if (fs.existsSync(ARQUIVO_CONFIG)) {
    fs.unlinkSync(ARQUIVO_CONFIG);
    return true;
  }
  return false;
}

/**
 * Diagnóstico (--testar-cifra): cifra e decifra um texto de teste como a
 * ativação faria, sem tocar na configuração gravada.
 * @returns {{ ok: boolean, caminho?: string, mensagem?: string }}
 */
function testarCifra() {
  if (os.platform() !== 'win32') return { ok: true, caminho: 'file-permissions' };
  const texto = `teste-${Date.now()}-ção`;
  try {
    const cifrado = cifrarDpapi(texto);
    const caminhoCifra = ultimoCaminho;
    if (decifrarDpapi(cifrado) !== texto) return { ok: false, mensagem: 'o texto decifrado não bate com o original' };
    return { ok: true, caminho: caminhoCifra };
  } catch (err) {
    return { ok: false, mensagem: err.message };
  }
}

function getConfigPath() {
  return ARQUIVO_CONFIG;
}

module.exports = {
  salvarConfig,
  carregarConfig,
  carregarConfigDe,
  existeConfig,
  removerConfig,
  getConfigPath,
  testarCifra,
  // exportados para testes
  _ofuscar: ofuscar,
  _desofuscar: desofuscar,
  _dir: path.dirname(ARQUIVO_CONFIG),
};
