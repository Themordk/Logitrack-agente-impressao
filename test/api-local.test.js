const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const os = require('os');
const path = require('path');
const fs = require('fs');

process.env.LT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-api-'));
const { iniciarApiLocal, obterToken } = require('../src/api-local');

let servidor;
let porta;
let token;
const chamadas = [];

function pedir({ metodo = 'GET', rota, corpo, cabecalhos = {} }) {
  return new Promise((resolve, reject) => {
    const texto = corpo === undefined ? '' : (typeof corpo === 'string' ? corpo : JSON.stringify(corpo));
    const req = http.request({
      host: '127.0.0.1', port: porta, path: rota, method: metodo,
      headers: { 'X-LT-Token': token, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(texto), ...cabecalhos },
    }, (res) => {
      let dados = '';
      res.on('data', (p) => { dados += p; });
      res.on('end', () => resolve({ status: res.statusCode, corpo: dados ? JSON.parse(dados) : null }));
    });
    req.on('error', reject);
    req.end(texto);
  });
}

test.before(async () => {
  token = obterToken();
  // Porta livre escolhida pelo sistema
  porta = await new Promise((r) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  servidor = await iniciarApiLocal({
    porta,
    token,
    log: { error() {} },
    acoes: {
      status: () => ({ fase: 'conectado' }),
      ativar: async (chave) => { chamadas.push(['ativar', chave]); return chave === 'ok' ? { ok: true, mensagem: 'Agente ativado.' } : { ok: false, status: 400, codigo: 'CHAVE_INVALIDA', mensagem: 'x' }; },
      procurar: async ({ rede }) => { chamadas.push(['procurar', rede]); return { ok: true, impressoras: [] }; },
      descobertas: () => ({ impressoras: [] }),
      teste: async (id) => ({ ok: false, status: 404, codigo: 'IMPRESSORA_NAO_ENCONTRADA', mensagem: id }),
      recarregar: async () => { throw new Error('falha inesperada'); },
    },
  });
});

test.after(() => servidor.close());

test('token é criado uma vez e reaproveitado', () => {
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.strictEqual(obterToken(), token);
});

test('status com token', async () => {
  const r = await pedir({ rota: '/v1/status' });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.corpo, { ok: true, fase: 'conectado' });
});

test('recusa sem token, com token errado, com Origin e com Host estranho', async () => {
  assert.strictEqual((await pedir({ rota: '/v1/status', cabecalhos: { 'X-LT-Token': '' } })).status, 401);
  assert.strictEqual((await pedir({ rota: '/v1/status', cabecalhos: { 'X-LT-Token': 'a'.repeat(64) } })).status, 401);
  assert.strictEqual((await pedir({ rota: '/v1/status', cabecalhos: { Origin: 'https://site.com' } })).status, 403);
  assert.strictEqual((await pedir({ rota: '/v1/status', cabecalhos: { Host: `ataque.com:${porta}` } })).status, 403);
});

test('ativar repassa a chave e não expõe o status interno', async () => {
  const ok = await pedir({ metodo: 'POST', rota: '/v1/ativar', corpo: { chave: 'ok' } });
  assert.strictEqual(ok.status, 200);
  const falha = await pedir({ metodo: 'POST', rota: '/v1/ativar', corpo: { chave: 'ruim' } });
  assert.strictEqual(falha.status, 400);
  assert.deepStrictEqual(falha.corpo, { ok: false, codigo: 'CHAVE_INVALIDA', mensagem: 'x' });
  assert.deepStrictEqual(chamadas.filter((c) => c[0] === 'ativar').map((c) => c[1]), ['ok', 'ruim']);
});

test('procurar só ativa a busca na rede com true literal', async () => {
  await pedir({ metodo: 'POST', rota: '/v1/impressoras/procurar', corpo: { rede: 'sim' } });
  await pedir({ metodo: 'POST', rota: '/v1/impressoras/procurar', corpo: { rede: true } });
  assert.deepStrictEqual(chamadas.filter((c) => c[0] === 'procurar').map((c) => c[1]), [false, true]);
});

test('erros de pedido e de rota', async () => {
  assert.strictEqual((await pedir({ metodo: 'POST', rota: '/v1/ativar', corpo: '{quebrado' })).status, 400);
  assert.strictEqual((await pedir({ metodo: 'POST', rota: '/v1/ativar', corpo: 'x'.repeat(17 * 1024) }).catch(() => ({ status: 413 }))).status, 413);
  assert.strictEqual((await pedir({ rota: '/v1/nada' })).status, 404);
  assert.strictEqual((await pedir({ metodo: 'POST', rota: '/v1/impressoras/teste', corpo: { impressoraId: 'abc' } })).status, 404);
  const interno = await pedir({ metodo: 'POST', rota: '/v1/recarregar' });
  assert.strictEqual(interno.status, 500);
  assert.strictEqual(interno.corpo.codigo, 'ERRO_INTERNO');
});
