/**
 * Ponte com o serviço de impressão.
 *
 * A janela não chama 127.0.0.1:17890 direto: o serviço recusa pedidos com
 * cabeçalho Origin (proteção contra páginas da internet). Toda chamada passa
 * pelos comandos em Rust (src-tauri/src/servico.rs), que leem o token local.
 *
 * Fora do aplicativo (npm run dev no navegador) usa dados simulados, para
 * conferir as telas: ?cenario=ativacao | impressoras | painel | sem_conexao |
 * parado | desativado.
 */
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { DadosCadastro, Descoberta, RespostaAcao, StatusGeral } from './tipos';
import * as simulado from './simulado';

export const noAplicativo = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

function chamar<T>(comando: string, args?: Record<string, unknown>): Promise<T> {
  if (!noAplicativo) return simulado.chamar<T>(comando, args);
  return invoke<T>(comando, args);
}

export const agente = {
  status: () => chamar<StatusGeral>('obter_status'),
  ativar: (chave: string) => chamar<RespostaAcao>('ativar', { chave }),
  procurar: (rede: boolean) => chamar<RespostaAcao & Partial<Descoberta>>('procurar_impressoras', { rede }),
  descobertas: () => chamar<Descoberta>('impressoras_descobertas'),
  imprimirTeste: (impressoraId: string) => chamar<RespostaAcao>('imprimir_teste', { impressoraId }),
  cadastrarImpressora: (dados: DadosCadastro) => chamar<RespostaAcao & { impressora?: { id: string; nome: string; codigo: string } }>('cadastrar_impressora', { dados }),
  trocarChave: (chave: string) => chamar<RespostaAcao>('trocar_chave', { chave }),
  iniciarServico: () => chamar<RespostaAcao>('iniciar_servico'),
  abrirLogs: () => chamar<void>('abrir_pasta_logs'),
  exportarDiagnostico: () => chamar<RespostaAcao & { arquivo?: string }>('exportar_diagnostico'),
  esconderJanela: () => chamar<void>('esconder_janela'),
  lerAreaDeTransferencia: async (): Promise<string> => {
    try {
      return await navigator.clipboard.readText();
    } catch {
      return '';
    }
  },
};

/**
 * Pedidos que chegam do menu da bandeja (ex.: "Trocar chave do agente").
 */
export function aoReceberPedido(acao: (pedido: string) => void): Promise<UnlistenFn> {
  if (!noAplicativo) return Promise.resolve(() => {});
  return listen<string>('pedido', (e) => acao(e.payload));
}
