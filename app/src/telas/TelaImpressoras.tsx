import { useCallback, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { EmptyState, StatusPill } from '@/components/ds';
import { agente } from '@/lib/agente';
import { cadastradaCorrespondente, conexaoEncontrada, horaOuData, ordenarEncontradas, situacaoEncontrada } from '@/lib/formato';
import type { Descoberta, Indicador, ImpressoraEncontrada, ImpressoraWms } from '@/lib/tipos';
import { CadastroImpressoraDialog } from '@/components/CadastroImpressoraDialog';
import type { AvisoDados } from '@/components/Aviso';
import { cn } from '@/lib/utils';
import { IndicadorPill } from '@/components/IndicadorPill';

interface Props {
  modo: 'primeiro_acesso' | 'painel';
  nomeAgente: string | null;
  computador: string;
  indicador: Indicador;
  cadastradas: ImpressoraWms[];
  /** O agente está conectado ao WMS (cadastrar e imprimir teste dependem disso). */
  conectado: boolean;
  aoConcluir: () => void;
  /** A lista de impressoras do agente mudou: ler o estado de novo. */
  aoAtualizar: () => void;
  avisar: (a: AvisoDados) => void;
}

/**
 * Passo 2 do primeiro acesso: impressoras que o Windows deste computador
 * conhece, com a linguagem sugerida e se já estão cadastradas no WMS.
 * Também abre pelo painel (Procurar impressoras).
 */
export function TelaImpressoras({ modo, nomeAgente, computador, indicador, cadastradas, conectado, aoConcluir, aoAtualizar, avisar }: Props) {
  const [cadastrando, setCadastrando] = useState<ImpressoraEncontrada | null>(null);
  const [testando, setTestando] = useState<string | null>(null);

  async function imprimirTeste(c: ImpressoraWms) {
    setTestando(c.id);
    try {
      const r = await agente.imprimirTeste(c.id);
      avisar(r.ok ? { tom: 'success', texto: `Etiqueta de teste enviada para ${c.nome}.` } : { tom: 'danger', texto: r.mensagem || `Não foi possível imprimir em ${c.nome}.` });
    } catch (e) {
      avisar({ tom: 'danger', texto: e instanceof Error ? e.message : 'Não foi possível falar com o serviço de impressão.' });
    } finally {
      setTestando(null);
    }
  }

  const [descoberta, setDescoberta] = useState<Descoberta | null>(null);
  const [procurando, setProcurando] = useState(false);
  const [rede, setRede] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const procurar = useCallback(async (comRede: boolean) => {
    setProcurando(true);
    setErro(null);
    try {
      const r = await agente.procurar(comRede);
      if (r.ok && r.impressoras) setDescoberta({ quando: r.quando ?? null, impressoras: r.impressoras, rede: r.rede ?? { pesquisada: comRede, encontrados: 0 } });
      else setErro(r.mensagem || 'Não foi possível listar as impressoras deste computador.');
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Não foi possível falar com o serviço de impressão.');
    } finally {
      setProcurando(false);
    }
  }, []);

  useEffect(() => {
    // No primeiro acesso a busca já roda ao abrir. Pelo painel, mostra a
    // última busca e procura de novo em seguida.
    let cancelado = false;
    agente.descobertas().then((d) => {
      if (!cancelado && d?.quando) setDescoberta(d);
    }).catch(() => {});
    procurar(false);
    return () => { cancelado = true; };
  }, [procurar]);

  const lista = descoberta ? ordenarEncontradas(descoberta.impressoras, cadastradas) : [];
  const novas = lista.filter((i) => situacaoEncontrada(i, cadastradas).rotulo === 'Nova').length;

  return (
    <div className="flex h-full flex-col">
      <header className="border-b border-border px-8 py-6">
        <p className="text-caption text-muted-foreground">{modo === 'primeiro_acesso' ? 'Passo 2 de 2 · Impressoras' : 'Impressoras deste computador'}</p>
        <div className="mt-2 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="truncate text-heading text-foreground">
              {modo === 'primeiro_acesso' ? `Agente ativado: ${nomeAgente || 'agente'}` : 'Impressoras encontradas'}
            </h1>
            <p className="mt-1 text-body-sm text-muted-foreground">
              Computador {computador}
              {descoberta?.quando && !procurando && ` · busca às ${horaOuData(descoberta.quando)}`}
            </p>
          </div>
          <IndicadorPill indicador={indicador} />
        </div>
      </header>

      <main className="flex-1 overflow-y-auto px-8 py-6">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-heading-sm text-foreground">
            Impressoras encontradas neste computador{descoberta ? ` (${lista.length})` : ''}
          </h2>
          {procurando && (
            <span className="flex items-center gap-2 text-body-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              {rede ? 'Procurando no computador e na rede' : 'Procurando'}
            </span>
          )}
        </div>

        <div className="mt-3 rounded-lg border border-border bg-card">
          <table className="w-full table-fixed text-body-sm">
            <thead>
              <tr className="border-b border-border text-left text-caption font-medium text-muted-foreground">
                <th className="w-[31%] px-3 py-2 font-medium">Nome no Windows</th>
                <th className="w-[21%] px-3 py-2 font-medium">Conexão</th>
                <th className="w-[12%] px-3 py-2 font-medium">Linguagem</th>
                <th className="w-[19%] px-3 py-2 font-medium">Situação</th>
                <th className="w-[17%] px-3 py-2 font-medium"><span className="sr-only">Ação</span></th>
              </tr>
            </thead>
            <tbody>
              {!descoberta && procurando && [0, 1, 2].map((n) => (
                <tr key={n} className="border-b border-border last:border-0">
                  {[0, 1, 2, 3, 4].map((c) => (
                    <td key={c} className="px-3 py-3"><div className="h-4 w-3/4 rounded-md bg-muted" /></td>
                  ))}
                </tr>
              ))}
              {lista.map((i) => {
                const s = situacaoEncontrada(i, cadastradas);
                const cadastrada = cadastradaCorrespondente(i, cadastradas);
                const nota = i.observacao && !/Confirme a linguagem|Impressora virtual|Não parece impressora/.test(i.observacao) ? i.observacao : null;
                return (
                  <tr key={`${i.nome_sistema}-${i.porta}`} className="border-b border-border last:border-0">
                    <td className="px-3 py-2 align-top">
                      <p className={cn('truncate selecionavel', s.ignorada ? 'text-muted-foreground' : 'text-foreground')} title={i.nome_sistema}>{i.nome_sistema}</p>
                      {i.driver && i.driver !== i.nome_sistema && (
                        <p className="truncate text-caption text-muted-foreground" title={i.driver}>{i.driver}</p>
                      )}
                      {nota && <p className="text-caption text-warning">{nota}</p>}
                    </td>
                    <td className={cn('px-3 py-2 align-top', s.ignorada ? 'text-muted-foreground' : 'text-foreground')}>
                      <span className="truncate" title={conexaoEncontrada(i)}>{conexaoEncontrada(i)}</span>
                    </td>
                    <td className="px-3 py-2 align-top">
                      {s.ignorada ? <span className="text-muted-foreground">Sem uso</span>
                        : i.linguagem_sugerida ? <span className="text-foreground">{i.linguagem_sugerida}</span>
                        : <span className="text-muted-foreground" title="Confirme no cadastro: ZPL, EPL ou TSPL">Confirmar</span>}
                    </td>
                    <td className="px-3 py-2 align-top"><StatusPill tone={s.tom}>{s.rotulo}</StatusPill></td>
                    <td className="px-3 py-1 text-right align-top">
                      {s.rotulo === 'Nova' && (
                        <Button size="sm" variant="outline" onClick={() => setCadastrando(i)} disabled={!conectado}
                          title={conectado ? undefined : 'Disponível quando o agente estiver conectado ao WMS'}>
                          Cadastrar
                        </Button>
                      )}
                      {cadastrada && (
                        <Button size="sm" variant="ghost" onClick={() => imprimirTeste(cadastrada)} disabled={!conectado || testando !== null}>
                          {testando === cadastrada.id && <Loader2 className="animate-spin" aria-hidden="true" />}
                          Imprimir teste
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {descoberta && lista.length === 0 && (
            <EmptyState
              title="Nenhuma impressora encontrada neste computador"
              description="Instale a impressora no Windows ou procure também na rede."
            />
          )}
        </div>

        {erro && <p role="alert" className="mt-3 text-body-sm text-danger">{erro}</p>}

        <div className="mt-4 space-y-2">
          <Checkbox checked={rede} onChange={setRede} disabled={procurando}>
            Procurar também impressoras de rede (porta 9100)
          </Checkbox>
          {descoberta?.rede.pesquisada && (
            <p className="text-caption text-muted-foreground">
              Busca na rede: {descoberta.rede.encontrados} equipamento(s) com a porta 9100 aberta.
            </p>
          )}
          <p className="text-caption text-muted-foreground">
            {novas > 0
              ? 'Use Cadastrar para levar a impressora ao WMS, ligada a este agente. Depois, confira com Imprimir teste.'
              : 'As impressoras de etiqueta deste computador já estão cadastradas no WMS ou não precisam de cadastro.'}
          </p>
        </div>
      </main>

      {cadastrando && (
        <CadastroImpressoraDialog
          impressora={cadastrando}
          aoFechar={() => setCadastrando(null)}
          aoConcluir={(mensagem) => {
            setCadastrando(null);
            avisar({ tom: 'success', texto: mensagem });
            aoAtualizar();
          }}
        />
      )}

      <footer className="flex justify-end gap-2 border-t border-border px-8 py-4">
        <Button variant="outline" onClick={() => procurar(rede)} disabled={procurando}>Procurar de novo</Button>
        <Button onClick={aoConcluir} disabled={procurando && !descoberta}>
          {modo === 'primeiro_acesso' ? 'Concluir' : 'Voltar ao painel'}
        </Button>
      </footer>
    </div>
  );
}
