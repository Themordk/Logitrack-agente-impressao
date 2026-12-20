/**
 * LOGITRACK PRINT AGENT — Proxy corporativo
 *
 * Até a 1.1.0 o agente não usava proxy, e não conectava em redes que
 * exigem um. A partir da 1.2.0 o proxy é escolhido nesta ordem:
 *
 *   1. PROXY_URL na configuração do agente (definida pelo suporte, se preciso)
 *   2. Variável de ambiente HTTPS_PROXY / https_proxy
 *   3. Proxy do Windows para serviços (WinHTTP: "netsh winhttp show proxy")
 *
 * Observação: o proxy configurado no navegador de cada usuário (WinINET)
 * não vale para serviços. Quem administra a rede configura o WinHTTP com
 * "netsh winhttp import proxy source=ie" ou "netsh winhttp set proxy ...".
 *
 * Sem proxy, nada muda: o agente usa as conexões padrão, como antes.
 */

const os = require('os');
const { execFileSync } = require('child_process');

let cache; // { url, origem, ignorar } | null

/**
 * Interpreta a saída do "netsh winhttp show proxy" (inglês ou português).
 * @returns {{ servidor: string, ignorar: string[] } | null}
 */
function interpretarNetsh(saida) {
  if (!saida) return null;
  if (/direct access|acesso direto/i.test(saida)) return null;

  const servidor = saida.match(/(?:proxy server\(s\)|servidor\(es\) proxy|servidores? proxy)\s*:\s*(\S+)/i);
  if (!servidor) return null;

  const ignorarLinha = saida.match(/(?:bypass list|lista de (?:desvio|exce[cç][oõ]es|ignorados))\s*:\s*(.*)/i);
  const ignorar = ignorarLinha && !/\(none\)|\(nenhum\)|\(nenhuma\)/i.test(ignorarLinha[1])
    ? ignorarLinha[1].split(/[;,\s]+/).filter(Boolean)
    : [];

  return { servidor: escolherServidor(servidor[1]), ignorar };
}

/**
 * "proxy:8080" ou "http=p1:80;https=p2:8080" → endereço para HTTPS.
 */
function escolherServidor(valor) {
  if (!valor.includes('=')) return valor;
  const pares = Object.fromEntries(
    valor.split(';').map((par) => par.split('=').map((s) => s.trim())).filter((p) => p.length === 2)
  );
  return pares.https || pares.http || Object.values(pares)[0];
}

function normalizarUrl(valor) {
  if (!valor) return null;
  const texto = String(valor).trim();
  if (!texto) return null;
  const comEsquema = /^[a-z][a-z0-9+.-]*:\/\//i.test(texto) ? texto : `http://${texto}`;
  try {
    const url = new URL(comEsquema);
    return url.toString().replace(/\/$/, '');
  } catch (_) {
    return null;
  }
}

function lerProxyWinHttp() {
  if (os.platform() !== 'win32') return null;
  try {
    const saida = execFileSync('netsh', ['winhttp', 'show', 'proxy'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    return interpretarNetsh(saida);
  } catch (_) {
    return null;
  }
}

/**
 * Decide qual proxy usar. Resultado fica em cache até limparCache().
 * @param {{ proxyConfig?: string, env?: object, winHttp?: () => object|null }} opcoes
 * @returns {{ url: string, origem: string, ignorar: string[] } | null}
 */
function resolverProxy({ proxyConfig, env = process.env, winHttp = lerProxyWinHttp } = {}) {
  const daConfig = normalizarUrl(proxyConfig);
  if (daConfig) return { url: daConfig, origem: 'configuracao', ignorar: [] };

  const daEnv = normalizarUrl(env.HTTPS_PROXY || env.https_proxy);
  if (daEnv) {
    const ignorar = (env.NO_PROXY || env.no_proxy || '').split(/[,\s]+/).filter(Boolean);
    return { url: daEnv, origem: 'variavel_de_ambiente', ignorar };
  }

  const doWindows = winHttp();
  if (doWindows) {
    const url = normalizarUrl(doWindows.servidor);
    if (url) return { url, origem: 'windows', ignorar: doWindows.ignorar };
  }

  return null;
}

/**
 * true se o host deve ir direto, sem proxy.
 * Aceita "<local>", "*.dominio.com", ".dominio.com", "host" e IPs.
 */
function deveIgnorar(host, ignorar = []) {
  const h = String(host || '').toLowerCase();
  if (!h) return false;
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1') return true;

  return ignorar.some((regraOriginal) => {
    const regra = regraOriginal.toLowerCase().replace(/:\d+$/, '');
    if (regra === '<local>') return !h.includes('.');
    if (regra === '*') return true;
    if (regra.startsWith('*.')) return h.endsWith(regra.slice(1));
    if (regra.startsWith('.')) return h.endsWith(regra) || h === regra.slice(1);
    if (regra.includes('*')) {
      const re = new RegExp(`^${regra.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
      return re.test(h);
    }
    return h === regra;
  });
}

/**
 * Proxy efetivo para o agente (com cache). Use limparCache() após trocar
 * a configuração.
 */
function obterProxy(proxyConfig) {
  if (cache === undefined) {
    cache = resolverProxy({ proxyConfig });
  }
  return cache;
}

function limparCache() {
  cache = undefined;
}

/**
 * Agente HTTPS (para https.request e para o WebSocket do tempo real),
 * ou undefined quando o host vai direto.
 */
function agenteHttps(proxy, host) {
  if (!proxy || deveIgnorar(host, proxy.ignorar)) return undefined;
  const { HttpsProxyAgent } = require('https-proxy-agent');
  return new HttpsProxyAgent(proxy.url);
}

/**
 * fetch que passa pelo proxy (undici). Sem proxy, devolve o fetch padrão.
 */
function criarFetch(proxy) {
  if (!proxy) return undefined;
  const { fetch: undiciFetch, ProxyAgent } = require('undici');
  const dispatcher = new ProxyAgent(proxy.url);

  return (entrada, init = {}) => {
    const url = typeof entrada === 'string' ? entrada : entrada.url || String(entrada);
    let host = '';
    try { host = new URL(url).hostname; } catch (_) { /* segue com proxy */ }
    if (deveIgnorar(host, proxy.ignorar)) {
      return globalThis.fetch(entrada, init);
    }
    const opcoes = { ...init, dispatcher };
    // Cabeçalhos de outra implementação de fetch viram objeto simples
    if (init.headers && typeof init.headers.forEach === 'function' && !Array.isArray(init.headers)) {
      const simples = {};
      init.headers.forEach((valor, chave) => { simples[chave] = valor; });
      opcoes.headers = simples;
    }
    return undiciFetch(url, opcoes);
  };
}

/**
 * Classe WebSocket que usa o proxy (para o Realtime do Supabase).
 */
function criarWebSocket(proxy, host) {
  const WebSocket = require('ws');
  const agent = agenteHttps(proxy, host);
  if (!agent) return WebSocket;

  return class WebSocketComProxy extends WebSocket {
    constructor(endereco, protocolos, opcoes) {
      super(endereco, protocolos, { ...(opcoes || {}), agent });
    }
  };
}

/**
 * Descrição segura para logs e para o painel (sem usuário e senha).
 */
function descrever(proxy) {
  if (!proxy) return null;
  try {
    const url = new URL(proxy.url);
    return { endereco: `${url.protocol}//${url.host}`, origem: proxy.origem };
  } catch (_) {
    return { endereco: '(inválido)', origem: proxy.origem };
  }
}

module.exports = {
  obterProxy,
  limparCache,
  resolverProxy,
  deveIgnorar,
  agenteHttps,
  criarFetch,
  criarWebSocket,
  descrever,
  // exportados para testes
  _interpretarNetsh: interpretarNetsh,
  _normalizarUrl: normalizarUrl,
};
