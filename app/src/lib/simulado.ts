/**
 * Dados simulados para ver as telas no navegador (npm run dev), sem o
 * aplicativo nem o serviço. Nunca roda dentro do aplicativo instalado.
 */
import type { DadosCadastro, Descoberta, ImpressoraWms, RespostaAcao, StatusAgente, StatusGeral } from './tipos';

const cenario = typeof window !== 'undefined'
  ? new URLSearchParams(window.location.search).get('cenario') || 'painel'
  : 'painel';

const agora = Date.now();
const haMin = (m: number) => new Date(agora - m * 60000).toISOString();

let ativado = cenario !== 'ativacao';
const cadastradasAqui: ImpressoraWms[] = [];

const descoberta: Descoberta = {
  quando: haMin(1),
  computador: 'ESTOQUE-01',
  rede: { pesquisada: false, encontrados: 0 },
  impressoras: [
    { nome_sistema: 'zebra', driver: 'ZDesigner TLP 2844', porta: 'USB006', tipo_conexao: 'USB', endereco_ip: null, porta_tcp: null, linguagem_sugerida: 'EPL', compartilhada: false, virtual: false, nome_permitido: true, etiqueta: true, status_windows: 'Normal', observacao: null },
    { nome_sistema: 'ILHA-REC', driver: 'ELGIN L42PRO', porta: 'Cloud TCP/IP Port', tipo_conexao: 'REDE', endereco_ip: '192.168.1.80', porta_tcp: 9100, linguagem_sugerida: null, compartilhada: false, virtual: false, nome_permitido: true, etiqueta: true, status_windows: 'Normal', observacao: 'Confirme a linguagem (ZPL, EPL ou TSPL) no cadastro.' },
    { nome_sistema: 'EPSON L3250 Series', driver: 'EPSON L3250 Series', porta: 'USB005', tipo_conexao: 'USB', endereco_ip: null, porta_tcp: null, linguagem_sugerida: null, compartilhada: false, virtual: false, nome_permitido: true, etiqueta: false, status_windows: 'Normal', observacao: 'Não parece impressora de etiquetas (jato de tinta, laser ou cupom).' },
    { nome_sistema: 'Microsoft Print to PDF', driver: 'Microsoft Print To PDF', porta: 'PORTPROMPT:', tipo_conexao: 'USB', endereco_ip: null, porta_tcp: null, linguagem_sugerida: null, compartilhada: false, virtual: true, nome_permitido: true, etiqueta: false, status_windows: 'Normal', observacao: 'Impressora virtual.' },
  ],
};

function agente(): StatusAgente {
  const fase = !ativado ? 'aguardando_ativacao'
    : cenario === 'sem_conexao' ? 'sem_conexao'
    : cenario === 'desativado' ? 'desativado'
    : 'conectado';
  return {
    versao: '1.2.0',
    computador: 'ESTOQUE-01',
    fase,
    mensagem: fase === 'sem_conexao' ? 'Sem conexão com o WMS. Tentando de novo.'
      : fase === 'desativado' ? 'Este agente está desativado no WMS. Peça ao administrador para reativar.' : '',
    desde: haMin(30),
    ultimoContato: fase === 'conectado' ? haMin(0.2) : haMin(12),
    agente: ativado ? { id: '00bbdf63-7fc8-4853-ba63-b100e8fdc16f', nome: 'Recebimento CD Fortaleza', tenantId: 't', armazemId: 'a' } : null,
    impressoras: ativado ? [
      { id: 'i1', nome: 'ilha-rec', codigo: 'ilha-rec', tipo_conexao: 'USB', endereco: 'ilha-rec', nome_sistema: 'ilha-rec', endereco_ip: null, linguagem: 'ZPL', status: 'ONLINE' },
      { id: 'i2', nome: 'Argox Expedição', codigo: 'EXP', tipo_conexao: 'REDE', endereco: '192.168.0.50:9100', nome_sistema: null, endereco_ip: '192.168.0.50', linguagem: 'EPL', status: cenario === 'painel' ? 'OFFLINE' : 'ONLINE' },
      ...cadastradasAqui,
    ] : [],
    ultimasImpressoes: ativado ? [
      { quando: haMin(2), jobId: 'a', impressora: 'ilha-rec', tipo: 'volume', status: 'impressa', mensagem: null },
      { quando: haMin(4), jobId: 'b', impressora: 'ilha-rec', tipo: 'endereco', status: 'impressa', mensagem: null },
      { quando: haMin(138), jobId: 'c', impressora: 'Argox Expedição', tipo: 'volume', status: 'falhou', mensagem: 'Impressora sem resposta na porta 9100.' },
    ] : [],
    proxy: null,
    migracao: null,
  };
}

function status(): StatusGeral {
  if (cenario === 'parado') {
    return { indicador: { nivel: 'erro', titulo: 'Serviço parado', detalhe: 'O serviço de impressão está parado.' }, servico: 'parado', agente: null, erro: 'O serviço de impressão está parado.', versaoApp: '1.2.0', computador: 'ESTOQUE-01' };
  }
  const a = agente();
  const indicador: StatusGeral['indicador'] =
    a.fase === 'aguardando_ativacao' ? { nivel: 'ativacao', titulo: 'Aguardando a chave', detalhe: 'Informe a chave do agente.' }
    : a.fase === 'sem_conexao' ? { nivel: 'erro', titulo: 'Sem conexão', detalhe: 'Sem conexão com o WMS. Verifique a internet deste computador.' }
    : a.fase === 'desativado' ? { nivel: 'erro', titulo: 'Desativado', detalhe: a.mensagem }
    : a.impressoras.some((i) => i.status !== 'ONLINE') ? { nivel: 'atencao', titulo: 'Impressora sem resposta', detalhe: 'Argox Expedição não responde. Verifique se está ligada e conectada.' }
    : { nivel: 'ok', titulo: 'Conectado', detalhe: `${a.impressoras.length} impressoras prontas` };
  return { indicador, servico: 'rodando', agente: a, erro: null, versaoApp: '1.2.0', computador: 'ESTOQUE-01' };
}

const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function chamar<T>(comando: string, args?: Record<string, unknown>): Promise<T> {
  await espera(comando === 'obter_status' ? 50 : 700);
  let r: unknown;
  switch (comando) {
    case 'obter_status': r = status(); break;
    case 'ativar': {
      const chave = String(args?.chave || '');
      if (!/^[0-9a-f-]{36}$/i.test(chave)) r = { ok: false, codigo: 'FORMATO_INVALIDO', mensagem: 'A chave tem 36 caracteres, com hífens. Copie de novo no WMS.' };
      else if (chave.startsWith('0000')) r = { ok: false, codigo: 'CHAVE_JA_USADA', mensagem: 'Esta chave já ativou outro computador. Gere uma nova chave no WMS.' };
      else { ativado = true; r = { ok: true, mensagem: 'Agente ativado.', agente: { nome: 'Recebimento CD Fortaleza' } }; }
      break;
    }
    case 'procurar_impressoras': r = { ok: true, ...descoberta, quando: new Date().toISOString(), rede: { pesquisada: Boolean(args?.rede), encontrados: args?.rede ? 1 : 0 } }; break;
    case 'impressoras_descobertas': r = descoberta; break;
    case 'cadastrar_impressora': {
      const d = args?.dados as DadosCadastro;
      if (d.nome_sistema === 'zebra' && cadastradasAqui.some((c) => c.nome_sistema === 'zebra')) {
        r = { ok: false, codigo: 'IMPRESSORA_JA_CADASTRADA', mensagem: 'Esta impressora já está cadastrada no WMS como zebra.' };
        break;
      }
      const codigo = d.nome.toUpperCase().replace(/[^A-Z0-9]+/g, '-');
      cadastradasAqui.push({ id: `nova-${cadastradasAqui.length}`, nome: d.nome, codigo, tipo_conexao: d.tipo_conexao, endereco: d.tipo_conexao === 'REDE' ? `${d.endereco_ip}:${d.porta}` : d.nome_sistema ?? null, nome_sistema: d.nome_sistema ?? null, endereco_ip: d.endereco_ip ?? null, linguagem: d.linguagem, status: 'ONLINE' });
      r = { ok: true, mensagem: `Impressora ${d.nome} cadastrada no WMS.`, impressora: { id: 'x', nome: d.nome, codigo } };
      break;
    }
    case 'imprimir_teste': r = { ok: true, mensagem: 'Etiqueta de teste enviada.' }; break;
    case 'trocar_chave': r = { ok: false, codigo: 'CANCELADO', mensagem: 'A troca foi cancelada na permissão do Windows.' }; break;
    case 'iniciar_servico': r = { ok: true, mensagem: 'Serviço iniciado.' }; break;
    case 'exportar_diagnostico': r = { ok: true, arquivo: 'C:\\Users\\ana\\Desktop\\diagnostico-agente-ESTOQUE-01.zip' }; break;
    default: r = undefined;
  }
  return r as T;
}

export type { RespostaAcao };
