/**
 * LOGITRACK PRINT AGENT — Permissões da pasta de dados (Windows)
 *
 *   C:\ProgramData\CORE LogiTrack\Agente de impressao
 *     ├─ config.encrypted   Sistema e Administradores (credenciais)
 *     ├─ api-token          + Usuários: leitura (o aplicativo precisa ler)
 *     ├─ impressoras-descobertas.json  + Usuários: leitura
 *     └─ logs\              + Usuários: leitura (Exportar diagnóstico)
 *
 * SIDs usados (independem do idioma do Windows):
 *   S-1-5-18 Sistema · S-1-5-32-544 Administradores · S-1-5-32-545 Usuários
 *
 * Só funciona rodando como Sistema ou Administrador. Fora disso, devolve
 * { ok: false } sem lançar erro: o agente continua funcionando.
 */

const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');
const { PASTA_DADOS, PASTA_LOGS, ARQUIVO_TOKEN_API, ARQUIVO_DESCOBERTA, garantirPastas } = require('./paths');

const SISTEMA = '*S-1-5-18';
const ADMINISTRADORES = '*S-1-5-32-544';
const USUARIOS = '*S-1-5-32-545';

function icacls(args) {
  execFileSync('icacls', args, { windowsHide: true, timeout: 15000, stdio: 'ignore' });
}

/**
 * true se o processo roda como Sistema ou como administrador elevado
 * (nível de integridade Alto ou Sistema).
 *
 * Importante: sem esta conferência, um usuário comum que é dono da pasta
 * consegue trocar as permissões dela e acaba se trancando para fora
 * (o que derrubava o agente aberto com duplo clique na 1.2.0).
 */
function ehElevado() {
  if (os.platform() !== 'win32') return typeof process.getuid === 'function' && process.getuid() === 0;
  try {
    const grupos = execFileSync('whoami', ['/groups'], { windowsHide: true, timeout: 10000, encoding: 'utf8' });
    return /S-1-16-12288|S-1-16-16384/.test(grupos);
  } catch (_) {
    return false;
  }
}

function protegerPastaDados() {
  if (os.platform() !== 'win32') return { ok: true, ignorado: true };
  if (!ehElevado()) {
    return { ok: false, ignorado: true, erro: 'sem permissão de administrador; permissões mantidas como estão' };
  }

  try {
    garantirPastas();

    // Pasta: só Sistema e Administradores herdam controle total; Usuários
    // podem apenas abrir a pasta (sem herdar para os arquivos).
    icacls([PASTA_DADOS, '/inheritance:r', '/grant:r',
      `${SISTEMA}:(OI)(CI)F`, `${ADMINISTRADORES}:(OI)(CI)F`, `${USUARIOS}:(RX)`]);

    // Logs: Usuários leem (para o diagnóstico do aplicativo)
    icacls([PASTA_LOGS, '/grant:r', `${USUARIOS}:(OI)(CI)RX`]);

    for (const arquivo of [ARQUIVO_TOKEN_API, ARQUIVO_DESCOBERTA]) {
      if (fs.existsSync(arquivo)) {
        icacls([arquivo, '/grant:r', `${USUARIOS}:R`]);
      }
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, erro: err.message };
  }
}

/**
 * Libera leitura de um arquivo para Usuários (token e busca de impressoras,
 * que podem ser criados depois da pasta).
 */
function liberarLeitura(arquivo) {
  if (os.platform() !== 'win32' || !ehElevado()) return;
  try {
    icacls([arquivo, '/grant:r', `${USUARIOS}:R`]);
  } catch (_) {
    // sem permissão para mudar: segue
  }
}

module.exports = { protegerPastaDados, liberarLeitura, ehElevado };
