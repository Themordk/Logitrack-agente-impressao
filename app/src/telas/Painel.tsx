import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState, StatusPill } from '@/components/ds';
import { Menu } from '@/components/Menu';
import { IndicadorPill } from '@/components/IndicadorPill';
import { agente } from '@/lib/agente';
import { conexaoImpressora, horaOuData, situacaoImpressora, tipoEtiqueta } from '@/lib/formato';
import type { StatusAgente, StatusGeral } from '@/lib/tipos';
import type { AvisoDados } from '@/components/Aviso';
import logoCabecalho from '@/assets/logo-cabecalho.png';
import { cn } from '@/lib/utils';

interface Props {
  status: StatusGeral & { agente: StatusAgente };
  aoProcurar: () => void;
  aoTrocarChave: () => void;
  avisar: (a: AvisoDados) => void;
}

const SERVICO: Record<StatusGeral['servico'], string> = {
  rodando: 'Rodando',
  parado: 'Parado',
  iniciando: 'Iniciando',
  parando: 'Parando',
  nao_instalado: 'Não instalado',
  desconhecido: 'Não verificado',
};

/**
 * Painel: responde em poucos segundos se o agente está conectado, se cada
 * impressora está pronta e o que saiu por último.
 */
export function Painel({ status, aoProcurar, aoTrocarChave, avisar }: Props) {
  const a = status.agente;
  const [imprimindo, setImprimindo] = useState<string | null>(null);
  const [exportando, setExportando] = useState(false);
  const conectado = a.fase === 'conectado';

  async function imprimirTeste(id: string, nome: string) {
    setImprimindo(id);
    try {
      const r = await agente.imprimirTeste(id);
      avisar(r.ok ? { tom: 'success', texto: `Etiqueta de teste enviada para ${nome}.` } : { tom: 'danger', texto: r.mensagem || `Não foi possível imprimir em ${nome}.` });
    } catch (e) {
      avisar({ tom: 'danger', texto: e instanceof Error ? e.message : 'Não foi possível falar com o serviço de impressão.' });
    } finally {
      setImprimindo(null);
    }
  }

  async function exportar() {
    setExportando(true);
    try {
      const r = await agente.exportarDiagnostico();
      avisar(r.ok
        ? { tom: 'success', texto: `Diagnóstico salvo em ${r.arquivo}. Ele não leva chaves nem senhas.` }
        : { tom: 'danger', texto: r.mensagem || 'Não foi possível gerar o diagnóstico.' });
    } finally {
      setExportando(false);
    }
  }

  const ultimaPorImpressora = new Map<string, string>();
  for (const i of a.ultimasImpressoes) {
    if (i.status === 'impressa' && !ultimaPorImpressora.has(i.impressora)) ultimaPorImpressora.set(i.impressora, i.quando);
  }

  const botaoTeste = (abrir: () => void) => (
    <Button size="sm" onClick={abrir} disabled={!conectado || a.impressoras.length === 0 || imprimindo !== null}>
      {imprimindo && <Loader2 className="animate-spin" aria-hidden="true" />}
      Imprimir teste
    </Button>
  );

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-4 border-b border-border px-6 py-4">
        <img src={logoCabecalho} alt="CORE LogiTrack" className="h-8 w-auto" draggable={false} />
        <div className="h-8 w-px bg-border" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-3">
            <h1 className="whitespace-nowrap text-heading-sm text-foreground">Agente de impressão</h1>
            <IndicadorPill indicador={status.indicador} />
          </div>
          <p className="truncate text-caption text-muted-foreground">{a.agente?.nome || 'Agente sem nome'}</p>
        </div>
        <Button size="sm" variant="outline" onClick={aoProcurar}>Procurar impressoras</Button>
        {a.impressoras.length === 1 ? (
          botaoTeste(() => imprimirTeste(a.impressoras[0].id, a.impressoras[0].nome))
        ) : (
          <Menu
            titulo="Imprimir uma etiqueta de teste em"
            gatilho={botaoTeste}
            itens={a.impressoras.map((i) => ({
              chave: i.id,
              rotulo: i.nome,
              detalhe: `${conexaoImpressora(i)} · ${i.linguagem || 'sem linguagem'}`,
              aoEscolher: () => imprimirTeste(i.id, i.nome),
            }))}
          />
        )}
      </header>

      <main className="flex-1 space-y-6 overflow-y-auto px-6 py-6">
        {(status.indicador.nivel === 'erro' || status.indicador.nivel === 'atencao') && (
          <div
            role="alert"
            className={cn(
              'flex items-start justify-between gap-4 rounded-lg border px-4 py-3',
              status.indicador.nivel === 'erro' ? 'border-danger/25 bg-danger/10' : 'border-warning/25 bg-warning/10',
            )}
          >
            <p className="text-body-sm text-foreground">{status.indicador.detalhe}</p>
            {a.fase === 'desativado' && <Button size="sm" variant="outline" onClick={aoTrocarChave}>Trocar chave</Button>}
          </div>
        )}

        <dl className="grid grid-cols-4 gap-4 rounded-lg border border-border bg-card px-4 py-3">
          <div className="min-w-0">
            <dt className="text-caption text-muted-foreground">Computador</dt>
            <dd className="truncate text-body text-foreground">{a.computador}</dd>
          </div>
          <div>
            <dt className="text-caption text-muted-foreground">Versão</dt>
            <dd className="text-body tabular-nums text-foreground">{a.versao}</dd>
          </div>
          <div>
            <dt className="text-caption text-muted-foreground">Último contato com o WMS</dt>
            <dd className="text-body tabular-nums text-foreground">{horaOuData(a.ultimoContato)}</dd>
          </div>
          <div>
            <dt className="text-caption text-muted-foreground">Serviço do Windows</dt>
            <dd className="text-body text-foreground">{SERVICO[status.servico]}</dd>
          </div>
        </dl>

        <section>
          <h2 className="text-heading-sm text-foreground">Impressoras ({a.impressoras.length})</h2>
          <div className="mt-3 rounded-lg border border-border bg-card">
            {a.impressoras.length === 0 ? (
              <EmptyState
                title="Nenhuma impressora cadastrada para este agente"
                description="Cadastre no WMS, em Configurações de Impressão › Impressoras, com o nome no Windows de uma impressora encontrada neste computador."
                action={<Button size="sm" variant="outline" onClick={aoProcurar}>Ver impressoras encontradas</Button>}
              />
            ) : (
              <table className="w-full table-fixed text-body-sm">
                <thead>
                  <tr className="border-b border-border text-left text-caption text-muted-foreground">
                    <th className="w-[26%] px-3 py-2 font-medium">Nome</th>
                    <th className="w-[26%] px-3 py-2 font-medium">Conexão</th>
                    <th className="w-[12%] px-3 py-2 font-medium">Linguagem</th>
                    <th className="w-[18%] px-3 py-2 font-medium">Situação</th>
                    <th className="w-[18%] whitespace-nowrap px-3 py-2 text-right font-medium">Última impressão</th>
                  </tr>
                </thead>
                <tbody>
                  {a.impressoras.map((i) => {
                    const s = situacaoImpressora(i.status);
                    return (
                      <tr key={i.id} className="border-b border-border last:border-0">
                        <td className="truncate px-3 py-2 text-foreground" title={i.nome}>{i.nome}</td>
                        <td className="truncate px-3 py-2 text-foreground" title={conexaoImpressora(i)}>{conexaoImpressora(i)}</td>
                        <td className="px-3 py-2 text-foreground">{i.linguagem || '—'}</td>
                        <td className="px-3 py-2"><StatusPill tone={s.tom}>{s.rotulo}</StatusPill></td>
                        <td className="px-3 py-2 text-right tabular-nums text-foreground">{horaOuData(ultimaPorImpressora.get(i.nome))}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </section>

        <section>
          <h2 className="text-heading-sm text-foreground">Últimas impressões</h2>
          <div className="mt-3 rounded-lg border border-border bg-card">
            {a.ultimasImpressoes.length === 0 ? (
              <EmptyState title="Nenhuma etiqueta impressa ainda" description="As etiquetas aparecem aqui assim que o WMS manda imprimir neste computador." />
            ) : (
              <table className="w-full table-fixed text-body-sm">
                <tbody>
                  {a.ultimasImpressoes.slice(0, 8).map((i, n) => (
                    <tr key={`${i.quando}-${n}`} className="border-b border-border last:border-0">
                      <td className="w-[12%] px-3 py-2 align-top tabular-nums text-muted-foreground">{horaOuData(i.quando)}</td>
                      <td className="w-[30%] truncate px-3 py-2 align-top text-foreground">{tipoEtiqueta(i.tipo)}</td>
                      <td className="w-[28%] truncate px-3 py-2 align-top text-foreground" title={i.impressora}>{i.impressora}</td>
                      <td className="w-[30%] px-3 py-2 align-top">
                        <StatusPill tone={i.status === 'impressa' ? 'success' : 'danger'}>{i.status === 'impressa' ? 'Impressa' : 'Falhou'}</StatusPill>
                        {i.mensagem && <p className="mt-1 line-clamp-2 text-caption text-muted-foreground" title={i.mensagem}>{i.mensagem}</p>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      </main>

      <footer className="flex items-center justify-between gap-4 border-t border-border px-6 py-3">
        <p className="text-caption text-muted-foreground">A impressão continua com esta janela fechada. Para abrir de novo, use o ícone ao lado do relógio.</p>
        <div className="flex shrink-0 gap-1">
          <Button size="sm" variant="ghost" onClick={aoTrocarChave}>Trocar chave</Button>
          <Button size="sm" variant="ghost" onClick={() => agente.abrirLogs()}>Abrir logs</Button>
          <Button size="sm" variant="ghost" onClick={exportar} disabled={exportando}>
            {exportando && <Loader2 className="animate-spin" aria-hidden="true" />}
            Exportar diagnóstico
          </Button>
        </div>
      </footer>
    </div>
  );
}
