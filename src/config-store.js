/**
 * LOGITRACK PRINT AGENT — Config Store (Armazenamento Seguro)
 *
 * Salva e carrega a configuração do agent de forma segura:
 * - Windows: criptografa via DPAPI (DataProtectionScope.LocalMachine)
 *   → só a própria máquina pode decifrar
 * - Linux: salva em arquivo com permissões 0600 (apenas root/owner)
 *
 * O arquivo `config.encrypted` substitui o .env manual.
 * É criado automaticamente durante a ativação por chave_api.
 *
 * NOTA: Todos os scripts .ps1 são escritos com BOM UTF-8 (\uFEFF)
 * para que o PowerShell leia corretamente caminhos com caracteres
 * acentuados (ex: C:\Users\TIÃO TRUCK CENTER\...).
 * Sem o BOM, PowerShell assume encoding ANSI e corrompe acentos.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync } = require('child_process');
const POWERSHELL_EXE = require('./powershell-path');

// BOM UTF-8: sinaliza ao PowerShell que o arquivo .ps1 é UTF-8
const UTF8_BOM = '\uFEFF';

// Diretório base: ao lado do executável (pkg) ou na raiz do projeto (dev)
const BASE_DIR = process.pkg
  ? path.dirname(process.execPath)
  : path.resolve(__dirname, '..');

const CONFIG_FILE = path.join(BASE_DIR, 'config.encrypted');
const CONFIG_FILE_PLAIN = path.join(BASE_DIR, 'config.json'); // fallback Linux

// ============================================================
// UTILITÁRIO: Escapar caminhos para uso em strings PowerShell
// Usa single-quoted strings do PowerShell, que são literais.
// O único escape necessário é ' → '' (duplicar aspas simples).
// NÃO duplicar backslashes — em single-quoted strings do PS,
// \\ é literal (dois backslashes), não escape.
// ============================================================
function psSafeString(s) {
  return s.replace(/'/g, "''");
}

// ============================================================
// SALVAR CONFIGURAÇÃO
// ============================================================

/**
 * Salva a configuração do agent de forma segura.
 * @param {Object} configData - Dados a salvar (SUPABASE_URL, ANON_KEY, etc.)
 * @returns {{ success: boolean, path: string, method: string, error?: string }}
 */
function salvarConfig(configData) {
  const jsonStr = JSON.stringify(configData, null, 2);

  if (os.platform() === 'win32') {
    return salvarDpapi(jsonStr);
  }
  return salvarLinux(jsonStr);
}

/**
 * Windows: criptografa com DPAPI (LocalMachine scope).
 * Apenas a máquina onde foi criado pode decifrar.
 */
function salvarDpapi(jsonStr) {
  // Estratégia: salvar JSON em arquivo temporário, PowerShell lê dele,
  // criptografa via DPAPI e grava o resultado. Evita problemas de escape
  // com caracteres especiais (!, @, #, $, %, &, *, aspas) no comando.
  const tempFile = path.join(os.tmpdir(), `logitrack-config-${Date.now()}.tmp`);

  try {
    // 1. Salvar JSON limpo em arquivo temporário
    fs.writeFileSync(tempFile, jsonStr, { encoding: 'utf8' });

    // 2. PowerShell lê do arquivo, criptografa e salva
    const psScript = `
Add-Type -AssemblyName System.Security
$json = [System.IO.File]::ReadAllText('${psSafeString(tempFile)}')
$bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
$encrypted = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::LocalMachine)
$base64 = [Convert]::ToBase64String($encrypted)
[System.IO.File]::WriteAllText('${psSafeString(CONFIG_FILE)}', $base64)
Write-Output 'OK'
`;

    const psFile = path.join(os.tmpdir(), `logitrack-dpapi-${Date.now()}.ps1`);
    // UTF8_BOM garante que PowerShell leia o arquivo como UTF-8
    // (sem BOM, PowerShell usa encoding ANSI e corrompe acentos nos caminhos)
    fs.writeFileSync(psFile, UTF8_BOM + psScript, { encoding: 'utf8' });

    const result = execSync(
      `"${POWERSHELL_EXE}" -NoProfile -ExecutionPolicy Bypass -File "${psFile}"`,
      { timeout: 15000, windowsHide: true, encoding: 'utf8' }
    ).trim();

    // Limpar arquivos temporários
    try { fs.unlinkSync(tempFile); } catch (_) {}
    try { fs.unlinkSync(psFile); } catch (_) {}

    if (result === 'OK') {
      return { success: true, path: CONFIG_FILE, method: 'DPAPI' };
    }
    return { success: false, path: CONFIG_FILE, method: 'DPAPI', error: result };
  } catch (err) {
    // Limpar temp em caso de erro
    try { fs.unlinkSync(tempFile); } catch (_) {}
    // Fallback: se DPAPI falhar, salvar com ofuscação simples
    return salvarFallback(jsonStr);
  }
}

/**
 * Linux: salva em arquivo com permissões restritas (0600).
 */
function salvarLinux(jsonStr) {
  try {
    // Buffer com ofuscação XOR simples (não é criptografia forte,
    // mas impede leitura casual — combinado com 0600 é suficiente)
    const encoded = ofuscar(jsonStr);
    fs.writeFileSync(CONFIG_FILE, encoded, { encoding: 'utf8', mode: 0o600 });
    return { success: true, path: CONFIG_FILE, method: 'file-permissions' };
  } catch (err) {
    return { success: false, path: CONFIG_FILE, method: 'file-permissions', error: err.message };
  }
}

/**
 * Fallback para Windows quando DPAPI não está disponível.
 * Usa ofuscação XOR — melhor que texto plano mas não é criptografia forte.
 */
function salvarFallback(jsonStr) {
  try {
    const encoded = ofuscar(jsonStr);
    fs.writeFileSync(CONFIG_FILE, encoded, { encoding: 'utf8' });
    return { success: true, path: CONFIG_FILE, method: 'obfuscation-fallback' };
  } catch (err) {
    return { success: false, path: CONFIG_FILE, method: 'obfuscation-fallback', error: err.message };
  }
}

// ============================================================
// CARREGAR CONFIGURAÇÃO
// ============================================================

/**
 * Carrega a configuração salva.
 * @returns {{ success: boolean, config?: Object, method: string, error?: string }}
 */
function carregarConfig() {
  if (!fs.existsSync(CONFIG_FILE)) {
    return { success: false, method: 'none', error: 'Arquivo de configuração não encontrado' };
  }

  if (os.platform() === 'win32') {
    return carregarDpapi();
  }
  return carregarLinux();
}

/**
 * Windows: decifra com DPAPI.
 */
function carregarDpapi() {
  try {
    const outFile = path.join(os.tmpdir(), `logitrack-dec-${Date.now()}.tmp`);

    const psScript = `
Add-Type -AssemblyName System.Security
$base64 = [System.IO.File]::ReadAllText('${psSafeString(CONFIG_FILE)}')
$encrypted = [Convert]::FromBase64String($base64)
$decrypted = [System.Security.Cryptography.ProtectedData]::Unprotect($encrypted, $null, [System.Security.Cryptography.DataProtectionScope]::LocalMachine)
$json = [System.Text.Encoding]::UTF8.GetString($decrypted)
[System.IO.File]::WriteAllText('${psSafeString(outFile)}', $json)
Write-Output 'OK'
`;

    const psFile = path.join(os.tmpdir(), `logitrack-dpapi-read-${Date.now()}.ps1`);
    // UTF8_BOM garante leitura correta de caminhos com acentos
    fs.writeFileSync(psFile, UTF8_BOM + psScript, { encoding: 'utf8' });

    const result = execSync(
      `"${POWERSHELL_EXE}" -NoProfile -ExecutionPolicy Bypass -File "${psFile}"`,
      { timeout: 15000, windowsHide: true, encoding: 'utf8' }
    ).trim();

    // Ler resultado do arquivo temporário
    const jsonStr = fs.readFileSync(outFile, { encoding: 'utf8' });

    // Limpar temporários
    try { fs.unlinkSync(psFile); } catch (_) {}
    try { fs.unlinkSync(outFile); } catch (_) {}

    const configData = JSON.parse(jsonStr);
    return { success: true, config: configData, method: 'DPAPI' };
  } catch (err) {
    // Tentar fallback (ofuscação)
    return carregarFallback();
  }
}

/**
 * Linux: lê arquivo com ofuscação XOR.
 */
function carregarLinux() {
  try {
    const encoded = fs.readFileSync(CONFIG_FILE, { encoding: 'utf8' });
    const jsonStr = desofuscar(encoded);
    const configData = JSON.parse(jsonStr);
    return { success: true, config: configData, method: 'file-permissions' };
  } catch (err) {
    return { success: false, method: 'file-permissions', error: err.message };
  }
}

/**
 * Fallback: tenta ler arquivo com ofuscação.
 */
function carregarFallback() {
  try {
    const encoded = fs.readFileSync(CONFIG_FILE, { encoding: 'utf8' });
    const jsonStr = desofuscar(encoded);
    const configData = JSON.parse(jsonStr);
    return { success: true, config: configData, method: 'obfuscation-fallback' };
  } catch (err) {
    return { success: false, method: 'obfuscation-fallback', error: err.message };
  }
}

// ============================================================
// OFUSCAÇÃO XOR (para Linux e fallback Windows)
// Nota: NÃO é criptografia forte — é proteção contra leitura casual.
// No Windows, DPAPI é o método primário.
// ============================================================

const XOR_KEY = 'L0g1Tr4ckPr1ntAg3nt!2026@S3cur3';

function ofuscar(texto) {
  const buf = Buffer.from(texto, 'utf8');
  const key = Buffer.from(XOR_KEY, 'utf8');
  const result = Buffer.alloc(buf.length);

  for (let i = 0; i < buf.length; i++) {
    result[i] = buf[i] ^ key[i % key.length];
  }

  return result.toString('base64');
}

function desofuscar(base64) {
  const buf = Buffer.from(base64, 'base64');
  const key = Buffer.from(XOR_KEY, 'utf8');
  const result = Buffer.alloc(buf.length);

  for (let i = 0; i < buf.length; i++) {
    result[i] = buf[i] ^ key[i % key.length];
  }

  return result.toString('utf8');
}

// ============================================================
// UTILITÁRIOS
// ============================================================

/**
 * Verifica se existe uma configuração salva.
 */
function existeConfig() {
  return fs.existsSync(CONFIG_FILE);
}

/**
 * Remove a configuração salva (para reset/reativação).
 */
function removerConfig() {
  if (fs.existsSync(CONFIG_FILE)) {
    fs.unlinkSync(CONFIG_FILE);
    return true;
  }
  return false;
}

/**
 * Retorna o caminho do arquivo de configuração.
 */
function getConfigPath() {
  return CONFIG_FILE;
}

module.exports = {
  salvarConfig,
  carregarConfig,
  existeConfig,
  removerConfig,
  getConfigPath,
};
