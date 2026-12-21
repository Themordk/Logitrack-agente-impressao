import { describe, expect, it } from 'vitest';
import { conexaoImpressora, limparChave, FORMATO_CHAVE, situacaoEncontrada, tipoEtiqueta, ordenarEncontradas } from './formato';
import type { ImpressoraEncontrada, ImpressoraWms } from './tipos';

const encontrada = (p: Partial<ImpressoraEncontrada>): ImpressoraEncontrada => ({
  nome_sistema: 'zebra', driver: null, porta: 'USB001', tipo_conexao: 'USB', endereco_ip: null, porta_tcp: null,
  linguagem_sugerida: null, compartilhada: false, virtual: false, nome_permitido: true, etiqueta: true,
  status_windows: null, observacao: null, ...p,
});
const cadastrada = (p: Partial<ImpressoraWms>): ImpressoraWms => ({
  id: 'x', nome: 'x', tipo_conexao: 'USB', endereco: null, linguagem: 'ZPL', status: 'ONLINE', ...p,
});

describe('situacaoEncontrada', () => {
  it('reconhece a cadastrada pelo nome do Windows, sem diferenciar maiúsculas', () => {
    const r = situacaoEncontrada(encontrada({ nome_sistema: 'ILHA-REC' }), [cadastrada({ nome_sistema: 'ilha-rec' })]);
    expect(r.rotulo).toBe('Já cadastrada');
  });
  it('reconhece a de rede pelo IP', () => {
    const r = situacaoEncontrada(encontrada({ nome_sistema: 'torre', tipo_conexao: 'REDE', endereco_ip: '192.168.1.80' }), [cadastrada({ tipo_conexao: 'REDE', endereco_ip: '192.168.1.80' })]);
    expect(r.rotulo).toBe('Já cadastrada');
  });
  it('marca virtual e não-etiqueta como ignoradas, e nova com tom de atenção', () => {
    expect(situacaoEncontrada(encontrada({ virtual: true }), []).ignorada).toBe(true);
    expect(situacaoEncontrada(encontrada({ etiqueta: false }), []).rotulo).toBe('Não é de etiqueta');
    expect(situacaoEncontrada(encontrada({}), [])).toMatchObject({ rotulo: 'Nova', tom: 'warning' });
    expect(situacaoEncontrada(encontrada({ nome_permitido: false }), []).tom).toBe('danger');
  });
  it('ordena ignoradas por último', () => {
    const lista = ordenarEncontradas([encontrada({ nome_sistema: 'A PDF', virtual: true }), encontrada({ nome_sistema: 'zebra' })], []);
    expect(lista.map((i) => i.nome_sistema)).toEqual(['zebra', 'A PDF']);
  });
});

describe('textos', () => {
  it('limpa a chave colada', () => {
    const chave = limparChave('  A7D47206-1111-2222-3333-444455556666\n');
    expect(FORMATO_CHAVE.test(chave)).toBe(true);
  });
  it('nomeia o tipo de etiqueta e a conexão', () => {
    expect(tipoEtiqueta('hu')).toBe('Etiqueta de HU');
    expect(tipoEtiqueta('Etiqueta de teste')).toBe('Etiqueta de teste');
    expect(tipoEtiqueta('xyz')).toBe('Etiqueta');
    expect(conexaoImpressora({ tipo_conexao: 'REDE', endereco: '10.0.0.5:9100' })).toBe('Rede 10.0.0.5:9100');
    expect(conexaoImpressora({ tipo_conexao: 'USB', endereco: '\\\\srv\\zebra' })).toBe('Compartilhada \\\\srv\\zebra');
  });
});
