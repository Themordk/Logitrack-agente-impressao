import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { agente } from '@/lib/agente';
import { FORMATO_CHAVE, limparChave } from '@/lib/formato';
import type { RespostaAcao } from '@/lib/tipos';
import logoLateral from '@/assets/logo-lateral.png';

const MENSAGEM_FORMATO = 'A chave tem 36 caracteres, com hífens. Copie de novo no WMS.';

interface Props {
  modo: 'primeiro_acesso' | 'trocar';
  versao: string;
  computador: string;
  nomeAgenteAtual?: string | null;
  aoAtivar: (resposta: RespostaAcao) => void;
  aoCancelar?: () => void;
}

/**
 * Passo 1 do primeiro acesso (e troca de chave): o usuário cola a chave
 * criada no WMS. A chave é conferida na hora pelo serviço; cada recusa
 * mostra o texto da seção "Mensagens de erro" do plano.
 */
export function TelaChave({ modo, versao, computador, nomeAgenteAtual, aoAtivar, aoCancelar }: Props) {
  const [chave, setChave] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [ativando, setAtivando] = useState(false);
  const [ajuda, setAjuda] = useState(false);
  const campo = useRef<HTMLInputElement>(null);

  useEffect(() => campo.current?.focus(), []);

  async function colar() {
    const texto = await agente.lerAreaDeTransferencia();
    if (texto) {
      setChave(limparChave(texto));
      setErro(null);
    }
    campo.current?.focus();
  }

  async function ativar(e?: React.FormEvent) {
    e?.preventDefault();
    const valor = limparChave(chave);
    setChave(valor);
    if (!FORMATO_CHAVE.test(valor)) {
      setErro(MENSAGEM_FORMATO);
      campo.current?.focus();
      return;
    }
    setAtivando(true);
    setErro(null);
    try {
      const r = modo === 'trocar' ? await agente.trocarChave(valor) : await agente.ativar(valor);
      if (r.ok) aoAtivar(r);
      else if (r.codigo !== 'CANCELADO') setErro(r.mensagem || 'Não foi possível ativar. Tente de novo.');
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Não foi possível falar com o serviço de impressão.');
    } finally {
      setAtivando(false);
    }
  }

  const trocar = modo === 'trocar';

  return (
    <div className="flex h-full">
      <aside className="flex w-60 shrink-0 flex-col border-r border-border bg-card px-6 py-8">
        <img src={logoLateral} alt="CORE LogiTrack" className="mx-auto w-40" draggable={false} />
        <div className="mt-10 space-y-1">
          <p className="text-body font-medium text-foreground">Agente de impressão</p>
          <p className="text-caption text-muted-foreground">Versão {versao}</p>
          <p className="text-caption text-muted-foreground">Computador {computador}</p>
        </div>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        <form onSubmit={ativar} className="flex-1 px-8 py-8">
          <p className="text-caption text-muted-foreground">{trocar ? 'Trocar chave' : 'Passo 1 de 2 · Ativação'}</p>
          <h1 className="mt-2 text-heading text-foreground">{trocar ? 'Informe a nova chave do agente' : 'Informe a chave do agente'}</h1>
          <p className="mt-2 max-w-md text-body text-muted-foreground">
            {trocar
              ? `Este computador está ligado ao agente ${nomeAgenteAtual || 'atual'}. Com a nova chave, as etiquetas passam a vir do agente dela. O Windows vai pedir permissão de administrador.`
              : 'Copie a chave no WMS, em Configurações › Impressão › Agentes. Cada chave ativa um computador.'}
          </p>

          <label htmlFor="chave" className="mt-8 block text-body-sm font-medium text-foreground">Chave do agente</label>
          <div className="mt-2 flex max-w-lg gap-2">
            <Input
              id="chave"
              ref={campo}
              value={chave}
              onChange={(e) => {
                setChave(e.target.value);
                setErro(null);
              }}
              placeholder="a1b2c3d4-e5f6-7890-abcd-ef1234567890"
              autoComplete="off"
              spellCheck={false}
              disabled={ativando}
              aria-invalid={Boolean(erro)}
              aria-describedby="chave-ajuda"
              className="font-mono"
            />
            <Button variant="outline" onClick={colar} disabled={ativando}>Colar</Button>
          </div>
          {erro ? (
            <p id="chave-ajuda" role="alert" className="mt-2 max-w-lg text-body-sm text-danger">{erro}</p>
          ) : (
            <p id="chave-ajuda" className="mt-2 text-caption text-muted-foreground">36 caracteres, com hífens. A chave é conferida ao ativar.</p>
          )}

          <div className="mt-6 flex items-center gap-4">
            <Button type="submit" disabled={ativando || chave.trim() === ''}>
              {ativando && <Loader2 className="animate-spin" aria-hidden="true" />}
              {ativando ? 'Ativando' : trocar ? 'Trocar chave' : 'Ativar agente'}
            </Button>
            {trocar && aoCancelar && (
              <Button variant="outline" onClick={aoCancelar} disabled={ativando}>Cancelar</Button>
            )}
            <Button variant="link" className="px-0" onClick={() => setAjuda((v) => !v)} aria-expanded={ajuda}>
              Onde encontro a chave?
            </Button>
          </div>

          {ajuda && (
            <div className="mt-4 max-w-lg rounded-lg border border-border bg-card p-4 text-body-sm text-muted-foreground">
              <p>No WMS, abra Configurações › Impressão › Agentes, encontre o agente deste computador e, na coluna Chave do agente, use Copiar chave.</p>
              <p className="mt-2">Se a chave já ativou outro computador ou venceu (vale 72 horas), use Regenerar chave e copie a nova.</p>
            </div>
          )}
        </form>

        <footer className="border-t border-border px-8 py-4">
          <p className="text-caption text-muted-foreground">Sem chave? Peça ao administrador do WMS da sua empresa.</p>
        </footer>
      </main>
    </div>
  );
}
