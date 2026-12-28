/**
 * LOGITRACK PRINT AGENT — Execução de scripts PowerShell
 *
 * Regra de segurança (A25): nenhum valor externo entra no texto do script.
 * O script é sempre um texto fixo; valores (caminhos, nomes, dados) chegam
 * por variáveis de ambiente ($env:LT_...). O script vai em -EncodedCommand
 * (UTF-16LE em base64), o que evita problemas de aspas e de acentos.
 *
 * Para trocar dados com o script sem depender da página de código do
 * console, entrada e saída usam base64 quando podem ter acentos.
 */

const { execFile, execFileSync } = require('child_process');
const { transmitirProcesso } = require('./processo');
const POWERSHELL_EXE = require('./powershell-path');

// Sem isto o PowerShell escreve a barra de progresso ("Preparando módulos
// para primeiro uso") em CLIXML na tela de quem chamou.
const PREFIXO = "$ProgressPreference = 'SilentlyContinue'\n";

function argumentos(script) {
  script = PREFIXO + script;
  return [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy', 'Bypass',
    '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64'),
  ];
}

function ambiente(env) {
  return env ? { ...process.env, ...env } : process.env;
}

/**
 * Executa um script e devolve a saída padrão (texto). Lança erro se falhar.
 */
function executarSync(script, { env, timeout = 15000 } = {}) {
  return execFileSync(POWERSHELL_EXE, argumentos(script), {
    env: ambiente(env),
    timeout,
    windowsHide: true,
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/**
 * Executa um script sem bloquear. Nunca rejeita: devolve { ok, stdout, stderr, erro }.
 */
function executar(script, { env, timeout = 20000 } = {}) {
  return new Promise((resolve) => {
    execFile(
      POWERSHELL_EXE,
      argumentos(script),
      { env: ambiente(env), timeout, windowsHide: true, maxBuffer: 10 * 1024 * 1024 },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          stdout: (stdout || '').toString().trim(),
          stderr: (stderr || '').toString().trim(),
          erro: err ? err.message : null,
          codigoErro: err ? (err.code || null) : null,
        });
      }
    );
  });
}

/**
 * Executa um script e entrega cada linha da saída assim que ela chega
 * (aoLinha), sem esperar o fim. Nunca rejeita: devolve
 * { ok, stderr, erro, codigoErro, tempoEsgotado } quando o processo termina.
 */
function transmitir(script, { env, timeout = 20000, aoLinha } = {}) {
  return transmitirProcesso(POWERSHELL_EXE, argumentos(script), { env, timeout, aoLinha });
}

/** Texto curto de uma falha do PowerShell (inclusive quando ele não existe). */
function descreverFalha(err, timeout) {
  if (!err) return 'erro desconhecido';
  const codigo = err.code || err.codigoErro;
  if (codigo === 'ENOENT') return 'o PowerShell não existe neste Windows';
  if (codigo === 'ETIMEDOUT' || err.killed || err.signal || err.tempoEsgotado) {
    return `o PowerShell não respondeu em ${Math.round((timeout || 15000) / 1000)} s`;
  }
  const stderr = (err.stderr || '').toString().trim();
  const linha = stderr.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0];
  return linha || err.message || err.erro || 'erro desconhecido';
}

module.exports = { executarSync, executar, transmitir, descreverFalha, POWERSHELL_EXE };
