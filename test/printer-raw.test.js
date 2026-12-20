/**
 * Impressão RAW no Windows: o script vai em memória e os valores por
 * variável de ambiente. Regressão: dentro do .exe um arquivo .ps1 fica num
 * disco virtual que o powershell.exe não abre (só aparecia o cabeçalho do
 * PowerShell como "erro").
 */
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');

process.env.LT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-raw-'));
process.env.LOG_LEVEL = 'error';

const chamadas = [];
let resposta = { ok: true, stdout: 'OK:12', stderr: '', erro: null };
const caminho = require.resolve('../src/powershell');
require.cache[caminho] = {
  id: caminho, filename: caminho, loaded: true,
  exports: {
    executar: async (script, opcoes) => {
      chamadas.push({ script, opcoes, conteudo: fs.readFileSync(opcoes.env.LT_ARQUIVO, 'utf8') });
      return resposta;
    },
    executarSync: () => '',
  },
};

const plataforma = os.platform;
os.platform = () => 'win32';
const { enviarParaImpressora } = require('../src/printer');
const { SCRIPT_RAW } = require('../src/raw-print-script');
test.after(() => { os.platform = plataforma; });

const impressora = { nome: 'ilha-rec', nome_sistema: 'ilha-rec', tipo_conexao: 'USB' };

test('envia pelo script em memória, com nome e arquivo por variável de ambiente', async () => {
  chamadas.length = 0;
  const r = await enviarParaImpressora(impressora, '^XA^FDteste^FS^XZ');
  assert.strictEqual(r.success, true);
  assert.strictEqual(chamadas.length, 1);
  const { script, opcoes, conteudo } = chamadas[0];
  assert.strictEqual(script, SCRIPT_RAW);
  assert.strictEqual(opcoes.env.LT_IMPRESSORA, 'ilha-rec');
  assert.strictEqual(conteudo, '^XA^FDteste^FS^XZ');
  assert.ok(!script.includes('ilha-rec'), 'o nome não pode entrar no texto do script');
  assert.ok(!fs.existsSync(opcoes.env.LT_ARQUIVO), 'arquivo temporário deveria ser apagado');
});

test('erro do spooler vira mensagem clara, sem o cabeçalho do PowerShell', async () => {
  resposta = { ok: true, stdout: 'ERRO:Impressora nao encontrada no Windows (codigo 1801)', stderr: '', erro: null };
  const r = await enviarParaImpressora(impressora, 'N\nP1\n');
  assert.strictEqual(r.success, false);
  assert.match(r.message, /nao encontrada no Windows \(codigo 1801\)/);
});

test('script não depende de arquivo .ps1 nem de parâmetros', () => {
  assert.ok(!/-File|param\s*\(/i.test(SCRIPT_RAW));
  assert.ok(SCRIPT_RAW.includes('$env:LT_IMPRESSORA') && SCRIPT_RAW.includes('$env:LT_ARQUIVO'));
  assert.ok(!fs.existsSync(path.join(__dirname, '..', 'src', 'raw-print.ps1')));
});
