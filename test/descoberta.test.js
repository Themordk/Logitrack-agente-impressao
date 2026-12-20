const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const fs = require('fs');

process.env.LT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-desc-'));
const { sugerirLinguagem, classificar, _decodificarSaida } = require('../src/descoberta');

test('sugere a linguagem pelo driver', () => {
  assert.strictEqual(sugerirLinguagem('ZDesigner ZD220-203dpi ZPL', ''), 'ZPL');
  assert.strictEqual(sugerirLinguagem('ZDesigner TLP 2844', ''), 'EPL');
  assert.strictEqual(sugerirLinguagem('ZDesigner GC420t (EPL)', ''), 'EPL');
  assert.strictEqual(sugerirLinguagem('TSC TTP-244 Pro', ''), 'TSPL');
  assert.strictEqual(sugerirLinguagem('TSC TE200', ''), 'TSPL');
  assert.strictEqual(sugerirLinguagem('Argox OS-214 plus series PPLA', ''), null);
  assert.strictEqual(sugerirLinguagem('Generic / Text Only', 'Elgin L42'), null);
});

test('impressora USB local vira cadastro USB com nome do Windows', () => {
  const s = classificar({ nome: 'ZD220 Recebimento', driver: 'ZDesigner ZD220-203dpi ZPL', porta: 'USB001', tipo: 'Local' });
  assert.strictEqual(s.tipo_conexao, 'USB');
  assert.strictEqual(s.nome_sistema, 'ZD220 Recebimento');
  assert.strictEqual(s.linguagem_sugerida, 'ZPL');
  assert.strictEqual(s.virtual, false);
  assert.strictEqual(s.nome_permitido, true);
  assert.strictEqual(s.observacao, null);
});

test('porta TCP/IP vira cadastro REDE com IP e porta', () => {
  const s = classificar({ nome: 'Argox Expedicao', driver: 'Argox OS-214 plus PPLA', porta: '192.168.0.50', hostPorta: '192.168.0.50', numeroPorta: 9100 });
  assert.strictEqual(s.tipo_conexao, 'REDE');
  assert.strictEqual(s.endereco_ip, '192.168.0.50');
  assert.strictEqual(s.porta_tcp, 9100);
  assert.strictEqual(s.linguagem_sugerida, null);
  assert.match(s.observacao, /Confirme a linguagem/);
});

test('impressoras virtuais são marcadas e ignoradas', () => {
  assert.strictEqual(classificar({ nome: 'Microsoft Print to PDF', driver: 'Microsoft Print To PDF', porta: 'PORTPROMPT:' }).virtual, true);
  assert.strictEqual(classificar({ nome: 'Fax', driver: 'Microsoft Shared Fax Driver', porta: 'SHRFAX:' }).virtual, true);
  assert.strictEqual(classificar({ nome: 'OneNote (Desktop)', driver: 'Send to Microsoft OneNote 16 Driver', porta: 'nul:' }).virtual, true);
});

test('nome com caracteres proibidos é sinalizado', () => {
  const s = classificar({ nome: 'Zebra "Expedição" & Cia', driver: 'ZDesigner ZT230', porta: 'USB002' });
  assert.strictEqual(s.nome_permitido, false);
  assert.match(s.observacao, /Renomeie/);
});

test('impressora conectada a um perfil pede cadastro pelo IP', () => {
  const s = classificar({ nome: '\\\\SERVIDOR\\zebra-rec', driver: 'ZDesigner ZD420', porta: '', tipo: 'Connection' });
  assert.strictEqual(s.compartilhada, true);
  assert.match(s.observacao, /pelo IP/);
});

test('decodifica a saída base64 do PowerShell, com acentos', () => {
  const json = JSON.stringify([{ nome: 'Impressora Expedição', driver: 'ZDesigner' }]);
  const lista = _decodificarSaida(Buffer.from(json, 'utf8').toString('base64'));
  assert.strictEqual(lista[0].nome, 'Impressora Expedição');
  // Um único item vem como objeto, não lista
  const um = _decodificarSaida(Buffer.from(JSON.stringify({ nome: 'X' })).toString('base64'));
  assert.deepStrictEqual(um, [{ nome: 'X' }]);
  assert.deepStrictEqual(_decodificarSaida(''), []);
});

test('impressoras comuns e de cupom são marcadas como não sendo de etiqueta', () => {
  const epson = classificar({ nome: 'EPSON L3250 Series', driver: 'EPSON L3250 Series', porta: 'USB005' });
  assert.strictEqual(epson.etiqueta, false);
  assert.match(epson.observacao, /Não parece impressora de etiquetas/);
  assert.strictEqual(classificar({ nome: 'POS-58', driver: 'POS-58', porta: 'USB001' }).etiqueta, false);
  assert.strictEqual(classificar({ nome: 'zebra', driver: 'ZDesigner TLP 2844', porta: 'USB006' }).etiqueta, true);
  assert.strictEqual(classificar({ nome: 'Brother QL-800', driver: 'Brother QL-800', porta: 'USB003' }).etiqueta, true);
});
