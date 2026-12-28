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
// Estes testes são do caminho pelo PowerShell (reserva); o lt-ajudante.exe
// tem os seus em test/ajudante.test.js.
process.env.LT_SEM_AJUDANTE = '1';

const chamadas = [];
const chamadasLote = [];
let linhasLote = [];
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
    transmitir: async (script, opcoes) => {
      const lista = fs.readFileSync(opcoes.env.LT_LISTA, 'utf8').split('\r\n');
      chamadasLote.push({ script, opcoes, arquivos: lista.map((f) => fs.readFileSync(f, 'utf8')) });
      for (const linha of linhasLote) opcoes.aoLinha(linha);
      return { ok: true, stderr: '', erro: null, tempoEsgotado: false };
    },
  },
};

const plataforma = os.platform;
os.platform = () => 'win32';
const { enviarParaImpressora, enviarLoteParaImpressora } = require('../src/printer');
const { SCRIPT_RAW, SCRIPT_RAW_LOTE } = require('../src/raw-print-script');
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


test('lote: um PowerShell só, etiquetas na ordem, resposta por etiqueta e sem confirmação vira erro', async () => {
  chamadasLote.length = 0;
  linhasLote = ['OK:0:7', 'ERRO:1:WritePrinter falhou (codigo 5)', 'qualquer coisa', 'OK:3:9'];
  const respostas = [];
  await enviarLoteParaImpressora(impressora, [
    { comando: 'etiq-0' }, { comando: 'etiq-1' }, { comando: 'etiq-2' }, { comando: 'X', copias: 2 },
  ], (i, r) => respostas.push([i, r.success, r.message]));

  assert.strictEqual(chamadasLote.length, 1, 'um processo para a leva inteira');
  const { script, opcoes, arquivos } = chamadasLote[0];
  assert.strictEqual(script, SCRIPT_RAW_LOTE);
  assert.ok(!script.includes('ilha-rec'), 'o nome não pode entrar no texto do script');
  assert.strictEqual(opcoes.env.LT_IMPRESSORA, 'ilha-rec');
  assert.deepStrictEqual(arquivos, ['etiq-0', 'etiq-1', 'etiq-2', 'X\nX']);
  assert.ok(opcoes.timeout > 20000, 'tempo cresce com o tamanho da leva');

  assert.deepStrictEqual(respostas.map(([i, ok]) => [i, ok]).sort(), [[0, true], [1, false], [2, false], [3, true]]);
  assert.match(respostas.find(([i]) => i === 1)[2], /codigo 5/);
  assert.match(respostas.find(([i]) => i === 2)[2], /não confirmou/);
  assert.ok(!fs.existsSync(path.dirname(opcoes.env.LT_LISTA)), 'pasta temporária apagada');
});

test('lote: falha ao preparar o spooler responde todas as etiquetas com o motivo', async () => {
  linhasLote = ['FALHA:Add-Type bloqueado'];
  const respostas = [];
  await enviarLoteParaImpressora(impressora, [{ comando: 'a' }, { comando: 'b' }], (i, r) => respostas.push([i, r.success, r.message]));
  assert.strictEqual(respostas.length, 2);
  assert.ok(respostas.every(([, ok, msg]) => !ok && /Add-Type bloqueado/.test(msg)));
});

test('lote: impressora de rede vai uma a uma por TCP, sem PowerShell', async () => {
  chamadasLote.length = 0;
  const respostas = [];
  await enviarLoteParaImpressora({ nome: 'rede', tipo_conexao: 'REDE', endereco_ip: '127.0.0.1', porta: 1 }, [{ comando: 'a' }, { comando: 'b' }],
    (i, r) => respostas.push(i));
  assert.strictEqual(chamadasLote.length, 0);
  assert.deepStrictEqual(respostas, [0, 1]);
});

test('script do lote: compila uma vez, avisa cada etiqueta na hora e não depende de .ps1', () => {
  assert.strictEqual((SCRIPT_RAW_LOTE.match(/Add-Type/g) || []).length, 1);
  assert.ok(SCRIPT_RAW_LOTE.includes('[Console]::Out.Flush()'));
  assert.ok(SCRIPT_RAW_LOTE.includes('$env:LT_LISTA') && SCRIPT_RAW_LOTE.includes('$env:LT_IMPRESSORA'));
  assert.ok(!/-File|param\s*\(/i.test(SCRIPT_RAW_LOTE));
});
