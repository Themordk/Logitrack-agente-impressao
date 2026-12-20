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
 *   vão ao PowerShell por variável de ambiente, em base64, e voltam pela
 *   saída padrão;
 * - a gravação é atômica (arquivo temporário + rename) para não deixar
 *   configuração pela metade se o computador desligar no meio.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { executarSync } = require('./powershell');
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

function cifrarDpapi(texto) {
  const entrada = Buffer.from(texto, 'utf8').toString('base64');
  const saida = executarSync(SCRIPT_CIFRAR, { env: { LT_DADOS: entrada } });
  if (!/^[A-Za-z0-9+/=]+$/.test(saida)) {
    throw new Error('Resposta inesperada do DPAPI ao cifrar');
  }
  return saida;
}

function decifrarDpapi(base64Cifrado) {
  const saida = executarSync(SCRIPT_DECIFRAR, { env: { LT_DADOS: base64Cifrado.trim() } });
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
      return { success: false, path: ARQUIVO_CONFIG, method: 'DPAPI', error: err.message };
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
  // exportados para testes
  _ofuscar: ofuscar,
  _desofuscar: desofuscar,
  _dir: path.dirname(ARQUIVO_CONFIG),
};
