const test = require('node:test');
const assert = require('node:assert');
const { gerarEtiquetaTeste, _limpar } = require('../src/etiqueta-teste');

const dados = { impressora: 'Zebra Expedição "A"', agente: 'Recebimento CD', quando: new Date(2026, 11, 20, 14, 5) };

test('ZPL começa e termina certo, sem acento nem aspas', () => {
  const zpl = gerarEtiquetaTeste('ZPL', dados);
  assert.match(zpl, /^\^XA/);
  assert.match(zpl, /\^XZ$/);
  assert.match(zpl, /Zebra Expedicao A/);
  assert.match(zpl, /20\/12\/2026 14:05/);
  assert.doesNotMatch(zpl, /"/);
});

test('EPL usa CR+LF e termina com P1', () => {
  const epl = gerarEtiquetaTeste('EPL', dados);
  assert.match(epl, /\r\nN\r\n/);
  assert.match(epl, /\r\nP1\r\n$/);
});

test('TSPL usa o tamanho da etiqueta quando informado', () => {
  const tspl = gerarEtiquetaTeste('TSPL', { ...dados, larguraMm: 60, alturaMm: 40 });
  assert.match(tspl, /^SIZE 60 mm,40 mm\r\n/);
  assert.match(tspl, /PRINT 1,1\r\n$/);
  assert.match(gerarEtiquetaTeste('TSPL', dados), /^SIZE 100 mm,50 mm/);
});

test('linguagem desconhecida cai em ZPL', () => {
  assert.match(gerarEtiquetaTeste('PPLA', dados), /^\^XA/);
});

test('limpeza remove comandos embutidos', () => {
  assert.strictEqual(_limpar('^XZ^XA~JR"teste"'), 'XZXAJRteste');
});
