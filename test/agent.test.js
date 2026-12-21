/**
 * Ciclo do agente com o Supabase e as impressoras simulados.
 */
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const fs = require('fs');

process.env.LT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-agente-'));
process.env.LOG_LEVEL = 'error';

// ---- simulações (antes de carregar o agente) ----
const respostas = {
  obter_config_impressao: { success: true, tenant_id: 't', armazem_id: 'a', impressoras: [{ id: 'imp1', nome: 'Zebra Teste', tipo_conexao: 'USB', nome_sistema: 'Zebra', linguagem: 'EPL' }], templates: [] },
  registrar_heartbeat_agent: { success: true },
  buscar_jobs_pendentes: { success: true, jobs: [] },
};
let atrasoInit = 0;
const chamadasRpc = [];
const falhasRpc = {};
const clientesFechados = [];
const enviados = [];

function simular(caminho, exportacoes) {
  const resolvido = require.resolve(caminho);
  require.cache[resolvido] = { id: resolvido, filename: resolvido, loaded: true, exports: exportacoes };
}

const canaisAbertos = [];
const canal = (nome) => {
  const c = { nome, filtros: [], callbacks: [], on(_t, filtro, cb) { this.filtros.push(filtro); this.callbacks.push(cb); return this; }, subscribe() { return this; } };
  canaisAbertos.push(c);
  return c;
};
simular('../src/supabase', {
  initSupabase: async () => {
    await new Promise((r) => setTimeout(r, atrasoInit));
    return { nome: `cliente-${Date.now()}`, channel: canal, removeChannel() {} };
  },
  encerrarSupabase: async (cliente) => { clientesFechados.push(cliente); },
  callRpc: async (nome, params) => {
    chamadasRpc.push({ nome, params });
    if (falhasRpc[nome]) throw new Error(falhasRpc[nome]);
    return respostas[nome] || { success: true };
  },
  getClient: () => null,
});
simular('../src/printer', {
  verificarTodasImpressoras: async (lista) => lista.map((i) => ({ impressora_id: i.id, status: 'ONLINE' })),
  enviarParaImpressora: async (imp, comando) => { enviados.push({ imp: imp.nome, comando }); return { success: true, message: 'ok' }; },
  nomeSeguro: () => true,
});

const Agente = require('../src/agent');
const estado = require('../src/estado');

test('inicia, publica as impressoras e fica conectado', async () => {
  const a = new Agente();
  await a.iniciar();
  assert.strictEqual(a.isRunning, true);
  assert.strictEqual(estado.obter().fase, 'conectado');
  assert.deepStrictEqual(estado.obter().impressoras.map((i) => [i.nome, i.status]), [['Zebra Teste', 'ONLINE']]);
  await a.parar();
  assert.strictEqual(a.isRunning, false);
  assert.strictEqual(a.pollingTimer, null);
});

test('parar durante o início cancela e fecha só o próprio cliente', async () => {
  atrasoInit = 50;
  const a = new Agente();
  const inicio = a.iniciar();
  await a.parar(); // antes de o cliente existir
  await assert.rejects(inicio, /Início cancelado/);
  assert.strictEqual(a.isRunning, false);
  assert.strictEqual(a.pollingTimer, null);
  atrasoInit = 0;
});

test('WMS desativou o agente: para e avisa', async () => {
  let avisado = 0;
  const a = new Agente({ aoDesativar: () => { avisado++; } });
  await a.iniciar();
  respostas.buscar_jobs_pendentes = { success: false, error: 'x', codigo: 'AGENT_NAO_AUTORIZADO' };
  await a.processarJobsPendentes();
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(a.isRunning, false);
  assert.strictEqual(avisado, 1);
  assert.strictEqual(estado.obter().fase, 'desativado');
  respostas.buscar_jobs_pendentes = { success: true, jobs: [] };
});

test('desativado já no início: erro próprio', async () => {
  respostas.obter_config_impressao = { success: false, codigo: 'AGENT_NAO_AUTORIZADO' };
  const a = new Agente();
  await assert.rejects(a.iniciar(), (e) => e instanceof Agente.AgenteDesativadoError);
  respostas.obter_config_impressao = { success: true, tenant_id: 't', armazem_id: 'a', impressoras: [{ id: 'imp1', nome: 'Zebra Teste', tipo_conexao: 'USB', nome_sistema: 'Zebra', linguagem: 'EPL' }], templates: [] };
});

test('etiqueta de teste usa a linguagem da impressora e entra no histórico', async () => {
  const a = new Agente();
  await a.iniciar();
  const r = await a.imprimirTeste('imp1');
  assert.strictEqual(r.ok, true);
  assert.match(enviados.at(-1).comando, /\r\nP1\r\n$/); // EPL
  assert.strictEqual(estado.obter().ultimasImpressoes[0].teste, true);
  const inexistente = await a.imprimirTeste('nao-existe');
  assert.strictEqual(inexistente.codigo, 'IMPRESSORA_INATIVA');
  await a.parar();
});

test('impressora cadastrada depois do início: recarrega e imprime', async () => {
  const a = new Agente();
  await a.iniciar();
  respostas.obter_config_impressao = {
    ...respostas.obter_config_impressao,
    impressoras: [...respostas.obter_config_impressao.impressoras, { id: 'imp-nova', nome: 'ilha-rec', tipo_conexao: 'USB', nome_sistema: 'ilha-rec', linguagem: 'ZPL' }],
  };
  respostas.obter_template_renderizado = { success: true, comando: '^XA^XZ', linguagem: 'ZPL' };
  const r = await a.processarJob({ id: 'job-1', impressora_id: 'imp-nova', template_id: 'tpl', dados: {}, tentativa: 1 });
  assert.notStrictEqual(r.erro_mensagem, 'Impressora não encontrada na configuração do agent');
  assert.ok(a.impressorasMap['imp-nova'], 'a impressora nova deveria estar no mapa');
  await a.parar();
});

test('cadastra impressora no WMS só com os campos conhecidos e recarrega a lista', async () => {
  const a = new Agente();
  await a.iniciar();
  const antes = respostas.obter_config_impressao;
  respostas.rpc_agente_cadastrar_impressora = { success: true, mensagem: 'Impressora zebra cadastrada no WMS.', impressora: { id: 'imp-cad', nome: 'zebra', codigo: 'ZEBRA' } };
  respostas.obter_config_impressao = { ...antes, impressoras: [...antes.impressoras, { id: 'imp-cad', nome: 'zebra', tipo_conexao: 'USB', nome_sistema: 'zebra', linguagem: 'EPL' }] };
  chamadasRpc.length = 0;
  const r = await a.cadastrarImpressora({ nome: 'zebra', nome_sistema: 'zebra', linguagem: 'EPL', largura_mm: 100, tenant_id: 'outro', agent_id: 'outro' });
  assert.strictEqual(r.ok, true);
  const chamada = chamadasRpc.find((c) => c.nome === 'rpc_agente_cadastrar_impressora');
  assert.deepStrictEqual(Object.keys(chamada.params.p_dados).sort(), ['largura_mm', 'linguagem', 'nome', 'nome_sistema']);
  assert.ok(a.impressorasMap['imp-cad'], 'a lista deveria ser recarregada');
  respostas.obter_config_impressao = antes;
  await a.parar();
});

test('cadastro: recusa do WMS e WMS sem a função viram mensagens claras', async () => {
  const a = new Agente();
  await a.iniciar();
  respostas.rpc_agente_cadastrar_impressora = { success: false, codigo: 'IMPRESSORA_JA_CADASTRADA', mensagem: 'Esta impressora já está cadastrada no WMS como zebra.' };
  let r = await a.cadastrarImpressora({ nome: 'zebra', nome_sistema: 'zebra', linguagem: 'EPL' });
  assert.deepStrictEqual([r.ok, r.status, r.codigo], [false, 409, 'IMPRESSORA_JA_CADASTRADA']);
  falhasRpc.rpc_agente_cadastrar_impressora = 'Could not find the function public.rpc_agente_cadastrar_impressora(p_agent_id, p_dados) in the schema cache';
  r = await a.cadastrarImpressora({ nome: 'zebra', nome_sistema: 'zebra', linguagem: 'EPL' });
  assert.strictEqual(r.codigo, 'FUNCAO_INDISPONIVEL');
  assert.match(r.mensagem, /Configurações de Impressão/);
  delete falhasRpc.rpc_agente_cadastrar_impressora;
  await a.parar();
});

test('impressora desativada no WMS: some da lista e o teste avisa sem imprimir', async () => {
  const a = new Agente();
  await a.iniciar();
  const antes = respostas.obter_config_impressao;
  assert.ok(a.impressorasMap.imp1);
  // desativada no WMS: a configuração deixa de trazer a impressora
  respostas.obter_config_impressao = { ...antes, impressoras: [] };
  enviados.length = 0;
  const r = await a.imprimirTeste('imp1');
  assert.deepStrictEqual([r.ok, r.codigo], [false, 'IMPRESSORA_INATIVA']);
  assert.strictEqual(enviados.length, 0, 'não pode mandar para a impressora');
  assert.deepStrictEqual(estado.obter().impressoras, []);
  respostas.obter_config_impressao = antes;
  await a.parar();
});

test('Realtime de impressoras: canal só deste agente e recarga ao receber mudança', async (t) => {
  const { config } = require('../src/config');
  const idAntes = config.agentId;
  config.agentId = 'ag-teste';
  canaisAbertos.length = 0;
  const a = new Agente();
  t.after(async () => { config.agentId = idAntes; await a.parar(); });
  await a.iniciar();
  const c = canaisAbertos.find((x) => x.nome === 'impressora_agent');
  assert.ok(c, 'deveria abrir o canal de impressoras');
  assert.strictEqual(c.filtros[0].table, 'impressora');
  assert.strictEqual(c.filtros[0].filter, 'agent_id=eq.ag-teste');
  const antes = respostas.obter_config_impressao;
  respostas.obter_config_impressao = { ...antes, impressoras: [] };
  c.callbacks[0]({ eventType: 'UPDATE', new: { nome: 'Zebra Teste', ativo: false } });
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(a.impressorasMap.imp1, undefined);
  respostas.obter_config_impressao = antes;
  await a.parar();
});

test('impressoras encontradas: guarda antes de conectar, envia só campos conhecidos e para se o WMS não tem a função', async () => {
  const a = new Agente();
  const busca = {
    impressoras: [
      { nome_sistema: 'zebra', driver: 'ZDesigner', porta: 'USB006', tipo_conexao: 'USB', linguagem_sugerida: 'EPL', etiqueta: true, virtual: false, status_windows: 'Normal', tenant_id: 'outro' },
      { nome_sistema: null, tipo_conexao: 'REDE', endereco_ip: '192.168.1.90', porta_tcp: 9100 },
    ],
  };
  chamadasRpc.length = 0;
  let r = await a.registrarDescobertas(busca);
  assert.strictEqual(r.codigo, 'AGENTE_PARADO');
  assert.ok(!chamadasRpc.some((c) => c.nome === 'registrar_impressoras_descobertas'));

  respostas.registrar_impressoras_descobertas = { success: true, registradas: 2 };
  await a.iniciar();
  await new Promise((res) => setImmediate(res));
  const enviada = chamadasRpc.find((c) => c.nome === 'registrar_impressoras_descobertas');
  assert.ok(enviada, 'a busca guardada deveria ir ao conectar');
  assert.strictEqual(enviada.params.p_impressoras.length, 2);
  assert.deepStrictEqual(Object.keys(enviada.params.p_impressoras[0]).sort(),
    ['driver', 'etiqueta', 'linguagem_sugerida', 'nome_sistema', 'porta', 'tipo_conexao', 'virtual']);
  assert.deepStrictEqual(enviada.params.p_impressoras[1], { tipo_conexao: 'REDE', endereco_ip: '192.168.1.90', porta_tcp: 9100 });
  assert.strictEqual(a.descobertasPendentes, null);

  falhasRpc.registrar_impressoras_descobertas = 'Could not find the function public.registrar_impressoras_descobertas in the schema cache';
  r = await a.registrarDescobertas(busca);
  assert.strictEqual(r.codigo, 'FUNCAO_INDISPONIVEL');
  chamadasRpc.length = 0;
  r = await a.registrarDescobertas(busca);
  assert.strictEqual(r.codigo, 'FUNCAO_INDISPONIVEL');
  assert.ok(!chamadasRpc.some((c) => c.nome === 'registrar_impressoras_descobertas'), 'não deve insistir sem a função');
  delete falhasRpc.registrar_impressoras_descobertas;

  const b = new Agente();
  await b.iniciar();
  falhasRpc.registrar_impressoras_descobertas = 'fetch failed';
  r = await b.registrarDescobertas(busca);
  assert.strictEqual(r.codigo, 'SEM_CONEXAO');
  assert.strictEqual(b.descobertasPendentes, busca, 'sem conexão guarda para tentar depois');
  delete falhasRpc.registrar_impressoras_descobertas;
  await a.parar();
  await b.parar();
});
