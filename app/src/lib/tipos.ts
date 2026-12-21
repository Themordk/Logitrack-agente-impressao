/** Formatos devolvidos pelo serviço (interface local 127.0.0.1:17890). */

export type Fase = 'aguardando_ativacao' | 'iniciando' | 'conectado' | 'sem_conexao' | 'desativado' | 'erro';

export type SituacaoServico = 'rodando' | 'parado' | 'iniciando' | 'parando' | 'nao_instalado' | 'desconhecido';

export interface ImpressoraWms {
  id: string;
  nome: string;
  codigo?: string | null;
  tipo_conexao: 'USB' | 'REDE' | 'BLUETOOTH' | string;
  endereco: string | null;
  nome_sistema?: string | null;
  endereco_ip?: string | null;
  linguagem: string | null;
  status: 'ONLINE' | 'OFFLINE' | 'ERRO' | 'DESCONHECIDO' | string;
}

export interface Impressao {
  quando: string;
  jobId: string | null;
  impressora: string;
  tipo: string;
  status: 'impressa' | 'falhou';
  mensagem: string | null;
  teste?: boolean;
}

export interface StatusAgente {
  versao: string;
  computador: string;
  fase: Fase;
  mensagem: string;
  desde: string;
  ultimoContato: string | null;
  agente: { id: string; nome: string | null; tenantId: string | null; armazemId: string | null } | null;
  impressoras: ImpressoraWms[];
  ultimasImpressoes: Impressao[];
  proxy: string | null;
  migracao: unknown;
}

/**
 * Resumo do estado, calculado no Rust (src-tauri/src/estado.rs) para a janela
 * e para o ícone da bandeja usarem a mesma regra.
 */
export interface Indicador {
  nivel: 'ok' | 'atencao' | 'erro' | 'ativacao';
  titulo: string;
  detalhe: string;
}

/** Resposta de obter_status: situação do serviço do Windows + o que ele informa. */
export interface StatusGeral {
  indicador: Indicador;
  servico: SituacaoServico;
  /** null quando a interface local não responde (serviço parado, iniciando ou bloqueado). */
  agente: StatusAgente | null;
  erro: string | null;
  versaoApp: string;
  computador: string;
}

export interface ImpressoraEncontrada {
  nome_sistema: string;
  driver: string | null;
  porta: string | null;
  tipo_conexao: 'USB' | 'REDE';
  endereco_ip: string | null;
  porta_tcp: number | null;
  linguagem_sugerida: 'ZPL' | 'EPL' | 'TSPL' | null;
  compartilhada: boolean;
  virtual: boolean;
  nome_permitido: boolean;
  etiqueta?: boolean;
  status_windows: string | null;
  observacao: string | null;
}

export interface Descoberta {
  quando: string | null;
  computador?: string;
  impressoras: ImpressoraEncontrada[];
  rede: { pesquisada: boolean; encontrados: number };
}

/** Resposta padrão das ações (ativar, procurar, teste, trocar chave). */
export interface RespostaAcao {
  ok: boolean;
  codigo?: string;
  mensagem?: string;
  [extra: string]: unknown;
}

/** Dados enviados para cadastrar uma impressora no WMS (rpc_agente_cadastrar_impressora). */
export interface DadosCadastro {
  nome: string;
  tipo_conexao: 'USB' | 'REDE';
  nome_sistema?: string;
  endereco_ip?: string;
  porta?: number;
  linguagem: 'ZPL' | 'EPL' | 'TSPL';
  largura_mm: number;
  altura_mm: number;
  dpi: number;
  setor_uso: 'GERAL' | 'RECEBIMENTO' | 'EXPEDICAO' | 'INVENTARIO';
}
