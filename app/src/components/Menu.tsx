import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';

export interface ItemMenu {
  chave: string;
  rotulo: string;
  detalhe?: string;
  aoEscolher: () => void;
}

/** Menu simples preso a um botão (abre para baixo, alinhado à direita). */
export function Menu({ gatilho, itens, titulo }: { gatilho: (abrir: () => void) => React.ReactNode; itens: ItemMenu[]; titulo?: string }) {
  const [aberto, setAberto] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!aberto) return;
    const fora = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setAberto(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setAberto(false);
    document.addEventListener('mousedown', fora);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', fora);
      document.removeEventListener('keydown', esc);
    };
  }, [aberto]);

  return (
    <div ref={ref} className="relative">
      {gatilho(() => setAberto((v) => !v))}
      {aberto && (
        <div role="menu" className="absolute right-0 top-full z-40 mt-1 w-72 rounded-lg border border-border bg-card py-1 shadow-overlay">
          {titulo && <p className="px-3 py-2 text-caption text-muted-foreground">{titulo}</p>}
          {itens.map((item) => (
            <button
              key={item.chave}
              type="button"
              role="menuitem"
              onClick={() => {
                setAberto(false);
                item.aoEscolher();
              }}
              className={cn('flex w-full flex-col items-start px-3 py-2 text-left transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:outline-none')}
            >
              <span className="text-body text-foreground">{item.rotulo}</span>
              {item.detalhe && <span className="text-caption text-muted-foreground">{item.detalhe}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
