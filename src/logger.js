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

// Garante que o diretório de logs existe. Quem roda sem permissão de
// gravação na pasta de dados (ex.: --status como usuário comum) segue só
// com o console.
let podeGravar = true;
try {
  fs.mkdirSync(config.logDir, { recursive: true });
  fs.accessSync(config.logDir, fs.constants.W_OK);
} catch (_) {
  podeGravar = false;
}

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
      dirname: config.logDir,
      filename: 'agent-%DATE%.log',
      datePattern: 'YYYY-MM-DD',
      maxFiles: config.logMaxFiles,
      maxSize: '20m',
    }),
    // Arquivo separado para erros
    new DailyRotateFile({
      dirname: config.logDir,
      filename: 'agent-error-%DATE%.log',
      datePattern: 'YYYY-MM-DD',
      maxFiles: config.logMaxFiles,
      maxSize: '20m',
      level: 'error',
    }),
  ];
  // Falha de disco não pode derrubar o agente
  for (const t of arquivos) t.on('error', () => {});
  transports.push(...arquivos);
}

const logger = winston.createLogger({
  level: config.logLevel,
  format: logFormat,
  transports,
});

module.exports = logger;
