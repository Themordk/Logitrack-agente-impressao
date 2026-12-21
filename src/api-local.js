/**
 * LOGITRACK PRINT AGENT — Interface local (127.0.0.1:17890)
 *
 * Usada pelo aplicativo CORE LogiTrack - Agente de impressão (fase 2) para
 * mostrar o status e acionar o serviço. Só atende o próprio computador.
 *
 * Proteções:
 *   - escuta apenas em 127.0.0.1;
 *   - exige o cabeçalho X-LT-Token com o token gravado na pasta de dados;
 *   - recusa pedidos com cabeçalho Origin (vindos de páginas da internet
 *     abertas no navegador) e com Host diferente de 127.0.0.1/localhost
 *     (proteção contra DNS rebinding);
 *   - corpo JSON de no máximo 16 KB.
 *
 * Trocar a chave de um agente já ativado NÃO é feito por aqui: exige
 * permissão de administrador (o aplicativo executa o agente elevado com
 * --trocar-chave e depois chama /v1/recarregar). Por aqui, só a primeira
 * ativação, quando ainda não existe chave.
 *
 * Rotas (todas respondem JSON { ok, ... } ou { ok: false, codigo, mensagem }):
 *   GET  /v1/status
 *   POST /v1/ativar                 { chave }
 *   POST /v1/impressoras/procurar   { rede?: boolean }
 *   GET  /v1/impressoras/descobertas
 *   POST /v1/impressoras/teste      { impressoraId }
 *   POST /v1/impressoras/cadastrar  { nome, nome_sistema | endereco_ip, linguagem, … } → WMS
 *   POST /v1/recarregar
 */

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const { ARQUIVO_TOKEN_API, garantirPastas } = require('./paths');

const LIMITE_CORPO = 16 * 1024;

/**
 * Lê o token da interface local, criando um novo na primeira vez.
 */
function obterToken(arquivo = ARQUIVO_TOKEN_API) {
  try {
    const existente = fs.readFileSync(arquivo, 'utf8').trim();
    if (/^[a-f0-9]{64}$/.test(existente)) return existente;
  } catch (_) {
    // ainda não existe
  }
  garantirPastas();
  const token = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(arquivo, token, { encoding: 'utf8', mode: 0o644 });
  return token;
}

function iguais(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function responder(res, status, corpo) {
  const texto = JSON.stringify(corpo);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(texto),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(texto);
}

/**
 * Responde o resultado de uma ação. O campo "status" é só o código HTTP
 * sugerido pela ação e não vai no corpo.
 */
function responderAcao(res, r, statusErroPadrao) {
  const { status, ...corpo } = r || {};
  responder(res, corpo.ok ? 200 : (status || statusErroPadrao), corpo);
}

function erro(res, status, codigo, mensagem) {
  responder(res, status, { ok: false, codigo, mensagem });
}

function lerCorpo(req) {
  return new Promise((resolve, reject) => {
    let tamanho = 0;
    const partes = [];
    req.on('data', (parte) => {
      tamanho += parte.length;
      if (tamanho > LIMITE_CORPO) {
        reject(Object.assign(new Error('Corpo muito grande'), { status: 413 }));
        req.destroy();
        return;
      }
      partes.push(parte);
    });
    req.on('end', () => {
      if (partes.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(partes).toString('utf8')));
      } catch (_) {
        reject(Object.assign(new Error('JSON inválido'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

/**
 * Inicia a interface local.
 * @param {{ porta: number, token: string, acoes: object, log?: object }} opcoes
 *   acoes: { status(), ativar(chave), procurar({ rede }), descobertas(), teste(impressoraId), recarregar() }
 *   Cada ação devolve um objeto (ou Promise) já no formato da resposta.
 * @returns {Promise<http.Server>}
 */
function iniciarApiLocal({ porta, token, acoes, log = console }) {
  const hostsAceitos = new Set([`127.0.0.1:${porta}`, `localhost:${porta}`]);

  const servidor = http.createServer(async (req, res) => {
    try {
      const remoto = req.socket.remoteAddress || '';
      if (!['127.0.0.1', '::ffff:127.0.0.1', '::1'].includes(remoto)) {
        return erro(res, 403, 'SOMENTE_LOCAL', 'Acesso permitido apenas neste computador.');
      }
      if (!hostsAceitos.has(String(req.headers.host || '').toLowerCase())) {
        return erro(res, 403, 'HOST_INVALIDO', 'Pedido recusado.');
      }
      if (req.headers.origin) {
        return erro(res, 403, 'ORIGEM_RECUSADA', 'Pedidos de páginas da internet não são aceitos.');
      }
      if (!iguais(req.headers['x-lt-token'], token)) {
        return erro(res, 401, 'TOKEN_INVALIDO', 'Token da interface local ausente ou inválido.');
      }

      const rota = `${req.method} ${new URL(req.url, 'http://127.0.0.1').pathname}`;

      switch (rota) {
        case 'GET /v1/status':
          return responder(res, 200, { ok: true, ...(await acoes.status()) });

        case 'POST /v1/ativar': {
          const corpo = await lerCorpo(req);
          const r = await acoes.ativar(typeof corpo.chave === 'string' ? corpo.chave : '');
          return responderAcao(res, r, 400);
        }

        case 'POST /v1/impressoras/procurar': {
          const corpo = await lerCorpo(req);
          const r = await acoes.procurar({ rede: corpo.rede === true });
          return responderAcao(res, r, 500);
        }

        case 'GET /v1/impressoras/descobertas':
          return responder(res, 200, { ok: true, ...(await acoes.descobertas()) });

        case 'POST /v1/impressoras/teste': {
          const corpo = await lerCorpo(req);
          const r = await acoes.teste(typeof corpo.impressoraId === 'string' ? corpo.impressoraId : '');
          return responderAcao(res, r, 400);
        }

        case 'POST /v1/impressoras/cadastrar': {
          const corpo = await lerCorpo(req);
          const r = await acoes.cadastrarImpressora(corpo && typeof corpo === 'object' ? corpo : {});
          return responderAcao(res, r, 400);
        }

        case 'POST /v1/recarregar': {
          const r = await acoes.recarregar();
          return responderAcao(res, r, 500);
        }

        default:
          return erro(res, 404, 'ROTA_INEXISTENTE', 'Rota não encontrada.');
      }
    } catch (e) {
      if (e && e.status) return erro(res, e.status, 'PEDIDO_INVALIDO', e.message);
      log.error(`Interface local: ${e && e.message}`);
      return erro(res, 500, 'ERRO_INTERNO', 'Erro interno do agente. Veja os logs.');
    }
  });

  servidor.requestTimeout = 60000;
  servidor.headersTimeout = 10000;

  return new Promise((resolve, reject) => {
    servidor.once('error', reject);
    servidor.listen(porta, '127.0.0.1', () => {
      servidor.removeListener('error', reject);
      resolve(servidor);
    });
  });
}

module.exports = { iniciarApiLocal, obterToken };
