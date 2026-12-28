/**
 * LOGITRACK PRINT AGENT — lt-ajudante.exe (desde a 1.2.2)
 *
 * Programa pequeno do próprio agente (pasta ajudante/, em Rust) que chama o
 * Windows direto para o que antes dependia do PowerShell:
 *   - cifrar e decifrar a configuração (DPAPI, escopo da máquina);
 *   - imprimir RAW pelo spooler, uma etiqueta ou uma leva;
 *   - listar as impressoras instaladas e as portas TCP/IP;
 *   - pedir administrador (UAC).
 *
 * Existe porque há Windows "Lite" sem PowerShell, antivírus que bloqueiam
 * o PowerShell aberto por um serviço e máquinas em que ele demora demais.
 * O PowerShell continua como reserva quando o ajudante falta ou falha.
 *
 * O ajudante fica ao lado do serviço (servico\lt-ajudante.exe). Para testes:
 *   LT_AJUDANTE=<caminho>  usa outro arquivo;
 *   LT_SEM_AJUDANTE=1      faz de conta que ele não existe.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, execFileSync } = require('child_process');
const { transmitirProcesso } = require('./processo');

const NOME = 'lt-ajudante.exe';

function candidatos() {
  const lista = [];
  if (process.env.LT_AJUDANTE) lista.push(process.env.LT_AJUDANTE);
  lista.push(path.join(path.dirname(process.execPath), NOME));
  // Rodando pelo código-fonte (node src/index.js), depois de "cargo build --release"
  lista.push(path.join(__dirname, '..', 'ajudante', 'target', 'release', NOME));
  return lista;
}

let resolvido; // undefined = ainda não procurou; null = não há

function caminho() {
  if (process.env.LT_SEM_AJUDANTE === '1' || os.platform() !== 'win32') return null;
  if (resolvido !== undefined) return resolvido;
  resolvido = null;
  for (const c of candidatos()) {
    try {
      if (fs.statSync(c).isFile()) { resolvido = c; break; }
    } catch (_) { /* tenta o próximo */ }
  }
  return resolvido;
}

function disponivel() {
  return !!caminho();
}

/** Texto curto do erro de um execFile/execFileSync do ajudante. */
function descreverErro(err, timeout) {
  if (!err) return 'erro desconhecido';
  if (err.code === 'ENOENT') return `${NOME} não encontrado`;
  if (err.code === 'ETIMEDOUT' || err.killed || err.signal) return `${NOME} não respondeu em ${Math.round(timeout / 1000)} s`;
  const stderr = (err.stderr || '').toString().trim();
  const linha = stderr.split(/\r?\n/).filter(Boolean).pop();
  if (linha) return linha.replace(/^ERRO:/, '');
  return err.message;
}

/**
 * Executa e devolve a saída padrão. entrada = texto enviado pela entrada
 * padrão (os dados nunca vão em argumento nem em arquivo). Lança erro com a
 * mensagem do ajudante se ele falhar.
 */
function executarSync(args, { entrada, timeout = 30000 } = {}) {
  const exe = caminho();
  if (!exe) throw new Error(`${NOME} não encontrado`);
  try {
    return execFileSync(exe, args, {
      input: entrada,
      timeout,
      windowsHide: true,
      encoding: 'utf8',
      maxBuffer: 10 * 1024 * 1024,
      stdio: [entrada === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    }).trim();
  } catch (err) {
    throw new Error(descreverErro(err, timeout));
  }
}

/** Sem bloquear. Nunca rejeita: { ok, stdout, erro }. */
function executar(args, { timeout = 30000 } = {}) {
  const exe = caminho();
  if (!exe) return Promise.resolve({ ok: false, stdout: '', erro: `${NOME} não encontrado` });
  return new Promise((resolve) => {
    execFile(exe, args, { timeout, windowsHide: true, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) err.stderr = stderr;
      resolve({ ok: !err, stdout: (stdout || '').toString().trim(), erro: err ? descreverErro(err, timeout) : null });
    });
  });
}

/** Linha a linha (impressão em lote). Mesmo retorno de transmitirProcesso. */
function transmitir(args, opcoes = {}) {
  const exe = caminho();
  if (!exe) {
    return Promise.resolve({ ok: false, stderr: '', erro: `${NOME} não encontrado`, codigoErro: 'ENOENT', tempoEsgotado: false });
  }
  return transmitirProcesso(exe, args, opcoes);
}

function _reiniciar() {
  resolvido = undefined;
}

module.exports = { caminho, disponivel, executarSync, executar, transmitir, NOME, _reiniciar };
