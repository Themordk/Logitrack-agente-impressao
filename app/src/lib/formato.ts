/** Textos e formatos das telas (português do Brasil, caixa de frase). */
import type { Tone } from '@/components/ds';
import type { ImpressoraEncontrada, ImpressoraWms } from './tipos';

/** "14:05" no horário deste computador. */
export function hora(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

/** "14:05" se for hoje; "19/12 14:05" se for outro dia. */
export function horaOuData(iso: string | null | undefined, agora = new Date()): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const mesmoDia = d.toDateString() === agora.toDateString();
  if (mesmoDia) return hora(iso);
  const data = d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
  return `${data} ${hora(iso)}`;
}

const TIPOS_ETIQUETA: Record<string, string> = {
  hu: 'Etiqueta de HU',
  volume: 'Etiqueta de volume',
  volume_expedicao: 'Etiqueta de volume',
  endereco: 'Etiqueta de endereço',
  produto: 'Etiqueta de produto',
  embalagem: 'Etiqueta de produto',
  etiqueta: 'Etiqueta',
};

/** Nome da etiqueta a partir do tipo_documento_origem do WMS. */
export function tipoEtiqueta(tipo: string | null | undefined): string {
  if (!tipo) return 'Etiqueta';
  const chave = tipo.trim().toLowerCase();
  if (TIPOS_ETIQUETA[chave]) return TIPOS_ETIQUETA[chave];
  if (/^etiqueta/i.test(tipo)) return tipo.charAt(0).toUpperCase() + tipo.slice(1);
  return 'Etiqueta';
}

/** "USB", "Rede 192.168.0.50:9100" ou o caminho compartilhado. */
export function conexaoImpressora(i: Pick<ImpressoraWms, 'tipo_conexao' | 'endereco'>): string {
  if (i.tipo_conexao === 'REDE') return i.endereco ? `Rede ${i.endereco}` : 'Rede';
  if (i.endereco && i.endereco.startsWith('\\\\')) return `Compartilhada ${i.endereco}`;
  if (i.tipo_conexao === 'BLUETOOTH') return 'Bluetooth';
  return 'USB';
}

export function conexaoEncontrada(i: ImpressoraEncontrada): string {
  if (i.virtual) return 'Virtual';
  if (i.tipo_conexao === 'REDE') return `Rede ${i.endereco_ip}${i.porta_tcp ? `:${i.porta_tcp}` : ''}`;
  if (i.compartilhada || i.nome_sistema.startsWith('\\\\')) return 'Compartilhada';
  return 'USB';
}

/** Situação da impressora cadastrada, pelo status que o serviço verificou. */
export function situacaoImpressora(status: string): { tom: Tone; rotulo: string } {
  switch (status) {
    case 'ONLINE': return { tom: 'success', rotulo: 'Pronta' };
    case 'OFFLINE': return { tom: 'danger', rotulo: 'Sem resposta' };
    case 'ERRO': return { tom: 'danger', rotulo: 'Com erro' };
    default: return { tom: 'warning', rotulo: 'Verificando' };
  }
}

const normalizar = (s: string | null | undefined) => (s || '').trim().toLowerCase();

/**
 * Situação de uma impressora encontrada no Windows em relação ao cadastro
 * do WMS deste agente: já cadastrada, nova ou ignorada (virtual / não é de
 * etiqueta).
 */
/** A impressora do WMS que corresponde a esta encontrada no Windows, se houver. */
export function cadastradaCorrespondente(i: ImpressoraEncontrada, cadastradas: ImpressoraWms[]): ImpressoraWms | undefined {
  return cadastradas.find((c) => {
    if (i.tipo_conexao === 'REDE' && i.endereco_ip && c.endereco_ip && c.endereco_ip.trim() === i.endereco_ip) return true;
    const nome = normalizar(i.nome_sistema);
    return nome !== '' && (normalizar(c.nome_sistema) === nome || normalizar(c.endereco) === nome);
  });
}

export function situacaoEncontrada(
  i: ImpressoraEncontrada,
  cadastradas: ImpressoraWms[],
): { tom: Tone; rotulo: string; ignorada: boolean } {
  if (cadastradaCorrespondente(i, cadastradas)) return { tom: 'success', rotulo: 'Já cadastrada', ignorada: false };
  if (i.virtual) return { tom: 'neutral', rotulo: 'Ignorada', ignorada: true };
  if (i.etiqueta === false) return { tom: 'neutral', rotulo: 'Não é de etiqueta', ignorada: true };
  if (!i.nome_permitido) return { tom: 'danger', rotulo: 'Nome inválido', ignorada: false };
  return { tom: 'warning', rotulo: 'Nova', ignorada: false };
}

/** Ordem da lista: novas e já cadastradas primeiro, ignoradas no fim. */
export function ordenarEncontradas(lista: ImpressoraEncontrada[], cadastradas: ImpressoraWms[]): ImpressoraEncontrada[] {
  return [...lista].sort((a, b) => {
    const ia = situacaoEncontrada(a, cadastradas).ignorada ? 1 : 0;
    const ib = situacaoEncontrada(b, cadastradas).ignorada ? 1 : 0;
    return ia - ib || a.nome_sistema.localeCompare(b.nome_sistema, 'pt-BR');
  });
}

/** Chave do agente: tira espaços e quebras de linha do que foi colado. */
export function limparChave(texto: string): string {
  return texto.replace(/\s+/g, '').toLowerCase();
}

export const FORMATO_CHAVE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Nome sugerido no WMS para uma impressora encontrada. */
export function nomeSugerido(i: ImpressoraEncontrada): string {
  return (i.nome_sistema || (i.endereco_ip ? `Impressora ${i.endereco_ip}` : 'Impressora')).slice(0, 80);
}
