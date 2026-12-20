/**
 * Regressão da 1.2.0: um erro ao gravar o arquivo de log (ex.: pasta sem
 * permissão) não pode encerrar o agente.
 */
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const fs = require('fs');

process.env.LT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-log-'));
process.env.LOG_LEVEL = 'error';
const logger = require('../src/logger');

test('erro no arquivo de log não derruba o processo', () => {
  const arquivos = logger.transports.filter((t) => t.logStream);
  assert.ok(arquivos.length >= 2, 'deveria haver os dois arquivos de log');
  for (const t of arquivos) {
    // Sem ouvinte, emitir "error" num EventEmitter lança exceção
    assert.doesNotThrow(() => t.logStream.emit('error', Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })));
  }
});

test('ehElevado responde sem lançar erro', () => {
  const { ehElevado } = require('../src/acl');
  assert.strictEqual(typeof ehElevado(), 'boolean');
});
