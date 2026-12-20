import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { agente } from '@/lib/agente';
import type { StatusGeral } from '@/lib/tipos';
import logoCabecalho from '@/assets/logo-cabecalho.png';

/**
 * O aplicativo não consegue falar com o serviço: parado, não instalado ou
 * ainda iniciando. Sem o serviço nenhuma etiqueta sai.
 */
export function TelaServico({ status, aoAtualizar }: { status: StatusGeral; aoAtualizar: () => void }) {
  const [iniciando, setIniciando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const naoInstalado = status.servico === 'nao_instalado';
  const subindo = status.servico === 'rodando' || status.servico === 'iniciando';

  async function iniciar() {
    setIniciando(true);
    setErro(null);
    try {
      const r = await agente.iniciarServico();
      if (!r.ok && r.codigo !== 'CANCELADO') setErro(r.mensagem || 'Não foi possível iniciar o serviço.');
      aoAtualizar();
    } finally {
      setIniciando(false);
    }
  }

  const titulo = naoInstalado ? 'O serviço de impressão não está instalado'
    : subindo ? 'O serviço de impressão está iniciando'
    : 'O serviço de impressão está parado';
  const texto = naoInstalado
    ? 'Instale o agente de novo com o instalador baixado no WMS. A chave e as configurações deste computador são mantidas.'
    : subindo
      ? 'Aguarde alguns segundos. Se esta mensagem continuar, abra os logs ou reinicie o computador.'
      : 'Enquanto o serviço estiver parado, nenhuma etiqueta sai neste computador. O Windows vai pedir permissão de administrador para iniciar.';

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-4 border-b border-border px-6 py-4">
        <img src={logoCabecalho} alt="CORE LogiTrack" className="h-8 w-auto" draggable={false} />
        <div className="h-8 w-px bg-border" aria-hidden="true" />
        <h1 className="text-heading-sm text-foreground">Agente de impressão</h1>
      </header>
      <main className="flex-1 px-8 py-8">
        <div className="max-w-lg rounded-lg border border-danger/25 bg-danger/10 p-4">
          <h2 className="text-heading-sm text-foreground">{titulo}</h2>
          <p className="mt-2 text-body-sm text-muted-foreground">{texto}</p>
          {status.erro && status.servico === 'desconhecido' && <p className="mt-2 text-caption text-muted-foreground selecionavel">Detalhe: {status.erro}</p>}
        </div>
        {erro && <p role="alert" className="mt-3 max-w-lg text-body-sm text-danger">{erro}</p>}
        <div className="mt-6 flex gap-2">
          {!naoInstalado && !subindo && (
            <Button onClick={iniciar} disabled={iniciando}>
              {iniciando && <Loader2 className="animate-spin" aria-hidden="true" />}
              Iniciar serviço
            </Button>
          )}
          <Button variant="outline" onClick={() => agente.abrirLogs()}>Abrir logs</Button>
        </div>
      </main>
      <footer className="border-t border-border px-6 py-3">
        <p className="text-caption text-muted-foreground">Versão {status.versaoApp} · Computador {status.computador}</p>
      </footer>
    </div>
  );
}
