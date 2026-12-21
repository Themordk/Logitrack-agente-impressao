import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { agente } from '@/lib/agente';
import { nomeSugerido } from '@/lib/formato';
import type { DadosCadastro, ImpressoraEncontrada } from '@/lib/tipos';
import { cn } from '@/lib/utils';

interface Props {
  impressora: ImpressoraEncontrada;
  aoFechar: () => void;
  /** Cadastrou (ou já estava cadastrada): a lista do agente muda. */
  aoConcluir: (mensagem: string) => void;
}

const CAMPO_SELECT =
  'flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50';

function Campo({ id, rotulo, ajuda, children, className }: { id: string; rotulo: string; ajuda?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <div className={className}>
      <label htmlFor={id} className="block text-body-sm font-medium text-foreground">{rotulo}</label>
      <div className="mt-1">{children}</div>
      {ajuda && <p className="mt-1 text-caption text-muted-foreground">{ajuda}</p>}
    </div>
  );
}

/**
 * Cadastrar no WMS uma impressora encontrada neste computador. Os campos já
 * vêm do Windows; o WMS confere tudo e liga a impressora a este agente.
 */
export function CadastroImpressoraDialog({ impressora: i, aoFechar, aoConcluir }: Props) {
  const temWindows = Boolean(i.nome_sistema);
  const temIp = Boolean(i.endereco_ip);
  const [nome, setNome] = useState(nomeSugerido(i));
  const [conexao, setConexao] = useState<'USB' | 'REDE'>(temWindows ? 'USB' : 'REDE');
  const [linguagem, setLinguagem] = useState<string>(i.linguagem_sugerida ?? '');
  const [largura, setLargura] = useState('100');
  const [altura, setAltura] = useState('40');
  const [dpi, setDpi] = useState('203');
  const [setor, setSetor] = useState<DadosCadastro['setor_uso']>('GERAL');
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const primeiro = useRef<HTMLInputElement>(null);

  // Foco no nome só ao abrir. A tela de trás é redesenhada a cada leitura do
  // estado (3 s) e passa um aoFechar novo: nada aqui pode depender dele, senão
  // o cursor volta para o nome enquanto a pessoa preenche os outros campos.
  const fechar = useRef(aoFechar);
  fechar.current = aoFechar;
  const ocupado = useRef(enviando);
  ocupado.current = enviando;

  useEffect(() => {
    primeiro.current?.focus();
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !ocupado.current) fechar.current();
    };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, []);

  async function cadastrar(e: React.FormEvent) {
    e.preventDefault();
    if (!linguagem) {
      setErro('Escolha a linguagem da impressora: ZPL, EPL ou TSPL.');
      return;
    }
    setEnviando(true);
    setErro(null);
    const dados: DadosCadastro = {
      nome: nome.trim(),
      tipo_conexao: conexao,
      linguagem: linguagem as DadosCadastro['linguagem'],
      largura_mm: Number(largura),
      altura_mm: Number(altura),
      dpi: Number(dpi),
      setor_uso: setor,
      ...(conexao === 'USB'
        ? { nome_sistema: i.nome_sistema ?? '' }
        : { endereco_ip: i.endereco_ip ?? '', porta: i.porta_tcp ?? 9100 }),
    };
    try {
      const r = await agente.cadastrarImpressora(dados);
      if (r.ok) {
        aoConcluir(`${r.mensagem ?? 'Impressora cadastrada no WMS.'} Código ${r.impressora?.codigo ?? ''}. Use Imprimir teste para conferir a etiqueta.`);
      } else if (r.codigo === 'IMPRESSORA_JA_CADASTRADA') {
        aoConcluir(r.mensagem ?? 'Esta impressora já está cadastrada no WMS.');
      } else {
        setErro(r.mensagem ?? 'O WMS recusou o cadastro.');
      }
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Não foi possível falar com o serviço de impressão.');
    } finally {
      setEnviando(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-6" role="presentation">
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="cadastro-titulo"
        onSubmit={cadastrar}
        className="flex max-h-full w-full max-w-xl flex-col rounded-lg border border-border bg-card shadow-overlay"
      >
        <header className="border-b border-border px-6 py-4">
          <h2 id="cadastro-titulo" className="text-heading-sm text-foreground">Cadastrar no WMS</h2>
          <p className="mt-1 text-body-sm text-muted-foreground">
            A impressora fica ligada a este agente, no armazém dele. Depois, o administrador pode editar em Configurações de Impressão.
          </p>
        </header>

        <div className="grid flex-1 grid-cols-2 gap-4 overflow-y-auto px-6 py-4">
          <Campo id="cad-nome" rotulo="Nome no WMS" className="col-span-2">
            <Input id="cad-nome" ref={primeiro} value={nome} maxLength={80} onChange={(e) => setNome(e.target.value)} disabled={enviando} required />
          </Campo>

          <fieldset className="col-span-2">
            <legend className="text-body-sm font-medium text-foreground">Conexão</legend>
            <div className="mt-1 space-y-2">
              {temWindows && (
                <label className="flex cursor-pointer items-start gap-2">
                  <input type="radio" name="conexao" className="mt-1 accent-[hsl(var(--primary))]" checked={conexao === 'USB'} onChange={() => setConexao('USB')} disabled={enviando} />
                  <span>
                    <span className="block text-body text-foreground">Pelo Windows · <span className="font-mono selecionavel">{i.nome_sistema}</span></span>
                    <span className="block text-caption text-muted-foreground">Usa a fila de impressão do Windows. Serve para USB, compartilhada e de rede instalada no Windows.</span>
                  </span>
                </label>
              )}
              {temIp && (
                <label className="flex cursor-pointer items-start gap-2">
                  <input type="radio" name="conexao" className="mt-1 accent-[hsl(var(--primary))]" checked={conexao === 'REDE'} onChange={() => setConexao('REDE')} disabled={enviando} />
                  <span>
                    <span className="block text-body text-foreground">Direto pela rede · <span className="font-mono selecionavel">{i.endereco_ip}:{i.porta_tcp ?? 9100}</span></span>
                    <span className="block text-caption text-muted-foreground">Envia para o IP da impressora, sem passar pelo Windows.</span>
                  </span>
                </label>
              )}
            </div>
          </fieldset>

          <Campo
            id="cad-ling"
            rotulo="Linguagem"
            ajuda={i.linguagem_sugerida
              ? `Sugerida pelo driver ${i.driver ?? ''}.`
              : 'O Windows não informa a linguagem. Se não souber, escolha ZPL e use Imprimir teste; se sair errado, mude para EPL no WMS.'}
            className="col-span-2"
          >
            <select id="cad-ling" className={cn(CAMPO_SELECT, 'max-w-48')} value={linguagem} onChange={(e) => { setLinguagem(e.target.value); setErro(null); }} disabled={enviando}>
              <option value="" disabled>Escolha</option>
              <option value="ZPL">ZPL</option>
              <option value="EPL">EPL</option>
              <option value="TSPL">TSPL</option>
            </select>
          </Campo>

          <Campo id="cad-larg" rotulo="Largura da etiqueta (mm)">
            <Input id="cad-larg" type="number" min={10} max={250} value={largura} onChange={(e) => setLargura(e.target.value)} disabled={enviando} required className="tabular-nums" />
          </Campo>
          <Campo id="cad-alt" rotulo="Altura da etiqueta (mm)">
            <Input id="cad-alt" type="number" min={5} max={500} value={altura} onChange={(e) => setAltura(e.target.value)} disabled={enviando} required className="tabular-nums" />
          </Campo>
          <Campo id="cad-dpi" rotulo="Resolução" ajuda="A maioria das impressoras de etiqueta usa 203 DPI.">
            <select id="cad-dpi" className={CAMPO_SELECT} value={dpi} onChange={(e) => setDpi(e.target.value)} disabled={enviando}>
              <option value="203">203 DPI</option>
              <option value="300">300 DPI</option>
              <option value="600">600 DPI</option>
            </select>
          </Campo>
          <Campo id="cad-setor" rotulo="Setor de uso">
            <select id="cad-setor" className={CAMPO_SELECT} value={setor} onChange={(e) => setSetor(e.target.value as DadosCadastro['setor_uso'])} disabled={enviando}>
              <option value="GERAL">Geral</option>
              <option value="RECEBIMENTO">Recebimento</option>
              <option value="EXPEDICAO">Expedição</option>
              <option value="INVENTARIO">Inventário</option>
            </select>
          </Campo>

          {erro && <p role="alert" className="col-span-2 text-body-sm text-danger">{erro}</p>}
        </div>

        <footer className="flex justify-end gap-2 border-t border-border px-6 py-4">
          <Button variant="outline" onClick={aoFechar} disabled={enviando}>Cancelar</Button>
          <Button type="submit" disabled={enviando || nome.trim() === ''}>
            {enviando && <Loader2 className="animate-spin" aria-hidden="true" />}
            Cadastrar no WMS
          </Button>
        </footer>
      </form>
    </div>
  );
}
