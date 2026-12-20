# LogiTrack Print Agent — Changelog

## 1.1.0 — 2026-11-15 (Plano Etiqueta de Volume, ações A25, A15, A28, A29)

### Segurança
- **A25 / V9 (crítica):** nenhum programa externo é mais chamado pelo terminal.
  `lp`, `lpstat`, `ping` e PowerShell agora usam `execFile` com argumentos em lista;
  nomes de impressora e caminhos chegam ao PowerShell por variável de ambiente.
  O antigo `copy /b` (cmd.exe) foi trocado por gravação direta no compartilhamento.
- Nome do sistema e endereço da impressora são validados antes de qualquer uso
  (mesma regra do banco: `ck_impressora_nome_sistema_seguro`). Impressora inválida
  é recusada e aparece como ERRO na verificação de status.
- **A15 / V5:** valores dos campos são codificados antes de entrar no comando.
  ZPL: `^FH_` + hexadecimal para `^`, `~` e `_`. EPL/TSPL: aspas e barra invertida
  trocadas; quebras de linha removidas em todas as linguagens.

### Correções
- **A28 / AG2:** templates recarregados a cada 5 minutos e por evento, sem reiniciar
  o serviço (versão que já existia em `agent___.js`, agora a oficial).
- **A29 / AG3:** campos do template sem valor geram aviso no log e no retorno do job
  (`erro_mensagem` começando com `AVISO:`, status continua IMPRESSO).

### Limpeza
- Removidos `agent___.js` e `printer-1.js` (código morto).
- `.gitignore` passa a excluir `config.encrypted`, `config.json` e logs.

### Compatibilidade
- Exige a migration `20261115213000_etq_f0_seguranca` no banco: as funções do agente
  passam a conferir que o usuário logado é o do próprio agente (o agente já faz login
  com e-mail e senha próprios, nada muda na configuração).
