import { useCallback, useEffect, useRef, useState } from 'react';
import { agente } from './agente';
import type { StatusGeral } from './tipos';

/**
 * Lê o estado do serviço a cada poucos segundos enquanto a janela está
 * visível. A bandeja tem a própria leitura no Rust, que continua com a
 * janela fechada.
 */
export function useStatus(intervaloMs = 3000) {
  const [status, setStatus] = useState<StatusGeral | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const emAndamento = useRef(false);

  const atualizar = useCallback(async () => {
    if (emAndamento.current) return;
    emAndamento.current = true;
    try {
      setStatus(await agente.status());
      setErro(null);
    } catch (e) {
      setErro(e instanceof Error ? e.message : String(e));
    } finally {
      emAndamento.current = false;
    }
  }, []);

  useEffect(() => {
    atualizar();
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') atualizar();
    }, intervaloMs);
    const aoVoltar = () => document.visibilityState === 'visible' && atualizar();
    document.addEventListener('visibilitychange', aoVoltar);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', aoVoltar);
    };
  }, [atualizar, intervaloMs]);

  return { status, erro, atualizar };
}
