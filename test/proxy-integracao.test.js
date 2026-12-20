/**
 * Confere, com um proxy local de verdade, que o fetch do Supabase e o
 * WebSocket do tempo real passam pelo proxy quando ele está configurado.
 */
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const net = require('net');
const WebSocket = require('ws');
const { criarFetch, criarWebSocket } = require('../src/proxy');

let destino;
let portaDestino;
let proxyServidor;
let portaProxy;
const tunelados = [];

test.before(async () => {
  // Servidor de destino: HTTP + WebSocket de eco
  destino = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ caminho: req.url, cabecalho: req.headers['x-teste'] || null }));
  });
  const wss = new WebSocket.Server({ server: destino });
  wss.on('connection', (ws) => ws.on('message', (m) => ws.send(`eco:${m}`)));
  await new Promise((r) => destino.listen(0, '127.0.0.1', r));
  portaDestino = destino.address().port;

  // Proxy HTTP com CONNECT (como um proxy corporativo)
  proxyServidor = http.createServer((req, res) => { res.statusCode = 405; res.end(); });
  proxyServidor.on('connect', (req, socketCliente, cabeca) => {
    // Qualquer destino pedido vai para o servidor de teste local
    tunelados.push(req.url);
    const socketDestino = net.connect(portaDestino, '127.0.0.1', () => {
      socketCliente.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      socketDestino.write(cabeca);
      socketDestino.pipe(socketCliente);
      socketCliente.pipe(socketDestino);
    });
    socketDestino.on('error', () => socketCliente.destroy());
    socketCliente.on('error', () => socketDestino.destroy());
  });
  await new Promise((r) => proxyServidor.listen(0, '127.0.0.1', r));
  portaProxy = proxyServidor.address().port;
});

test.after(() => {
  destino.close();
  proxyServidor.close();
});

// Host fictício: só o proxy sabe chegar nele (DNS não é consultado pelo cliente)
const HOST = 'wms.teste';

test('fetch passa pelo proxy e mantém cabeçalhos', async () => {
  const proxy = { url: `http://127.0.0.1:${portaProxy}`, origem: 'teste', ignorar: [] };
  const fetchProxy = criarFetch(proxy);
  const antes = tunelados.length;
  const res = await fetchProxy(`http://${HOST}:${portaDestino}/rest/v1/rpc/x`, {
    method: 'POST',
    headers: new Headers({ 'x-teste': 'ok', 'content-type': 'application/json' }),
    body: '{}',
  });
  const corpo = await res.json();
  assert.strictEqual(corpo.caminho, '/rest/v1/rpc/x');
  assert.strictEqual(corpo.cabecalho, 'ok');
  assert.strictEqual(tunelados.length, antes + 1);
  assert.strictEqual(tunelados.at(-1), `${HOST}:${portaDestino}`);
});

test('WebSocket do tempo real passa pelo proxy', async () => {
  const proxy = { url: `http://127.0.0.1:${portaProxy}`, origem: 'teste', ignorar: [] };
  const Classe = criarWebSocket(proxy, 'abc.supabase.co');
  assert.notStrictEqual(Classe, WebSocket, 'deveria usar a classe com proxy');

  const antes = tunelados.length;
  const ws = new Classe(`ws://${HOST}:${portaDestino}/realtime/v1/websocket`);
  const resposta = await new Promise((resolve, reject) => {
    ws.on('open', () => ws.send('ping'));
    ws.on('message', (m) => { resolve(String(m)); ws.close(); });
    ws.on('error', reject);
  });
  assert.strictEqual(resposta, 'eco:ping');
  assert.strictEqual(tunelados.length, antes + 1);
  assert.strictEqual(tunelados.at(-1), `${HOST}:${portaDestino}`);
});

test('sem proxy, usa o fetch e o WebSocket padrão', () => {
  assert.strictEqual(criarFetch(null), undefined);
  assert.strictEqual(criarWebSocket(null, 'abc.supabase.co'), WebSocket);
  // Host na lista de exceções também vai direto
  const proxy = { url: 'http://p:1', origem: 'teste', ignorar: ['*.supabase.co'] };
  assert.strictEqual(criarWebSocket(proxy, 'abc.supabase.co'), WebSocket);
});
