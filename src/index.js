/**
 * LOGITRACK PRINT AGENT — Ponto de entrada
 *
 * Modos de uso:
 *
 *   Serviço (sem argumentos, sem terminal — como o NSSM inicia):
 *     - migra a configuração da 1.0.0/1.1.0, se houver;
 *     - abre a interface local 127.0.0.1:17890 para o aplicativo;
 *     - sem chave: fica aguardando a ativação pelo aplicativo;
 *     - com chave: conecta ao WMS e processa a fila. Sem internet, tenta de
 *       novo sozinho (10 s, 20 s ... até 60 s) e nunca desiste;
 *     - desativado no WMS: para de buscar a fila e confere a cada 5 minutos.
 *
 *   Terminal (duplo clique no .exe): igual, mas pede a chave no terminal
 *   se ainda não houver uma.
 *
 *   Comandos (executam e saem):
 *     --status [--json]                 situação da configuração
 *     --descobrir [--rede] [--json]     lista as impressoras deste computador
 *     --imprimir-teste --impressora=NOME [--linguagem=EPL] [--lote=N [--um-a-um]] [--json]
 *     --testar-cifra [--json]           confere se este Windows grava a configuração cifrada
 *     --migrar [--de=PASTA] [--json]    importa a configuração antiga
 *     --trocar-chave --key=UUID [--json] [--resultado=ARQUIVO]  ativa com outra chave (administrador)
 *     --reset                           remove a configuração
 *     --install-service / --uninstall-service
 */

const args = process.argv.slice(2);
const tem = (...flags) => flags.some((f) => args.includes(f));
const valor = (prefixo) => {
  const a = args.find((x) => x.startsWith(prefixo));
  return a ? a.slice(prefixo.length) : null;
};

const FLAG_HELP = tem('--help', '-h');
const FLAG_STATUS = tem('--status', '-s');
const FLAG_RESET = tem('--reset');
const FLAG_INSTALL_SERVICE = tem('--install-service');
const FLAG_UNINSTALL_SERVICE = tem('--uninstall-service');
const FLAG_ACTIVATE = tem('--activate', '-a');
const FLAG_TROCAR_CHAVE = tem('--trocar-chave', '--somente-ativar');
const FLAG_DESCOBRIR = tem('--descobrir');
const FLAG_IMPRIMIR_TESTE = tem('--imprimir-teste');
const FLAG_TESTAR_CIFRA = tem('--testar-cifra');
const NOME_IMPRESSORA = valor('--impressora=');
const LINGUAGEM = valor('--linguagem=');
const FLAG_REDE = tem('--rede');
const FLAG_MIGRAR = tem('--migrar');
const FLAG_JSON = tem('--json');
const FLAG_KEY = valor('--key=');
const PASTA_MIGRACAO = valor('--de=');
// Arquivo onde gravar a resposta em JSON (troca de chave feita pelo aplicativo
// com permissão de administrador, que não consegue ler a saída do processo).
const ARQUIVO_RESULTADO = valor('--resultado=');

const TERMINAL = Boolean(process.stdin.isTTY && process.stdout.isTTY);
// Há uma janela de console (mesmo que a entrada não seja interativa)
const CONSOLE = Boolean(process.stdout.isTTY || process.stderr.isTTY || process.stdin.isTTY);
// Aberto com duplo clique: janela de console e nenhum argumento
const DUPLO_CLIQUE = CONSOLE && args.length === 0;

function imprimirJson(objeto) {
  process.stdout.write(`${JSON.stringify(objeto, null, 2)}\n`);
}

function gravarResultado(objeto) {
  if (!ARQUIVO_RESULTADO) return;
  try {
    fs.writeFileSync(ARQUIVO_RESULTADO, JSON.stringify(objeto), 'utf8');
  } catch (_) {
    // o aplicativo trata a falta do arquivo como erro desconhecido
  }
}

// ============================================================
// 1. MIGRAÇÃO — antes de carregar a configuração
// ============================================================

let relatorioMigracao = null;
if (!FLAG_HELP) {
  try {
    const { migrarSeNecessario } = require('./migracao');
    relatorioMigracao = migrarSeNecessario({ pastaOrigem: PASTA_MIGRACAO });
  } catch (err) {
    relatorioMigracao = { migrado: false, motivo: 'erro', erro: err.message };
  }
}

if (FLAG_MIGRAR) {
  const ok = relatorioMigracao && (relatorioMigracao.migrado || ['ja_configurado', 'nada_encontrado'].includes(relatorioMigracao.motivo));
  if (FLAG_JSON) {
    imprimirJson({ ok: Boolean(ok), ...relatorioMigracao });
  } else {
    console.log(descreverMigracao(relatorioMigracao));
  }
  process.exit(ok ? 0 : 1);
}

// ============================================================
// 2. MÓDULOS (dependem da configuração já migrada)
// ============================================================

const os = require('os');
const http = require('http');
const fs = require('fs');
const { config, validateConfig, precisaAtivacao, recarregarConfig } = require('./config');
const logger = require('./logger');
const estado = require('./estado');
const proxy = require('./proxy');
const LogiTrackPrintAgent = require('./agent');
const { AgenteDesativadoError } = LogiTrackPrintAgent;
const { ativarAgent, solicitarChaveApi, mensagemAtivacao } = require('./activation');
const { existeConfig, removerConfig, getConfigPath, carregarConfig } = require('./config-store');
const { iniciarApiLocal, obterToken } = require('./api-local');
const { procurarImpressoras, ultimaBusca } = require('./descoberta');
const { protegerPastaDados, liberarLeitura, ehElevado } = require('./acl');
const path = require('path');
const { PASTA_DADOS, ARQUIVO_TOKEN_API, ARQUIVO_DESCOBERTA } = require('./paths');

const ESPERA_DESATIVADO_MS = 5 * 60 * 1000;
const BUSCA_PERIODICA_MS = 6 * 60 * 60 * 1000;

let agent = null;
let servidorApi = null;
let tentativas = 0;
let timerNovaTentativa = null;
let timerBuscaPeriodica = null;
let ativando = false;
let reiniciando = false;

// ============================================================
// 3. FLUXO PRINCIPAL
// ============================================================

async function main() {
  if (FLAG_HELP) { exibirAjuda(); return sair(0); }
  if (FLAG_STATUS) { exibirStatus(); return sair(0); }
  if (FLAG_RESET) { executarReset(); return sair(0); }
  if (FLAG_INSTALL_SERVICE) { await require('./service-install').instalarServico(); return sair(0); }
  if (FLAG_UNINSTALL_SERVICE) { await require('./service-install').desinstalarServico(); return sair(0); }
  if (FLAG_DESCOBRIR) { return sair(await executarDescoberta()); }
  if (FLAG_IMPRIMIR_TESTE) { return sair(await executarImpressaoTeste()); }
  if (FLAG_TESTAR_CIFRA) { return sair(executarTesteCifra()); }
  if (FLAG_TROCAR_CHAVE) { return sair(await executarTrocaDeChave()); }

  await iniciarModoAgente();
}

async function iniciarModoAgente() {
  if (CONSOLE) exibirBanner();

  const elevado = ehElevado();
  logger.info(`Execução: console=${CONSOLE} entrada interativa=${TERMINAL} administrador=${elevado} logs=${logger.pastaLogs || 'só no console'}`);

  // Duplo clique sem permissão de administrador: pede a permissão ao
  // Windows (UAC) e abre de novo, já elevado. A pasta do ProgramData e o
  // serviço exigem administrador.
  if (DUPLO_CLIQUE && process.pkg && os.platform() === 'win32' && !elevado) {
    console.log('  Este programa precisa de permissão de administrador.');
    console.log('  Confirme na janela do Windows que vai aparecer.\n');
    if (await relancarComoAdministrador()) {
      saindo = true;
      return setTimeout(() => process.exit(0), 300);
    }
    console.error('  A permissão de administrador não foi concedida.');
    console.error('  Clique com o botão direito no programa e escolha "Executar como administrador".');
    return sair(1);
  }

  logger.info(`CORE LogiTrack - Agente de impressão ${config.version} · pasta de dados: ${PASTA_DADOS}`);
  if (relatorioMigracao && relatorioMigracao.migrado) {
    logger.info(descreverMigracao(relatorioMigracao));
  } else if (relatorioMigracao && relatorioMigracao.motivo && !['ja_configurado', 'nada_encontrado'].includes(relatorioMigracao.motivo)) {
    logger.error(descreverMigracao(relatorioMigracao));
  }
  estado.definir('migracao', relatorioMigracao && relatorioMigracao.migrado ? relatorioMigracao : null);

  const protecao = protegerPastaDados();
  if (!protecao.ok) logger.debug(`Permissões da pasta de dados não ajustadas: ${protecao.erro}`);

  estado.definir('proxy', proxy.descrever(proxy.obterProxy(config.proxyUrl)));

  await abrirInterfaceLocal();

  const querAtivar = precisaAtivacao() || FLAG_ACTIVATE || Boolean(FLAG_KEY);
  if (querAtivar && (FLAG_KEY || TERMINAL)) {
    const ativou = await ativarPeloTerminal();
    if (ativou) {
      recarregarConfig();
    } else if (TERMINAL) {
      return sair(1);
    }
  }

  if (precisaAtivacao()) {
    estado.definirFase('aguardando_ativacao', 'Informe a chave do agente no aplicativo.');
    logger.info('Agente sem chave: aguardando a ativação pelo aplicativo.');
    return;
  }

  const erros = validateConfig();
  if (erros.length > 0) {
    estado.definirFase('erro', `Configuração incompleta: ${erros.join(', ')}. Troque a chave do agente.`);
    logger.error(`Configuração incompleta: ${erros.join(', ')}`);
    if (TERMINAL) return sair(1);
    return;
  }

  iniciarAgente();
  buscarImpressorasEmSegundoPlano();
}

// ============================================================
// 4. CICLO DO AGENTE
// ============================================================

function agendarNovaTentativa(ms) {
  clearTimeout(timerNovaTentativa);
  timerNovaTentativa = setTimeout(() => iniciarAgente(), ms);
}

// Cada início recebe um número. Se outro início começar (recarregar,
// ativação), o anterior é descartado ao terminar, para nunca existirem dois
// agentes buscando a fila ao mesmo tempo.
let geracao = 0;

async function iniciarAgente() {
  clearTimeout(timerNovaTentativa);
  // Repete a busca a cada 6 h para a lista no WMS acompanhar impressoras ligadas depois
  // (também depois de ativar pelo aplicativo).
  if (!timerBuscaPeriodica) {
    timerBuscaPeriodica = setInterval(buscarImpressorasEmSegundoPlano, BUSCA_PERIODICA_MS);
    if (timerBuscaPeriodica.unref) timerBuscaPeriodica.unref();
  }
  const minhaGeracao = ++geracao;

  if (agent) {
    const anterior = agent;
    agent = null;
    await anterior.parar().catch(() => {});
  }
  if (minhaGeracao !== geracao) return;

  const atual = new LogiTrackPrintAgent({
    aoDesativar: () => {
      if (minhaGeracao !== geracao) return;
      logger.warn(`Nova verificação em ${ESPERA_DESATIVADO_MS / 60000} minutos.`);
      agendarNovaTentativa(ESPERA_DESATIVADO_MS);
    },
  });
  agent = atual;

  try {
    await atual.iniciar();
    if (minhaGeracao !== geracao) {
      await atual.parar().catch(() => {});
      return;
    }
    tentativas = 0;
  } catch (err) {
    await atual.parar().catch(() => {});
    if (minhaGeracao !== geracao) return;

    if (err instanceof AgenteDesativadoError) {
      estado.definirFase('desativado', err.message);
      logger.warn(`${err.message} Nova verificação em ${ESPERA_DESATIVADO_MS / 60000} minutos.`);
      return agendarNovaTentativa(ESPERA_DESATIVADO_MS);
    }

    tentativas++;
    const espera = Math.min(10000 * tentativas, 60000);
    estado.definirFase('sem_conexao', 'Sem conexão com o WMS. Tentando de novo.');
    logger.error(`Não foi possível iniciar (tentativa ${tentativas}): ${err.message}. Nova tentativa em ${espera / 1000} s.`);
    agendarNovaTentativa(espera);
  }
}

function buscarImpressorasEmSegundoPlano() {
  procurarImpressoras({ rede: false })
    .then((r) => {
      liberarLeitura(ARQUIVO_DESCOBERTA);
      if (agent) agent.registrarDescobertas(r).catch(() => {});
      const reais = r.impressoras.filter((i) => !i.virtual);
      logger.info(`Impressoras encontradas neste computador: ${reais.length}`);
      for (const i of reais) {
        const onde = i.tipo_conexao === 'REDE' ? `rede ${i.endereco_ip}:${i.porta_tcp}` : `USB/spooler (${i.porta || 'porta desconhecida'})`;
        logger.info(`  - ${i.nome_sistema} · ${onde} · linguagem sugerida: ${i.linguagem_sugerida || 'confirmar'}${i.observacao ? ` · ${i.observacao}` : ''}`);
      }
    })
    .catch((err) => logger.warn(`Busca de impressoras falhou: ${err.message}`));
}

// ============================================================
// 5. INTERFACE LOCAL (para o aplicativo)
// ============================================================

async function abrirInterfaceLocal() {
  let token;
  try {
    token = obterToken();
    liberarLeitura(ARQUIVO_TOKEN_API);
  } catch (err) {
    logger.error(`Não foi possível criar o token da interface local: ${err.message}`);
    return;
  }

  try {
    servidorApi = await iniciarApiLocal({ porta: config.apiPorta, token, acoes: acoesApi(), log: logger });
    logger.info(`Interface local ativa em 127.0.0.1:${config.apiPorta}`);
  } catch (err) {
    if (err.code === 'EADDRINUSE') {
      const msg = `Já existe um agente rodando neste computador (porta ${config.apiPorta} ocupada). Use o aplicativo ou pare o serviço antes de abrir outro.`;
      logger.error(msg);
      if (TERMINAL) console.error(`\n  ${msg}\n`);
      return sair(1);
    }
    logger.error(`Interface local não iniciou: ${err.message}`);
  }
}

function acoesApi() {
  return {
    status() {
      const e = estado.obter();
      return {
        versao: config.version,
        computador: os.hostname(),
        fase: e.fase,
        mensagem: e.mensagem,
        desde: e.desde,
        ultimoContato: e.ultimoContato,
        agente: precisaAtivacao() ? null : {
          id: config.agentId,
          nome: config.agentNome,
          tenantId: config.tenantId,
          armazemId: config.armazemId,
        },
        impressoras: e.impressoras,
        ultimasImpressoes: e.ultimasImpressoes.slice(0, 20),
        proxy: e.proxy,
        migracao: e.migracao,
      };
    },

    async ativar(chave) {
      if (!precisaAtivacao()) {
        return { ok: false, status: 409, codigo: 'JA_ATIVADO', mensagem: 'Este computador já tem um agente ativado. Para trocar a chave, use Trocar chave, que pede permissão de administrador.' };
      }
      if (ativando) {
        return { ok: false, status: 409, codigo: 'EM_ANDAMENTO', mensagem: 'A ativação já está em andamento.' };
      }
      ativando = true;
      try {
        const r = await ativarAgent(chave);
        if (!r.success) {
          logger.warn(`Ativação recusada: ${r.code}${r.error ? ` — ${r.error}` : ''}`);
          return { ok: false, status: r.code === 'NETWORK_ERROR' ? 503 : 400, codigo: r.code, mensagem: mensagemAtivacao(r.code, r.error, r.detalhe) };
        }
        recarregarConfig();
        proxy.limparCache();
        logger.info(`Agente ativado pelo aplicativo: ${r.agent?.nome || config.agentId}`);
        iniciarAgente();
        return {
          ok: true,
          mensagem: 'Agente ativado.',
          agente: { id: r.agent?.id, nome: r.agent?.nome, impressorasCadastradas: r.agent?.impressoras?.length || 0 },
        };
      } finally {
        ativando = false;
      }
    },

    async procurar({ rede }) {
      try {
        // Junto com a busca no Windows, relê do WMS quais estão cadastradas e
        // ativas, para a tela não mostrar uma impressora já desativada.
        const [r] = await Promise.all([
          procurarImpressoras({ rede }),
          agent && agent.isRunning ? agent.recarregarConfiguracao({ forcar: true }).catch(() => {}) : null,
        ]);
        liberarLeitura(ARQUIVO_DESCOBERTA);
        if (agent) agent.registrarDescobertas(r).catch(() => {});
        logger.info(`Busca de impressoras pelo aplicativo: ${r.impressoras.length} encontrada(s)${rede ? ', com busca na rede' : ''}`);
        return { ok: true, ...r };
      } catch (err) {
        logger.error(`Busca de impressoras falhou: ${err.message}`);
        return { ok: false, status: 500, codigo: 'FALHA_NA_BUSCA', mensagem: 'Não foi possível listar as impressoras deste computador.' };
      }
    },

    descobertas() {
      return ultimaBusca() || { quando: null, impressoras: [], rede: { pesquisada: false, encontrados: 0 } };
    },

    async teste(impressoraId) {
      if (!agent || !agent.isRunning) {
        return { ok: false, status: 409, codigo: 'AGENTE_PARADO', mensagem: 'O agente não está conectado ao WMS.' };
      }
      return agent.imprimirTeste(impressoraId);
    },

    async cadastrarImpressora(dados) {
      if (!agent || !agent.isRunning) {
        return { ok: false, status: 409, codigo: 'AGENTE_PARADO', mensagem: 'O agente não está conectado ao WMS. Espere conectar e tente de novo.' };
      }
      return agent.cadastrarImpressora(dados);
    },

    async recarregar() {
      if (reiniciando) {
        return { ok: false, status: 409, codigo: 'EM_ANDAMENTO', mensagem: 'O agente já está reiniciando.' };
      }
      reiniciando = true;
      try {
        if (!recarregarConfig()) {
          return { ok: false, status: 409, codigo: 'SEM_CONFIGURACAO', mensagem: 'Nenhuma chave ativada neste computador.' };
        }
        proxy.limparCache();
        estado.definir('proxy', proxy.descrever(proxy.obterProxy(config.proxyUrl)));
        logger.info('Configuração recarregada a pedido do aplicativo.');
        iniciarAgente();
        return { ok: true, mensagem: 'Configuração recarregada.' };
      } finally {
        reiniciando = false;
      }
    },
  };
}

// ============================================================
// 6. COMANDOS
// ============================================================

async function ativarPeloTerminal() {
  let chave = FLAG_KEY;
  if (!chave && TERMINAL) chave = await solicitarChaveApi();
  if (!chave) {
    console.error('\n  Nenhuma chave de ativação informada.\n');
    return false;
  }

  console.log('\n  Conectando ao WMS...');
  const r = await ativarAgent(chave);
  if (!r.success) {
    console.error(`\n  Falha na ativação: ${mensagemAtivacao(r.code, r.error, r.detalhe)}\n`);
    return false;
  }

  console.log('');
  console.log('  Agente ativado.');
  console.log(`  Agente: ${r.agent?.nome || 'N/A'}`);
  console.log(`  Impressoras cadastradas: ${r.agent?.impressoras?.length || 0}`);
  console.log(`  Configuração: ${r.configPath} (${r.configMethod})`);
  console.log('');
  return true;
}

/**
 * Troca de chave a partir do aplicativo (executado com permissão de
 * administrador). Grava a configuração nova e pede ao serviço em execução
 * que a recarregue.
 */
async function executarTrocaDeChave() {
  if (!FLAG_KEY) {
    const saida = { ok: false, codigo: 'FORMATO_INVALIDO', mensagem: mensagemAtivacao('FORMATO_INVALIDO') };
    gravarResultado(saida);
    FLAG_JSON ? imprimirJson(saida) : console.error(`\n  ${saida.mensagem}\n`);
    return 1;
  }

  const r = await ativarAgent(FLAG_KEY);
  if (!r.success) {
    const saida = { ok: false, codigo: r.code, mensagem: mensagemAtivacao(r.code, r.error, r.detalhe) };
    gravarResultado(saida);
    FLAG_JSON ? imprimirJson(saida) : console.error(`\n  ${saida.mensagem}\n`);
    return 1;
  }

  const servicoAvisado = await avisarServico('/v1/recarregar');
  const saida = {
    ok: true,
    mensagem: 'Chave trocada.',
    agente: { id: r.agent?.id, nome: r.agent?.nome, impressorasCadastradas: r.agent?.impressoras?.length || 0 },
    servicoRecarregado: servicoAvisado,
  };
  gravarResultado(saida);
  FLAG_JSON ? imprimirJson(saida) : console.log(`\n  Chave trocada. Agente: ${saida.agente.nome || saida.agente.id}.${servicoAvisado ? ' O serviço já está usando a nova chave.' : ' Reinicie o serviço para usar a nova chave.'}\n`);
  return 0;
}

function avisarServico(rota) {
  return new Promise((resolve) => {
    let token;
    try {
      token = fs.readFileSync(ARQUIVO_TOKEN_API, 'utf8').trim();
    } catch (_) {
      return resolve(false);
    }
    const req = http.request({
      host: '127.0.0.1',
      port: config.apiPorta,
      path: rota,
      method: 'POST',
      headers: { 'X-LT-Token': token, 'Content-Type': 'application/json', 'Content-Length': 2 },
      timeout: 5000,
    }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.end('{}');
  });
}

async function executarDescoberta() {
  try {
    const r = await procurarImpressoras({ rede: FLAG_REDE });
    if (FLAG_JSON) {
      imprimirJson({ ok: true, ...r });
      return 0;
    }
    console.log('');
    console.log(`  Impressoras encontradas em ${r.computador}:`);
    for (const i of r.impressoras) {
      const onde = i.tipo_conexao === 'REDE' ? `${i.endereco_ip}:${i.porta_tcp}` : (i.porta || '');
      console.log(`  - ${i.nome_sistema || '(sem nome)'} | ${i.tipo_conexao} ${onde} | linguagem: ${i.linguagem_sugerida || 'confirmar'}${i.observacao ? ` | ${i.observacao}` : ''}`);
    }
    if (r.rede.pesquisada) console.log(`\n  Busca na rede: ${r.rede.encontrados} equipamento(s) com a porta 9100 aberta.`);
    console.log('');
    return 0;
  } catch (err) {
    FLAG_JSON ? imprimirJson({ ok: false, mensagem: err.message }) : console.error(`\n  Busca falhou: ${err.message}\n`);
    return 1;
  }
}

/** Confere a cifra da configuração (DPAPI) sem ativar nem mudar nada. */
function executarTesteCifra() {
  const r = require('./config-store').testarCifra();
  if (FLAG_JSON) {
    imprimirJson(r);
  } else if (r.ok) {
    console.log(`\n  A configuração pode ser gravada cifrada neste computador (por ${r.caminho}).\n`);
  } else {
    console.error(`\n  Este computador não conseguiu cifrar a configuração: ${r.mensagem}\n`);
  }
  return r.ok ? 0 : 1;
}

/**
 * Imprime a etiqueta de teste numa impressora do Windows, sem passar pelo
 * WMS. Serve para diagnóstico no cliente e para o teste do executável.
 */
async function executarImpressaoTeste() {
  const responder = (ok, mensagem) => {
    FLAG_JSON ? imprimirJson({ ok, mensagem }) : (ok ? console.log(`\n  ${mensagem}\n`) : console.error(`\n  ${mensagem}\n`));
    return ok ? 0 : 1;
  };
  if (!NOME_IMPRESSORA) return responder(false, 'Informe a impressora: --impressora="nome no Windows".');
  const linguagem = (LINGUAGEM || 'ZPL').toUpperCase();
  if (!['ZPL', 'EPL', 'TSPL'].includes(linguagem)) return responder(false, 'Linguagem deve ser ZPL, EPL ou TSPL.');

  const { enviarParaImpressora, enviarLoteParaImpressora } = require('./printer');
  const { gerarEtiquetaTeste } = require('./etiqueta-teste');
  const impressora = { nome: NOME_IMPRESSORA, nome_sistema: NOME_IMPRESSORA, tipo_conexao: 'USB', linguagem };
  const comando = gerarEtiquetaTeste(linguagem, { impressora: NOME_IMPRESSORA, agente: require('os').hostname() });

  // --lote=N: N etiquetas numeradas, mandadas como uma leva (mede o tempo);
  // com --um-a-um, cada uma abre o spooler sozinha, como na 1.2.0.
  const lote = Math.min(Math.max(parseInt(valor('--lote=') || '0', 10) || 0, 0), 500);
  if (lote > 0) {
    const itens = Array.from({ length: lote }, (_, i) => ({ comando: comando.replace('CORE LogiTrack', `CORE LogiTrack #${String(i + 1).padStart(3, '0')}`) }));
    const inicio = Date.now();
    let ok = 0;
    const falhas = [];
    if (tem('--um-a-um')) {
      for (const item of itens) {
        const r = await enviarParaImpressora(impressora, item.comando);
        if (r.success) ok++; else falhas.push(r.message);
      }
    } else {
      await enviarLoteParaImpressora(impressora, itens, (_, r) => { if (r.success) ok++; else falhas.push(r.message); });
    }
    const ms = Date.now() - inicio;
    const modo = tem('--um-a-um') ? 'uma a uma' : 'em lote';
    const resumo = `${ok} de ${lote} etiquetas (${linguagem}) enviadas ${modo} para "${NOME_IMPRESSORA}" em ${(ms / 1000).toFixed(2)} s (${Math.round(ms / lote)} ms por etiqueta).`;
    if (FLAG_JSON) { imprimirJson({ ok: ok === lote, mensagem: resumo, ms, quantidade: lote, enviadas: ok, falhas: falhas.slice(0, 3) }); return ok === lote ? 0 : 1; }
    return responder(ok === lote, ok === lote ? resumo : `${resumo} Primeira falha: ${falhas[0]}`);
  }

  const r = await enviarParaImpressora(impressora, comando);
  return responder(r.success, r.success ? `Etiqueta de teste (${linguagem}) enviada para "${NOME_IMPRESSORA}".` : r.message);
}

function executarReset() {
  if (existeConfig()) {
    removerConfig();
    console.log('\n  Configuração removida. Abra o agente de novo para ativar com uma nova chave.\n');
  } else {
    console.log('\n  Nenhuma configuração encontrada para remover.\n');
  }
}

// ============================================================
// 7. ENCERRAMENTO
// ============================================================

let saindo = false;

function sair(codigo) {
  if (saindo) return;
  saindo = true;

  // Com duplo clique, a janela do Windows fecharia antes de a pessoa ler o
  // erro. Mantém aberta até apertar Enter.
  if (DUPLO_CLIQUE && codigo !== 0) {
    if (logger.pastaLogs) console.error(`\n  Log desta execução: ${logger.pastaLogs}`);
    console.error('\n  Pressione Enter para fechar esta janela.');
    // Se a entrada não for interativa, fecha sozinha depois de 2 minutos
    setTimeout(() => process.exit(codigo), 120000);
    try {
      process.stdin.resume();
      process.stdin.once('data', () => process.exit(codigo));
    } catch (_) { /* sem entrada: espera o tempo acima */ }
    return;
  }

  // Dá tempo para o logger gravar em disco
  setTimeout(() => process.exit(codigo), 300);
}

async function shutdown(sinal) {
  logger.info(`Sinal ${sinal} recebido — encerrando...`);
  clearTimeout(timerNovaTentativa);
  if (servidorApi) servidorApi.close();
  if (agent) await agent.parar().catch((err) => logger.error(`Erro ao parar o agente: ${err.message}`));
  sair(0);
}

/**
 * Abre este mesmo executável de novo, com permissão de administrador (UAC).
 * Devolve false se a pessoa recusar ou o Windows não permitir.
 */
async function relancarComoAdministrador() {
  const ajudante = require('./ajudante');
  if (ajudante.disponivel()) {
    const r = await ajudante.executar(
      ['elevar', '--exe', process.execPath, '--pasta', path.dirname(process.execPath), '--sem-esperar'],
      { timeout: 120000 }
    );
    if (r.ok && r.stdout.startsWith('SAIDA:')) return true;
    if (r.stdout === 'CANCELADO') {
      logger.warn('Elevação recusada pela pessoa');
      return false;
    }
    logger.warn(`Elevação pelo ${ajudante.NOME} falhou: ${r.stdout || r.erro} — tentando pelo PowerShell`);
  }
  const { executar } = require('./powershell');
  const r = await executar(
    "$ErrorActionPreference = 'Stop'\nStart-Process -FilePath $env:LT_EXE -WorkingDirectory $env:LT_DIR -Verb RunAs",
    { env: { LT_EXE: process.execPath, LT_DIR: path.dirname(process.execPath) }, timeout: 120000 }
  );
  if (!r.ok) logger.warn(`Elevação recusada ou falhou: ${r.stderr || r.erro}`);
  return r.ok;
}

// Se nada mais mantiver o processo vivo, a janela fecharia calada. Com
// duplo clique, explica o motivo e espera.
process.on('beforeExit', () => {
  if (DUPLO_CLIQUE && !saindo) {
    const e = estado.obter();
    console.error(`\n  O agente parou${e.mensagem ? `: ${e.mensagem}` : '.'}`);
    logger.warn(`Processo sem tarefas ativas (fase: ${e.fase}).`);
    sair(1);
  }
});

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

process.on('uncaughtException', (err) => {
  // Estado desconhecido: encerra e deixa o serviço (NSSM) reiniciar em 10 s.
  if (CONSOLE) console.error(`\n  Erro inesperado: ${err.message}`);
  try {
    logger.error(`Erro não capturado: ${err.message}`);
    logger.error(err.stack);
  } catch (_) { /* logger indisponível */ }
  sair(1);
});

process.on('unhandledRejection', (motivo) => {
  logger.error(`Promise rejeitada não tratada: ${motivo && motivo.message ? motivo.message : motivo}`);
});

// ============================================================
// 8. TEXTOS
// ============================================================

function descreverMigracao(r) {
  if (!r) return 'Migração: não executada.';
  if (r.migrado) {
    const extras = [
      r.envApagado ? 'arquivo .env com a senha em texto puro apagado' : null,
      r.antigoRenomeado ? 'configuração antiga renomeada' : null,
    ].filter(Boolean).join('; ');
    return `Migração: configuração da versão anterior importada de ${r.pasta} (${r.origem})${extras ? ` — ${extras}` : ''}.`;
  }
  const motivos = {
    ja_configurado: 'Migração: não necessária (configuração já está na pasta de dados).',
    nada_encontrado: 'Migração: nenhuma configuração antiga encontrada.',
  };
  return motivos[r.motivo] || `Migração falhou (${r.motivo}${r.erro ? `: ${r.erro}` : ''}). A instalação antiga continua como estava.`;
}

function exibirBanner() {
  console.log('');
  console.log(`  CORE LogiTrack - Agente de impressão ${config.version}`);
  console.log('  ─────────────────────────────────────────────');
  console.log('');
}

function exibirStatus() {
  const base = { versao: config.version, pastaDados: PASTA_DADOS, configuracao: getConfigPath() };
  if (!existeConfig()) {
    const saida = { ...base, ativado: false };
    if (FLAG_JSON) return imprimirJson(saida);
    console.log(`\n  Versão ${config.version}\n  Estado: não ativado\n  Pasta de dados: ${PASTA_DADOS}\n`);
    return;
  }

  const r = carregarConfig();
  const saida = r.success
    ? { ...base, ativado: true, agente: r.config.AGENT_NOME || r.config.AGENT_ID, ativadoEm: r.config.ATIVADO_EM || null, metodo: r.method, migradoDe: r.config.MIGRADO_DE || null }
    : { ...base, ativado: false, erro: r.error };
  if (FLAG_JSON) return imprimirJson(saida);

  console.log('');
  console.log(`  Versão ${config.version}`);
  if (r.success) {
    console.log(`  Estado: ativado`);
    console.log(`  Agente: ${saida.agente}`);
    console.log(`  Ativado em: ${saida.ativadoEm || 'N/A'}`);
    if (saida.migradoDe) console.log(`  Migrado de: ${saida.migradoDe}`);
    console.log(`  Configuração: ${getConfigPath()} (${r.method})`);
  } else {
    console.log(`  Estado: configuração existe mas não pode ser lida (${r.error})`);
  }
  console.log('');
}

function exibirAjuda() {
  console.log(`
  CORE LogiTrack - Agente de impressão

  Uso: LogiTrackPrintAgent.exe [opções]

  Sem opções: inicia o agente (no terminal, pede a chave se ainda não houver).

  Opções:
    --key=UUID                Ativa com a chave informada e inicia
    --activate, -a            Força nova ativação no terminal
    --trocar-chave --key=UUID Troca a chave e avisa o serviço (administrador)
      [--resultado=ARQUIVO]   grava a resposta em JSON nesse arquivo
    --descobrir [--rede]      Lista as impressoras deste computador
    --imprimir-teste --impressora=NOME [--linguagem=ZPL|EPL|TSPL] [--lote=N [--um-a-um]]
                              Imprime a etiqueta de teste sem passar pelo WMS
    --testar-cifra            Confere se este Windows grava a configuração cifrada
    --migrar [--de=PASTA]     Importa a configuração da versão 1.0.0/1.1.0
    --status, -s              Mostra a situação da configuração
    --reset                   Remove a configuração
    --install-service         Instala o serviço do Windows (administrador)
    --uninstall-service       Remove o serviço do Windows (administrador)
    --json                    Saída em JSON (status, descobrir, imprimir-teste, testar-cifra, migrar, trocar-chave)
    --help, -h                Mostra esta ajuda
`);
}

main().catch((err) => {
  console.error(`Erro fatal: ${err.message}`);
  try { logger.error(`Erro fatal: ${err.stack || err.message}`); } catch (_) { /* logger indisponível */ }
  sair(1);
});
