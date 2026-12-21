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

const { execFile, execFileSync, spawn } = require('child_process');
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

/**
 * Executa um script e entrega cada linha da saída assim que ela chega
 * (aoLinha), sem esperar o fim. Nunca rejeita: devolve
 * { ok, stderr, erro, tempoEsgotado } quando o processo termina.
 */
function transmitir(script, { env, timeout = 20000, aoLinha } = {}) {
  return new Promise((resolve) => {
    let resto = '';
    let stderr = '';
    let tempoEsgotado = false;
    let terminou = false;
    const filho = spawn(POWERSHELL_EXE, argumentos(script), {
      env: ambiente(env), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const linha = (texto) => {
      const t = texto.replace(/\r$/, '').trim();
      if (t && aoLinha) {
        try { aoLinha(t); } catch { /* quem chamou trata */ }
      }
    };
    filho.stdout.setEncoding('utf8');
    filho.stdout.on('data', (pedaco) => {
      resto += pedaco;
      let i;
      while ((i = resto.indexOf('\n')) >= 0) {
        linha(resto.slice(0, i));
        resto = resto.slice(i + 1);
      }
    });
    filho.stderr.setEncoding('utf8');
    filho.stderr.on('data', (pedaco) => { if (stderr.length < 20000) stderr += pedaco; });
    const relogio = setTimeout(() => { tempoEsgotado = true; filho.kill(); }, timeout);
    const fim = (codigo, erro) => {
      if (terminou) return;
      terminou = true;
      clearTimeout(relogio);
      if (resto) linha(resto);
      resolve({
        ok: !erro && codigo === 0 && !tempoEsgotado,
        stderr: stderr.trim(),
        erro: erro ? erro.message : (tempoEsgotado ? 'Tempo esgotado' : (codigo !== 0 ? `Código de saída ${codigo}` : null)),
        tempoEsgotado,
      });
    };
    filho.on('error', (e) => fim(null, e));
    filho.on('close', (codigo) => fim(codigo, null));
  });
}

module.exports = { executarSync, executar, transmitir, POWERSHELL_EXE };
