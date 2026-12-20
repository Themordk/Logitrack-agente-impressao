/**
 * LOGITRACK PRINT AGENT — Pastas do agente
 *
 * A partir da 1.2.0, configuração, logs e dados ficam fora da pasta do
 * programa, porque C:\Program Files não aceita gravação pelo serviço:
 *
 *   Windows (executável): C:\ProgramData\CORE LogiTrack\Agente de impressao
 *   Linux (executável):   /var/lib/core-logitrack-agente (root) ou
 *                         ~/.local/share/core-logitrack-agente
 *   Desenvolvimento:      <projeto>/data
 *
 * LT_DATA_DIR sobrescreve tudo (usado nos testes).
 *
 * A pasta do programa (onde fica o .exe) continua conhecida como
 * PASTA_PROGRAMA: é onde as versões 1.0.0 e 1.1.0 guardavam a configuração,
 * e a migração procura por ela ali.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const PASTA_PROGRAMA = process.pkg
  ? path.dirname(process.execPath)
  : path.resolve(__dirname, '..');

function resolverPastaDados() {
  if (process.env.LT_DATA_DIR) {
    return path.resolve(process.env.LT_DATA_DIR);
  }

  if (!process.pkg) {
    return path.join(PASTA_PROGRAMA, 'data');
  }

  if (os.platform() === 'win32') {
    const base = process.env.ProgramData || process.env.ALLUSERSPROFILE || 'C:\\ProgramData';
    return path.join(base, 'CORE LogiTrack', 'Agente de impressao');
  }

  const ehRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  return ehRoot
    ? '/var/lib/core-logitrack-agente'
    : path.join(os.homedir(), '.local', 'share', 'core-logitrack-agente');
}

const PASTA_DADOS = resolverPastaDados();
const PASTA_LOGS = path.join(PASTA_DADOS, 'logs');

// Usada só quando a pasta de logs principal não aceita gravação (ex.: o
// agente aberto sem permissão de administrador). Fica no perfil do usuário,
// para sempre haver um registro do que aconteceu.
const PASTA_LOGS_RESERVA = process.env.LT_DATA_DIR
  ? path.join(PASTA_DADOS, 'logs-reserva')
  : os.platform() === 'win32'
    ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'CORE LogiTrack', 'Agente de impressao', 'logs')
    : path.join(os.tmpdir(), 'core-logitrack-agente-logs');

const ARQUIVO_CONFIG = path.join(PASTA_DADOS, 'config.encrypted');
const ARQUIVO_TOKEN_API = path.join(PASTA_DADOS, 'api-token');
const ARQUIVO_DESCOBERTA = path.join(PASTA_DADOS, 'impressoras-descobertas.json');

/**
 * Cria as pastas de dados e de logs, se ainda não existirem.
 */
function garantirPastas() {
  fs.mkdirSync(PASTA_DADOS, { recursive: true });
  fs.mkdirSync(PASTA_LOGS, { recursive: true });
}

module.exports = {
  PASTA_PROGRAMA,
  PASTA_DADOS,
  PASTA_LOGS,
  PASTA_LOGS_RESERVA,
  ARQUIVO_CONFIG,
  ARQUIVO_TOKEN_API,
  ARQUIVO_DESCOBERTA,
  garantirPastas,
};
