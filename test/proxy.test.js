const test = require('node:test');
const assert = require('node:assert');
const { resolverProxy, deveIgnorar, descrever, _interpretarNetsh, _normalizarUrl } = require('../src/proxy');

const NETSH_DIRETO_EN = `
Current WinHTTP proxy settings:

    Direct access (no proxy server).
`;

const NETSH_DIRETO_PT = `
Configurações de proxy WinHTTP atuais:

    Acesso direto (sem servidor proxy).
`;

const NETSH_PROXY_EN = `
Current WinHTTP proxy settings:

    Proxy Server(s) :  proxy.empresa.local:8080
    Bypass List     :  <local>;*.empresa.local;10.*
`;

const NETSH_PROXY_PT = `
Configurações de proxy WinHTTP atuais:

    Servidor(es) proxy :  http=proxy:80;https=proxy-seguro:8443
    Lista de desvio    :  (nenhum)
`;

test('netsh sem proxy', () => {
  assert.strictEqual(_interpretarNetsh(NETSH_DIRETO_EN), null);
  assert.strictEqual(_interpretarNetsh(NETSH_DIRETO_PT), null);
});

test('netsh com proxy, em inglês e em português', () => {
  assert.deepStrictEqual(_interpretarNetsh(NETSH_PROXY_EN), {
    servidor: 'proxy.empresa.local:8080',
    ignorar: ['<local>', '*.empresa.local', '10.*'],
  });
  assert.deepStrictEqual(_interpretarNetsh(NETSH_PROXY_PT), { servidor: 'proxy-seguro:8443', ignorar: [] });
});

test('ordem de prioridade: configuração, variável de ambiente, Windows', () => {
  const winHttp = () => ({ servidor: 'win:3128', ignorar: [] });
  assert.strictEqual(resolverProxy({ proxyConfig: 'cfg:1', env: { HTTPS_PROXY: 'http://env:2' }, winHttp }).origem, 'configuracao');
  assert.strictEqual(resolverProxy({ env: { HTTPS_PROXY: 'http://env:2' }, winHttp }).url, 'http://env:2');
  assert.deepStrictEqual(resolverProxy({ env: {}, winHttp }), { url: 'http://win:3128', origem: 'windows', ignorar: [] });
  assert.strictEqual(resolverProxy({ env: {}, winHttp: () => null }), null);
});

test('normaliza endereços sem esquema e recusa lixo', () => {
  assert.strictEqual(_normalizarUrl('proxy:8080'), 'http://proxy:8080');
  assert.strictEqual(_normalizarUrl('http://user:senha@proxy:8080/'), 'http://user:senha@proxy:8080');
  assert.strictEqual(_normalizarUrl(''), null);
  assert.strictEqual(_normalizarUrl('http://'), null);
});

test('lista de exceções', () => {
  const ignorar = ['<local>', '*.empresa.local', '10.*', '.interno.br', 'servidor-x'];
  assert.strictEqual(deveIgnorar('intranet', ignorar), true);
  assert.strictEqual(deveIgnorar('wms.empresa.local', ignorar), true);
  assert.strictEqual(deveIgnorar('10.1.2.3', ignorar), true);
  assert.strictEqual(deveIgnorar('a.interno.br', ignorar), true);
  assert.strictEqual(deveIgnorar('servidor-x', ignorar), true);
  assert.strictEqual(deveIgnorar('abc.supabase.co', ignorar), false);
  assert.strictEqual(deveIgnorar('127.0.0.1', []), true);
});

test('descrição para o painel não mostra usuário e senha', () => {
  const d = descrever({ url: 'http://usuario:segredo@proxy:8080', origem: 'configuracao' });
  assert.deepStrictEqual(d, { endereco: 'http://proxy:8080', origem: 'configuracao' });
  assert.strictEqual(descrever(null), null);
});
