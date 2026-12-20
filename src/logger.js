/**
 * LOGITRACK PRINT AGENT — Logger
 * 
 * Logging estruturado com:
 * - Console colorido para debug
 * - Arquivo rotativo diário (logs/agent-YYYY-MM-DD.log)
 * - Arquivo separado para erros
 */

const winston = require('winston');
const DailyRotateFile = require('winston-daily-rotate-file');
const path = require('path');
const fs = require('fs');
const { config } = require('./config');

// Escolhe onde gravar os logs. No Windows, fs.accessSync não confere as
// permissões (ACL) da pasta: o único teste confiável é gravar e apagar um
// arquivo de verdade. Se a pasta principal não aceitar, usa a reserva no
// perfil do usuário; se nenhuma aceitar, segue só com o console.
const { PASTA_LOGS_RESERVA } = require('./paths');

function aceitaGravacao(pasta) {
  try {
    fs.mkdirSync(pasta, { recursive: true });
    const teste = path.join(pasta, `.teste-gravacao-${process.pid}`);
    fs.writeFileSync(teste, '');
    fs.unlinkSync(teste);
    return true;
  } catch (_) {
    return false;
  }
}

let pastaLogs = null;
if (aceitaGravacao(config.logDir)) {
  pastaLogs = config.logDir;
} else if (aceitaGravacao(PASTA_LOGS_RESERVA)) {
  pastaLogs = PASTA_LOGS_RESERVA;
}
const podeGravar = Boolean(pastaLogs);

const logFormat = winston.format.combine(
  winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss.SSS' }),
  winston.format.errors({ stack: true }),
  winston.format.printf(({ timestamp, level, message, ...meta }) => {
    const metaStr = Object.keys(meta).length > 0 ? ` ${JSON.stringify(meta)}` : '';
    return `${timestamp} [${level.toUpperCase().padEnd(5)}] ${message}${metaStr}`;
  })
);

const consoleFormat = winston.format.combine(
  winston.format.timestamp({ format: 'HH:mm:ss' }),
  winston.format.colorize(),
  winston.format.printf(({ timestamp, level, message }) => {
    return `${timestamp} ${level}: ${message}`;
  })
);

const transports = [
  new winston.transports.Console({ format: consoleFormat }),
];

if (podeGravar) {
  const arquivos = [
    // Arquivo rotativo diário — todos os níveis
    new DailyRotateFile({
      dirname: pastaLogs,
      filename: 'agent-%DATE%.log',
      datePattern: 'YYYY-MM-DD',
      maxFiles: config.logMaxFiles,
      maxSize: '20m',
    }),
    // Arquivo separado para erros
    new DailyRotateFile({
      dirname: pastaLogs,
      filename: 'agent-error-%DATE%.log',
      datePattern: 'YYYY-MM-DD',
      maxFiles: config.logMaxFiles,
      maxSize: '20m',
      level: 'error',
    }),
  ];
  // Falha de disco não pode derrubar o agente. O erro do arquivo sai pelo
  // logStream do transporte, que a biblioteca não trata: sem este ouvinte,
  // o Node encerra o processo na hora (era o que fechava a janela na 1.2.0).
  for (const t of arquivos) {
    t.on('error', () => {});
    if (t.logStream && typeof t.logStream.on === 'function') {
      t.logStream.on('error', () => {});
    }
  }
  transports.push(...arquivos);
}

const logger = winston.createLogger({
  level: config.logLevel,
  format: logFormat,
  transports,
});

// Onde os logs estão sendo gravados (null = só no console)
logger.pastaLogs = pastaLogs;

module.exports = logger;
