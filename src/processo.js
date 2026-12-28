/**
 * LOGITRACK PRINT AGENT — Programa externo com saída linha a linha
 *
 * Abre um programa sem terminal (spawn com lista de argumentos) e entrega
 * cada linha da saída assim que ela chega. Usado pelo PowerShell e pelo
 * lt-ajudante.exe na impressão em lote.
 */

const { spawn } = require('child_process');

/**
 * Nunca rejeita: devolve { ok, stderr, erro, codigoErro, tempoEsgotado }
 * quando o processo termina. codigoErro = 'ENOENT' quando o programa não existe.
 */
function transmitirProcesso(exe, args, { env, timeout = 20000, aoLinha } = {}) {
  return new Promise((resolve) => {
    let resto = '';
    let stderr = '';
    let tempoEsgotado = false;
    let terminou = false;
    let filho;
    try {
      filho = spawn(exe, args, {
        env: env ? { ...process.env, ...env } : process.env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      resolve({ ok: false, stderr: '', erro: e.message, codigoErro: e.code || null, tempoEsgotado: false });
      return;
    }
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
        codigoErro: erro ? (erro.code || null) : null,
        tempoEsgotado,
      });
    };
    filho.on('error', (e) => fim(null, e));
    filho.on('close', (codigo) => fim(codigo, null));
  });
}

module.exports = { transmitirProcesso };
