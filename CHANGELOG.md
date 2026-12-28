# CORE LogiTrack - Agente de impressão — Changelog

## 1.2.2 — 2026-12-28 (Windows sem PowerShell)

### Correções
- **Ativação em Windows sem PowerShell:** em versões "Lite" do Windows 10, que
  removem o PowerShell, a chave era aceita e a configuração não era gravada
  ("A chave foi aceita, mas a configuração não pôde ser gravada"). Abrir como
  administrador não resolvia, porque quem grava é o serviço.
- **`lt-ajudante.exe`:** programa pequeno do agente (Rust, sem dependências,
  instalado em `servico\`) que chama o Windows direto para cifrar a configuração
  (DPAPI da máquina, compatível com o arquivo da 1.2.1), imprimir RAW pelo
  spooler (uma etiqueta ou a leva), listar as impressoras e portas TCP/IP e pedir
  administrador. O PowerShell continua só como reserva; a leva nunca é reenviada
  pela reserva depois de o ajudante confirmar alguma etiqueta.
- Sem PowerShell, a verificação de impressoras locais e compartilhadas também
  deixava todas como offline; agora usa a lista do ajudante.

### Mudanças
- O erro de gravação da configuração diz o que falhou em cada caminho e vai para
  o log; a mensagem não manda mais "tentar como administrador". A mesma chave
  pode ser usada de novo.
- Cifra com 30 s de prazo e uma segunda tentativa pelo PowerShell quando ele
  existe mas falhou (primeiro uso lento).
- `--testar-cifra [--json]` confere a gravação cifrada sem ativar nada.
- CI: o ajudante é conferido contra o PowerShell (DPAPI nos dois sentidos,
  lista igual ao Get-Printer, spooler e UAC) e o executável é testado com o
  PowerShell desligado.

## 1.2.1 — 2026-12-21 (volume: ondas grandes)

### Mudanças
- **Leva inteira de uma vez por impressora:** impressora local/USB recebe a leva
  num único PowerShell, que prepara o acesso ao spooler uma vez e envia cada
  etiqueta como um documento. Antes era um PowerShell por etiqueta (cerca de
  0,85 s cada na produção).
- **Uma busca por vez:** pedido do polling ou do Realtime no meio de um ciclo só
  marca "buscar de novo"; fila cheia busca de novo na hora. A leva de uma
  impressora sai na ordem em que o WMS entregou; impressoras diferentes andam
  em paralelo, e uma travada não segura as outras.
- **Aviso ao WMS a cada etiqueta:** o resultado vai assim que a etiqueta sai (os
  que chegam enquanto um aviso está em andamento vão juntos no seguinte), não no
  fim do lote. Uma queda no meio da leva não reimprime o que já saiu.
- Busca padrão de 30 trabalhos por vez (antes 10). Arquivos temporários com nome
  único (impressoras em paralelo).
- `--imprimir-teste --lote=N [--um-a-um]` mede o tempo de uma leva; o CI compara
  os dois jeitos no spooler do Windows a cada compilação.

## 1.2.0 — 2026-12-21 (instalador para Windows, aplicativo e serviço)

### Novidades
- **Serviço sobe sem chave:** sem configuração, o agente fica em `aguardando_ativacao`
  e espera a chave pelo aplicativo, em vez de pedir no terminal ou encerrar.
- **Interface local `127.0.0.1:17890`** para o aplicativo (fase 2): status, primeira
  ativação, busca de impressoras, etiqueta de teste e recarga da configuração. Exige
  token local; recusa pedidos de páginas da internet (`Origin`) e `Host` estranho.
- **Busca de impressoras** (`--descobrir`, `/v1/impressoras/procurar`): Get-Printer e
  Get-PrinterPort, sugestão de cadastro (REDE ou USB) e de linguagem pelo driver,
  aviso para nomes proibidos e impressoras de perfil. Busca opcional da porta 9100
  na rede local. Roda também ao iniciar e grava o resultado no log.
- **Etiqueta de teste** em ZPL, EPL e TSPL.
- **Proxy corporativo:** `PROXY_URL`, `HTTPS_PROXY` ou proxy WinHTTP do Windows, para
  as chamadas HTTPS e o WebSocket do tempo real.
- **Desativação no WMS:** ao receber `AGENT_NAO_AUTORIZADO`, para de buscar a fila,
  mostra a fase `desativado` e confere de novo a cada 5 minutos.
- **Troca de chave** com `--trocar-chave --key=UUID` (administrador), que avisa o
  serviço em execução.
- **Impressora nova sem reiniciar:** pedido para uma impressora que o agente ainda
  não conhece faz ele recarregar a lista do WMS; a recarga de 5 minutos também traz
  as impressoras.
- **Impressoras encontradas no WMS:** cada busca (ao iniciar, a cada 6 horas e pelo
  aplicativo) vai para `registrar_impressoras_descobertas`, que alimenta a aba
  "Impressoras encontradas" de Configurações de Impressão. Sem conexão, a lista fica
  guardada e vai quando o agente conectar; WMS sem a função = envio desligado até o
  próximo início, sem afetar a impressão.
- **Cadastrar impressora pelo aplicativo:** na lista de impressoras encontradas, Cadastrar leva a
  impressora ao WMS ligada a este agente (`POST /v1/impressoras/cadastrar` →
  `rpc_agente_cadastrar_impressora`), e Imprimir teste confere na hora. Com o WMS sem a função, o
  aplicativo orienta a cadastrar em Configurações de Impressão.
- **Impressora desativada no WMS some do agente:** o cadastro é relido a cada 1 minuto (antes, 5),
  ao procurar impressoras e antes de Imprimir teste; com a política `impressora_select_agente` no WMS,
  chega na hora pelo Realtime. Teste de impressora desativada avisa e não imprime. O log só registra a
  lista de impressoras e templates quando ela muda.
- **`--imprimir-teste --impressora=NOME [--linguagem=EPL]`** imprime a etiqueta de
  teste direto no Windows, sem o WMS.

### Correções
- **Impressão USB/spooler no executável:** o `raw-print.ps1` ficava no disco virtual
  do `.exe`, que o PowerShell não abre; a impressão falhava mostrando só o cabeçalho
  do PowerShell. O script agora vai em memória (`-EncodedCommand`). O GitHub testa a
  impressão de verdade com o `.exe` compilado.

### Mudanças
- **Node 22** com `@yao-pkg/pkg` (o `pkg` original e o Node 18 foram descontinuados).
- **Configuração e logs no ProgramData** (`C:\ProgramData\CORE LogiTrack\Agente de
  impressao`), com permissões só para Sistema e Administradores. Gravar ao lado do
  `.exe` falhava dentro de Program Files.
- **Migração automática** da 1.1.0 (`config.encrypted`, renomeado depois de copiado)
  e da 1.0.0 (`.env`, apagado depois de copiado, porque tinha a senha em texto puro).
- Sem internet, o agente tenta de novo para sempre (10 s até 60 s entre tentativas),
  em vez de desistir após 10 tentativas.
- Nome exibido do serviço: "CORE LogiTrack - Agente de impressão". O nome interno
  continua `LogiTrackPrintAgent`.

### Segurança
- Credenciais não passam mais por arquivo temporário em texto puro: vão ao DPAPI por
  variável de ambiente e voltam pela saída padrão. Gravação atômica da configuração.
- Fim dos `execSync` com texto montado em `config-store.js` e `service-install.js`:
  tudo usa `execFile`/`execFileSync` com argumentos em lista e scripts PowerShell
  fixos em `-EncodedCommand` (regra A25).
- No Windows, se o DPAPI falhar, a configuração não é mais gravada só com ofuscação.

### Testes e compilação
- 39 testes automáticos (`npm test`): ciclo do agente, busca de impressoras, proxy (com proxy real
  local para fetch e WebSocket), configuração, migração, interface local e etiqueta
  de teste.
- GitHub Actions: testes no Linux e no Windows, compilação do `.exe` numa máquina
  Windows, conferência do executável e sha256 como artefato.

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
