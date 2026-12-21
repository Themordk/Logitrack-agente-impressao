import { useCallback, useEffect, useState } from 'react';
import { Aviso, type AvisoDados } from '@/components/Aviso';
import { aoReceberPedido } from '@/lib/agente';
import { useStatus } from '@/lib/useStatus';
import type { StatusAgente, StatusGeral } from '@/lib/tipos';
import { TelaChave } from '@/telas/TelaChave';
import { TelaImpressoras } from '@/telas/TelaImpressoras';
import { Painel } from '@/telas/Painel';
import { TelaServico } from '@/telas/TelaServico';

type Vista = 'auto' | 'impressoras_primeiro_acesso' | 'impressoras' | 'trocar_chave';

export default function App() {
  const { status, atualizar } = useStatus();
  const [vista, setVista] = useState<Vista>('auto');
  const [nomeAtivado, setNomeAtivado] = useState<string | null>(null);
  const [aviso, setAviso] = useState<AvisoDados | null>(null);
  const fecharAviso = useCallback(() => setAviso(null), []);

  // Pedidos do menu da bandeja
  useEffect(() => {
    const parar = aoReceberPedido((pedido) => {
      if (pedido === 'trocar_chave') setVista('trocar_chave');
      else if (pedido === 'procurar') setVista('impressoras');
      else if (pedido === 'painel') setVista((v) => (v === 'impressoras_primeiro_acesso' ? v : 'auto'));
    });
    return () => { parar.then((f) => f()); };
  }, []);

  if (!status) return <Carregando />;

  const a = status.agente;
  if (!a) return <TelaServico status={status} aoAtualizar={atualizar} />;

  const comAgente = status as StatusGeral & { agente: StatusAgente };

  if (vista === 'trocar_chave') {
    return (
      <>
        <TelaChave
          modo="trocar"
          versao={a.versao}
          computador={a.computador}
          nomeAgenteAtual={a.agente?.nome}
          aoCancelar={() => setVista('auto')}
          aoAtivar={(r) => {
            const nome = (r.agente as { nome?: string } | undefined)?.nome;
            setAviso({ tom: 'success', texto: nome ? `Chave trocada. Este computador agora imprime pelo agente ${nome}.` : 'Chave trocada.' });
            setVista('auto');
            atualizar();
          }}
        />
        <Aviso aviso={aviso} aoFechar={fecharAviso} />
      </>
    );
  }

  if (a.fase === 'aguardando_ativacao' && vista !== 'impressoras_primeiro_acesso') {
    return (
      <TelaChave
        modo="primeiro_acesso"
        versao={a.versao}
        computador={a.computador}
        aoAtivar={(r) => {
          setNomeAtivado((r.agente as { nome?: string } | undefined)?.nome ?? null);
          setVista('impressoras_primeiro_acesso');
          atualizar();
        }}
      />
    );
  }

  if (vista === 'impressoras_primeiro_acesso' || vista === 'impressoras') {
    return (
      <>
        <TelaImpressoras
          modo={vista === 'impressoras' ? 'painel' : 'primeiro_acesso'}
          nomeAgente={a.agente?.nome || nomeAtivado}
          computador={a.computador}
          indicador={status.indicador}
          cadastradas={a.impressoras}
          conectado={a.fase === 'conectado'}
          aoConcluir={() => setVista('auto')}
          aoAtualizar={atualizar}
          avisar={setAviso}
        />
        <Aviso aviso={aviso} aoFechar={fecharAviso} />
      </>
    );
  }

  return (
    <>
      <Painel
        status={comAgente}
        aoProcurar={() => setVista('impressoras')}
        aoTrocarChave={() => setVista('trocar_chave')}
        avisar={setAviso}
      />
      <Aviso aviso={aviso} aoFechar={fecharAviso} />
    </>
  );
}

function Carregando() {
  return (
    <div className="flex h-full flex-col gap-4 px-6 py-6" aria-busy="true" aria-label="Carregando">
      <div className="h-8 w-64 rounded-md bg-muted" />
      <div className="h-16 rounded-lg bg-muted" />
      <div className="h-40 rounded-lg bg-muted" />
    </div>
  );
}
