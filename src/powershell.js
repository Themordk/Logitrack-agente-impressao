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
        });
      }
    );
  });
}

module.exports = { executarSync, executar, POWERSHELL_EXE };
