/**
 * LOGITRACK PRINT AGENT — Classe Principal
 * 
 * Orquestra todos os módulos:
 * - Inicialização e carga de configuração do banco
 * - Loop de polling para buscar jobs pendentes
 * - Listener Realtime para jobs instantâneos
 * - Listener Realtime para invalidação de cache de templates
 * - Polling periódico de templates (safety net)
 * - Heartbeat periódico
 * - Verificação de status das impressoras
 * - Processamento e impressão dos jobs
 */

const { config } = require('./config');
const { initSupabase, encerrarSupabase, callRpc, getClient } = require('./supabase');
const printer = require('./printer');
const { enviarParaImpressora, verificarTodasImpressoras } = printer;
const { renderizarTemplate, atualizarCacheTemplates } = require('./renderer');
const { gerarEtiquetaTeste } = require('./etiqueta-teste');
const estado = require('./estado');
const logger = require('./logger');
const os = require('os');

// Intervalo de recarga periódica de templates (safety net caso o Realtime caia)
// Impressoras e templates relidos do WMS a cada minuto (rede de segurança do
// Realtime: impressora desativada ou trocada de agente some da lista em até 1 min)
const TEMPLATES_RELOAD_INTERVAL_MS = 60 * 1000;

// Código devolvido pelas RPCs quando o agente foi desativado no WMS
// (ou quando a sessão não pertence a ele): ver _fn_agent_autorizado.
const CODIGO_NAO_AUTORIZADO = 'AGENT_NAO_AUTORIZADO';

class AgenteDesativadoError extends Error {
  constructor() {
    super('Este agente está desativado no WMS. Peça ao administrador para reativar.');
    this.name = 'AgenteDesativadoError';
  }
}

function naoAutorizado(resultado) {
  return Boolean(resultado && resultado.success === false &&
    (resultado.codigo === CODIGO_NAO_AUTORIZADO || resultado.code === CODIGO_NAO_AUTORIZADO));
}

class LogiTrackPrintAgent {
  /**
   * @param {{ aoDesativar?: () => void }} opcoes
   *   aoDesativar: chamado quando o WMS informa que o agente foi desativado
   */
  constructor({ aoDesativar } = {}) {
    this.aoDesativar = aoDesativar || (() => {});
    this.cliente = null;          // cliente Supabase deste agente
    this.cancelado = false;       // parar() chamado durante o início
    this.impressoras = [];        // Config das impressoras (do banco)
    this.impressorasMap = {};     // Mapa por ID para acesso rápido
    this.templates = [];          // Templates de etiquetas
    this.tenantId = null;
    this.armazemId = null;
    this.isRunning = false;
    this.pollingTimer = null;
    this.cicloAtual = null;               // Busca da fila em andamento (uma por vez)
    this.buscarDeNovo = false;            // Pedido de busca chegou durante o ciclo
    this.relatorioFila = [];              // Resultados ainda não enviados ao WMS
    this.relatorioEnvio = null;           // Envio de resultados em andamento
    this.heartbeatTimer = null;
    this.printerCheckTimer = null;
    this.realtimeChannel = null;
    this.templatesChannel = null;         // Canal Realtime para etiqueta_template
    this.impressorasChannel = null;       // Canal Realtime para impressora (deste agente)
    this.templatesReloadTimer = null;     // Timer de recarga periódica de templates
    this.descobertasPendentes = null;     // Última busca ainda não enviada ao WMS
    this.descobertasIndisponivel = false; // WMS sem registrar_impressoras_descobertas
    this.stats = {
      jobsProcessados: 0,
      jobsImpressos: 0,
      jobsErro: 0,
      iniciadoEm: null,
    };
  }

  /**
   * Inicializa o agent: autentica, carrega config, inicia loops.
   */
  async iniciar() {
    try {
      logger.info('═══════════════════════════════════════════════════');
      logger.info(`  LOGITRACK PRINT AGENT v${config.version}`);
      logger.info(`  Agent ID: ${config.agentId}`);
      logger.info(`  Hostname: ${os.hostname()}`);
      logger.info(`  SO: ${os.platform()} ${os.release()}`);
      logger.info('═══════════════════════════════════════════════════');

      estado.definirFase('iniciando', 'Conectando ao WMS');

      // 1. Conectar ao Supabase
      logger.info('Conectando ao Supabase...');
      this.cliente = await initSupabase();
      this.conferirCancelamento();
      logger.info('Conexão estabelecida');
      estado.registrarContato();

      // 2. Carregar configuração do banco
      logger.info('Carregando configuração...');
      await this.carregarConfiguracao();
      this.conferirCancelamento();

      // 3. Verificar impressoras
      logger.info('Verificando impressoras...');
      await this.verificarImpressoras();
      this.conferirCancelamento();

      // 4. Enviar heartbeat inicial
      await this.enviarHeartbeat();
      this.conferirCancelamento();

      // 5. Iniciar loops
      this.isRunning = true;
      this.stats.iniciadoEm = new Date();

      this.iniciarPolling();
      this.iniciarHeartbeat();
      this.iniciarVerificacaoImpressoras();
      this.iniciarRealtime();
      this.iniciarRealtimeTemplates();
      this.iniciarRealtimeImpressoras();
      this.iniciarReloadPeriodicoTemplates();

      estado.definirFase('conectado');
      if (this.descobertasPendentes) this.registrarDescobertas(this.descobertasPendentes).catch(() => {});

      logger.info('═══════════════════════════════════════════════════');
      logger.info('  Agent iniciado e aguardando jobs de impressão');
      logger.info(`  Impressoras: ${this.impressoras.length}`);
      logger.info(`  Templates: ${this.templates.length}`);
      logger.info(`  Polling: a cada ${config.pollingIntervalMs}ms`);
      logger.info(`  Heartbeat: a cada ${config.heartbeatIntervalMs}ms`);
      logger.info(`  Recarga de impressoras e templates: a cada ${TEMPLATES_RELOAD_INTERVAL_MS / 1000}s`);
      logger.info('═══════════════════════════════════════════════════');
    } catch (err) {
      logger.error(`Erro fatal ao iniciar o agent: ${err.message}`);
      throw err;
    }
  }

  /**
   * Interrompe um início que foi cancelado por parar() (troca de chave,
   * recarga ou novo início).
   */
  conferirCancelamento() {
    if (this.cancelado) {
      throw new Error('Início cancelado');
    }
  }

  /**
   * Para o agent graciosamente.
   */
  async parar() {
    logger.info('Parando o agent...');
    this.isRunning = false;
    this.cancelado = true;

    if (this.pollingTimer) clearInterval(this.pollingTimer);
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.printerCheckTimer) clearInterval(this.printerCheckTimer);
    if (this.templatesReloadTimer) clearInterval(this.templatesReloadTimer);
    this.pollingTimer = this.heartbeatTimer = this.printerCheckTimer = this.templatesReloadTimer = null;

    await encerrarSupabase(this.cliente);
    this.cliente = null;
    this.realtimeChannel = null;
    this.templatesChannel = null;
    this.impressorasChannel = null;

    logger.info(`Agent parado. Estatísticas da sessão:`);
    logger.info(`  Jobs processados: ${this.stats.jobsProcessados}`);
    logger.info(`  Jobs impressos: ${this.stats.jobsImpressos}`);
    logger.info(`  Jobs com erro: ${this.stats.jobsErro}`);

    const uptime = this.stats.iniciadoEm
      ? Math.round((Date.now() - this.stats.iniciadoEm.getTime()) / 1000)
      : 0;
    logger.info(`  Uptime: ${Math.floor(uptime / 3600)}h ${Math.floor((uptime % 3600) / 60)}m ${uptime % 60}s`);
  }

  // ============================================================
  // CARREGAMENTO DE CONFIGURAÇÃO
  // ============================================================

  /**
   * Carrega impressoras e templates do banco via RPC.
   */
  async carregarConfiguracao() {
    const resultado = await callRpc('obter_config_impressao', {
      p_agent_id: config.agentId,
    });

    if (naoAutorizado(resultado)) {
      throw new AgenteDesativadoError();
    }
    if (!resultado?.success) {
      throw new Error(`Falha ao carregar configuração: ${resultado?.error || 'Resposta inválida'}`);
    }

    this.tenantId = resultado.tenant_id;
    this.armazemId = resultado.armazem_id;
    this.impressoras = resultado.impressoras || [];
    this.templates = resultado.templates || [];

    // Montar mapa de impressoras por ID
    this.impressorasMap = {};
    for (const imp of this.impressoras) {
      this.impressorasMap[imp.id] = imp;
    }

    // Atualizar cache do renderer
    atualizarCacheTemplates(this.templates);

    // A lista é relida a cada minuto: só registra no log quando muda.
    const assinatura = JSON.stringify(this.impressoras.map((i) => [i.id, i.nome, i.tipo_conexao, i.endereco_ip, i.porta, i.nome_sistema, i.linguagem]).sort());
    if (assinatura === this.assinaturaImpressoras) return;
    this.assinaturaImpressoras = assinatura;

    if (this.impressoras.length === 0) {
      logger.warn('⚠️  Nenhuma impressora ativa vinculada a este agente no WMS.');
    }

    for (const imp of this.impressoras) {
      logger.info(`  📠 ${imp.nome} (${imp.codigo}) — ${imp.tipo_conexao} ${imp.tipo_conexao === 'REDE' ? `${imp.endereco_ip}:${imp.porta}` : imp.nome_sistema || 'sem nome_sistema'} — Setor: ${imp.setor_uso}`);
    }
  }

  // ============================================================
  // POLLING — BUSCA PERIÓDICA DE JOBS
  // ============================================================

  iniciarPolling() {
    this.pollingTimer = setInterval(() => {
      if (this.isRunning) {
        this.processarJobsPendentes().catch(err => {
          logger.error(`Erro no ciclo de polling: ${err.message}`);
        });
      }
    }, config.pollingIntervalMs);

    logger.debug(`Polling iniciado a cada ${config.pollingIntervalMs}ms`);
  }

  /**
   * Busca e processa jobs pendentes. Chamada pelo polling e pelo Realtime.
   *
   * Um ciclo por vez (1.2.1): pedido que chega no meio de um ciclo só marca
   * "buscar de novo", e o ciclo repete enquanto houver pedido ou a fila vier
   * cheia. Assim uma leva grande não é dividida entre buscas que correm
   * juntas e saem fora de ordem.
   */
  processarJobsPendentes() {
    if (this.cicloAtual) {
      this.buscarDeNovo = true;
      return this.cicloAtual;
    }
    this.cicloAtual = (async () => {
      try {
        let repetir = true;
        while (repetir && this.isRunning) {
          this.buscarDeNovo = false;
          const qtd = await this.executarCiclo();
          repetir = this.buscarDeNovo || qtd >= config.jobsPerCycle;
        }
      } finally {
        this.cicloAtual = null;
      }
    })();
    return this.cicloAtual;
  }

  /** Um ciclo: busca até jobsPerCycle trabalhos e imprime. Devolve quantos vieram. */
  async executarCiclo() {
    try {
      const resultado = await callRpc('buscar_jobs_pendentes', {
        p_agent_id: config.agentId,
        p_limite: config.jobsPerCycle,
      });

      if (naoAutorizado(resultado)) {
        this.marcarDesativado();
        return 0;
      }
      if (!resultado?.success) {
        logger.warn(`Falha ao buscar jobs: ${resultado?.error}`);
        return 0;
      }
      estado.registrarContato();

      const jobs = resultado.jobs || [];
      if (jobs.length === 0) return 0;

      logger.info(`📋 ${jobs.length} job(s) pendente(s) encontrado(s)`);

      // Uma fila por impressora, na ordem que o banco entregou (prioridade,
      // depois chegada). Impressoras diferentes andam em paralelo: uma
      // travada não segura as outras.
      const porImpressora = new Map();
      for (const job of jobs) {
        if (!porImpressora.has(job.impressora_id)) porImpressora.set(job.impressora_id, []);
        porImpressora.get(job.impressora_id).push(job);
      }
      await Promise.all([...porImpressora.entries()].map(([id, lista]) => this.imprimirLeva(id, lista)));
      await this.esvaziarRelatorio();
      return jobs.length;
    } catch (err) {
      logger.error(`Erro ao processar jobs pendentes: ${err.message}`);
      estado.definirFase('sem_conexao', 'Sem conexão com o WMS. Tentando de novo.');
      await this.esvaziarRelatorio().catch(() => {});
      return 0;
    }
  }

  /**
   * Imprime a leva de uma impressora: monta as etiquetas e manda tudo de uma
   * vez (printer.enviarLoteParaImpressora). Cada resultado vai para o WMS
   * assim que a etiqueta sai.
   */
  async imprimirLeva(impressoraId, jobs) {
    let impressora = this.impressorasMap[impressoraId];
    // Impressora cadastrada no WMS depois que o agente iniciou: recarrega a
    // lista antes de desistir dos pedidos.
    if (!impressora) {
      logger.info(`Impressora ${impressoraId} ainda não conhecida — recarregando a lista do WMS...`);
      await this.recarregarConfiguracao();
      impressora = this.impressorasMap[impressoraId];
    }

    const prontos = [];
    for (const job of jobs) {
      this.stats.jobsProcessados++;
      logger.info(`🖨️  Processando job ${job.id.substring(0, 8)}... → ${impressora?.nome || 'impressora desconhecida'} (tentativa ${job.tentativa})`);
      if (!impressora) {
        logger.error(`Impressora ${impressoraId} não encontrada no agent`);
        this.concluirJob(job, impressora, { job_id: job.id, status: 'ERRO', erro_mensagem: 'Impressora não encontrada na configuração do agent' });
        continue;
      }
      const render = await renderizarTemplate(job.template_id, job.dados, impressora.linguagem || 'ZPL');
      if (!render.success) {
        logger.error(`Erro ao renderizar template: ${render.erro}`);
        this.concluirJob(job, impressora, { job_id: job.id, status: 'ERRO', erro_mensagem: `Erro de renderização: ${render.erro}` });
        continue;
      }
      prontos.push({ job, render });
    }
    if (prontos.length === 0) return;

    await printer.enviarLoteParaImpressora(
      impressora,
      prontos.map(({ job, render }) => ({ comando: render.comando, copias: job.quantidade_copias || 1 })),
      (i, r) => {
        const { job, render } = prontos[i];
        this.concluirJob(job, impressora, this.resultadoImpressao(job, impressora, render, r));
      }
    );
  }

  /** Resultado de uma etiqueta enviada, no formato de atualizar_status_job. */
  resultadoImpressao(job, impressora, render, r) {
    if (r.success) {
      logger.info(`✅ Job ${job.id.substring(0, 8)} impresso com sucesso em "${impressora.nome}"`);
      const vazios = render.camposVazios || [];
      if (vazios.length > 0) {
        logger.warn(`⚠️  Job ${job.id.substring(0, 8)} impresso com campos sem valor: ${vazios.join(', ')}`);
      }
      return {
        job_id: job.id,
        status: 'IMPRESSO',
        comando_gerado: render.comando,
        // Aviso, não erro: a etiqueta saiu, mas com campos em branco (A29/AG3)
        erro_mensagem: vazios.length > 0 ? `AVISO: campos sem valor: ${vazios.join(', ')}` : null,
      };
    }
    logger.error(`❌ Job ${job.id.substring(0, 8)} falhou: ${r.message}`);
    return { job_id: job.id, status: 'ERRO', comando_gerado: render.comando, erro_mensagem: r.message };
  }

  /** Conta, mostra no aplicativo e manda o resultado para o WMS. */
  concluirJob(job, impressora, res) {
    if (res.status === 'IMPRESSO') this.stats.jobsImpressos++;
    else this.stats.jobsErro++;
    estado.registrarImpressao({
      jobId: job.id,
      impressora: impressora?.nome || 'Impressora desconhecida',
      tipo: job.tipo_documento_origem || 'Etiqueta',
      status: res.status === 'IMPRESSO' ? 'impressa' : 'falhou',
      mensagem: res.status === 'IMPRESSO' ? null : res.erro_mensagem,
    });
    this.relatorioFila.push(res);
    this.dispararRelatorio();
  }

  /**
   * Envia ao WMS os resultados assim que chegam (1.2.1). Enquanto um envio
   * está em andamento, os próximos se juntam e vão no seguinte: na prática,
   * cada etiqueta é avisada logo depois de sair, com poucas chamadas.
   */
  dispararRelatorio() {
    if (this.relatorioEnvio || this.relatorioFila.length === 0) return;
    const lote = this.relatorioFila.splice(0);
    this.relatorioEnvio = this.enviarRelatorio(lote).finally(() => {
      this.relatorioEnvio = null;
      this.dispararRelatorio();
    });
  }

  async enviarRelatorio(resultados) {
    try {
      await callRpc('atualizar_status_jobs_batch', { p_resultados: resultados });
    } catch (batchErr) {
      // Fallback: reportar um a um
      logger.warn('Batch update falhou, reportando individualmente...');
      for (const res of resultados) {
        try {
          await callRpc('atualizar_status_job', {
            p_job_id: res.job_id,
            p_status: res.status,
            p_comando_gerado: res.comando_gerado || null,
            p_erro_mensagem: res.erro_mensagem || null,
          });
        } catch (singleErr) {
          logger.error(`Falha ao reportar job ${res.job_id}: ${singleErr.message}`);
        }
      }
    }
  }

  /** Espera todos os resultados pendentes chegarem ao WMS. */
  async esvaziarRelatorio() {
    while (this.relatorioEnvio || this.relatorioFila.length > 0) {
      if (!this.relatorioEnvio) this.dispararRelatorio();
      await this.relatorioEnvio;
    }
  }

  /**
   * Chamado quando o WMS responde que este agente não está autorizado
   * (desativado). Para os ciclos e avisa quem iniciou o agente.
   */
  marcarDesativado() {
    if (!this.isRunning) return;
    logger.warn('⛔ O WMS informou que este agente está desativado. Parando de buscar a fila.');
    estado.definirFase('desativado', new AgenteDesativadoError().message);
    this.parar()
      .catch(() => {})
      .finally(() => this.aoDesativar());
  }

  /**
   * Imprime a etiqueta de teste em uma impressora cadastrada para este agente.
   * @returns {Promise<{ ok: boolean, codigo?: string, mensagem: string }>}
   */
  async imprimirTeste(impressoraId) {
    // Confere no WMS antes: a impressora pode ter sido desativada agora há pouco.
    await this.recarregarConfiguracao({ forcar: true });
    const impressora = this.impressorasMap[impressoraId];
    if (!impressora) {
      return {
        ok: false, status: 404, codigo: 'IMPRESSORA_INATIVA',
        mensagem: 'Esta impressora não está mais ativa para este agente no WMS. Confira em Configurações de Impressão.',
      };
    }
    const comando = gerarEtiquetaTeste(impressora.linguagem, {
      impressora: impressora.nome,
      agente: config.agentNome,
      quando: new Date(),
      larguraMm: impressora.largura_mm,
      alturaMm: impressora.altura_mm,
    });
    const r = await enviarParaImpressora(impressora, comando, 1);
    estado.registrarImpressao({
      impressora: impressora.nome,
      tipo: 'Etiqueta de teste',
      status: r.success ? 'impressa' : 'falhou',
      mensagem: r.success ? null : r.message,
      teste: true,
    });
    return r.success
      ? { ok: true, mensagem: `Etiqueta de teste enviada para ${impressora.nome}.` }
      : { ok: false, status: 502, codigo: 'FALHA_NA_IMPRESSAO', mensagem: r.message };
  }

  /**
   * Cadastra no WMS uma impressora encontrada neste computador, ligada a
   * este agente (rpc_agente_cadastrar_impressora). As regras ficam no
   * banco; aqui só passa os campos conhecidos e recarrega a lista.
   */
  async cadastrarImpressora(dados = {}) {
    const CAMPOS = ['nome', 'codigo', 'nome_sistema', 'tipo_conexao', 'endereco_ip', 'porta', 'linguagem', 'largura_mm', 'altura_mm', 'dpi', 'setor_uso'];
    const p_dados = {};
    for (const c of CAMPOS) {
      const v = dados[c];
      if (v === undefined || v === null) continue;
      if (typeof v === 'string' || typeof v === 'number') p_dados[c] = typeof v === 'string' ? v.slice(0, 200) : v;
    }

    let r;
    try {
      r = await callRpc('rpc_agente_cadastrar_impressora', { p_agent_id: config.agentId, p_dados });
    } catch (err) {
      if (/Could not find the function|PGRST202/i.test(err.message || '')) {
        return {
          ok: false, status: 501, codigo: 'FUNCAO_INDISPONIVEL',
          mensagem: 'O WMS ainda não aceita cadastro pelo agente. Cadastre a impressora no WMS, em Configurações de Impressão.',
        };
      }
      return { ok: false, status: 503, codigo: 'SEM_CONEXAO', mensagem: 'Não foi possível falar com o WMS. Confira a internet deste computador e tente de novo.' };
    }

    if (!r || !r.success) {
      const codigo = r?.codigo || 'RECUSADO';
      logger.warn(`Cadastro de impressora recusado pelo WMS: ${codigo}`);
      return {
        ok: false,
        status: codigo === 'IMPRESSORA_JA_CADASTRADA' ? 409 : codigo === 'AGENT_NAO_AUTORIZADO' ? 403 : 400,
        codigo,
        mensagem: r?.mensagem || r?.error || 'O WMS recusou o cadastro.',
        impressora: r?.impressora,
      };
    }

    logger.info(`Impressora cadastrada no WMS pelo aplicativo: ${r.impressora?.nome} (${r.impressora?.codigo})`);
    await this.recarregarConfiguracao({ forcar: true });
    return { ok: true, mensagem: r.mensagem || 'Impressora cadastrada no WMS.', impressora: r.impressora };
  }

  /**
   * Envia ao WMS as impressoras encontradas na última busca (aba "Impressoras
   * encontradas" de Configurações de Impressão). Não bloqueia nada: sem conexão
   * guarda para o próximo início; WMS sem a função = ignora até reiniciar.
   */
  async registrarDescobertas(resultado) {
    const CAMPOS = ['nome_sistema', 'driver', 'porta', 'tipo_conexao', 'endereco_ip', 'porta_tcp', 'linguagem_sugerida',
      'compartilhada', 'virtual', 'etiqueta', 'nome_permitido', 'observacao'];
    const lista = (resultado?.impressoras || []).slice(0, 300).map((i) => {
      const item = {};
      for (const c of CAMPOS) {
        const v = i[c];
        if (v === undefined || v === null) continue;
        if (typeof v === 'string') item[c] = v.slice(0, 300);
        else if (typeof v === 'number' || typeof v === 'boolean') item[c] = v;
      }
      return item;
    });

    if (this.descobertasIndisponivel) return { ok: false, codigo: 'FUNCAO_INDISPONIVEL' };
    if (!this.isRunning) {
      this.descobertasPendentes = resultado;
      return { ok: false, codigo: 'AGENTE_PARADO' };
    }

    try {
      const r = await callRpc('registrar_impressoras_descobertas', { p_agent_id: config.agentId, p_impressoras: lista });
      this.descobertasPendentes = null;
      if (!r || !r.success) {
        logger.warn(`WMS recusou a lista de impressoras encontradas: ${r?.codigo || 'RECUSADO'}`);
        return { ok: false, codigo: r?.codigo || 'RECUSADO' };
      }
      logger.debug(`Impressoras encontradas enviadas ao WMS: ${r.registradas}`);
      return { ok: true, registradas: r.registradas };
    } catch (err) {
      if (/Could not find the function|PGRST202/i.test(err.message || '')) {
        this.descobertasIndisponivel = true;
        this.descobertasPendentes = null;
        logger.info('O WMS ainda não recebe a lista de impressoras encontradas; o envio fica desligado até o próximo início.');
        return { ok: false, codigo: 'FUNCAO_INDISPONIVEL' };
      }
      this.descobertasPendentes = resultado;
      logger.warn(`Não foi possível enviar as impressoras encontradas ao WMS: ${err.message}`);
      return { ok: false, codigo: 'SEM_CONEXAO' };
    }
  }



  // ============================================================
  // REALTIME — RECEBE EVENTOS INSTANTÂNEOS DE JOBS
  // ============================================================

  iniciarRealtime() {
    try {
      const supabase = this.cliente || getClient();
      if (!supabase) {
        logger.warn('Supabase client não disponível para Realtime');
        return;
      }

      // Ouvir INSERTs na fila_impressao para o armazém deste agent
      this.realtimeChannel = supabase
        .channel('fila_impressao_agent')
        .on(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'fila_impressao',
            filter: `armazem_id=eq.${this.armazemId}`,
          },
          (payload) => {
            if (!this.isRunning) return;
            logger.debug('Evento Realtime recebido: novo job na fila');
            // Dispara processamento imediato (sem esperar o polling)
            this.processarJobsPendentes().catch(err => {
              logger.error(`Erro ao processar evento Realtime: ${err.message}`);
            });
          }
        )
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') {
            logger.info('📡 Realtime conectado — recebendo eventos da fila de impressão');
          } else if (status === 'CHANNEL_ERROR') {
            logger.warn('⚠️  Erro no canal Realtime — usando apenas polling');
          } else if (status === 'TIMED_OUT') {
            logger.warn('⚠️  Timeout no Realtime — usando apenas polling');
          }
        });
    } catch (err) {
      logger.warn(`Realtime não disponível: ${err.message}. Usando apenas polling.`);
    }
  }

  // ============================================================
  // REALTIME — INVALIDAÇÃO DE CACHE DE TEMPLATES
  // ============================================================

  /**
   * Escuta mudanças em etiqueta_template do tenant e recarrega o cache
   * imediatamente. Evita cache stale quando um template é editado no painel
   * web enquanto o agent está rodando.
   */
  iniciarRealtimeTemplates() {
    try {
      const supabase = this.cliente || getClient();
      if (!supabase) {
        logger.warn('Supabase client não disponível para Realtime de templates');
        return;
      }

      this.templatesChannel = supabase
        .channel('etiqueta_template_agent')
        .on(
          'postgres_changes',
          {
            event: '*',  // INSERT, UPDATE, DELETE
            schema: 'public',
            table: 'etiqueta_template',
            filter: `tenant_id=eq.${this.tenantId}`,
          },
          (payload) => {
            if (!this.isRunning) return;
            const evento = payload.eventType;
            const templateId = payload.new?.id || payload.old?.id || '';
            logger.info(`🔄 Template ${evento} (${templateId.substring(0, 8)}) — recarregando cache...`);
            this.recarregarTemplates().catch(err => {
              logger.error(`Erro ao recarregar templates via Realtime: ${err.message}`);
            });
          }
        )
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') {
            logger.info('📡 Realtime de templates conectado');
          } else if (status === 'CHANNEL_ERROR') {
            logger.warn('⚠️  Erro no canal Realtime de templates — polling periódico ainda ativo como fallback');
          } else if (status === 'TIMED_OUT') {
            logger.warn('⚠️  Timeout no Realtime de templates — polling periódico ainda ativo como fallback');
          }
        });
    } catch (err) {
      logger.warn(`Realtime de templates não disponível: ${err.message}. Polling periódico ainda ativo.`);
    }
  }

  // ============================================================
  // POLLING PERIÓDICO DE TEMPLATES — SAFETY NET
  // ============================================================

  /**
   * Impressora criada, alterada ou desativada no WMS para este agente:
   * relê a lista na hora. Depende da política impressora_select_agente
   * (o usuário do agente não é um usuário do WMS); sem ela o canal conecta,
   * mas não recebe nada, e vale a recarga de 1 minuto.
   */
  iniciarRealtimeImpressoras() {
    try {
      const supabase = this.cliente || getClient();
      if (!supabase || !config.agentId) return;
      this.impressorasChannel = supabase
        .channel('impressora_agent')
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'impressora', filter: `agent_id=eq.${config.agentId}` },
          (payload) => {
            if (!this.isRunning) return;
            const nome = payload.new?.nome || payload.old?.nome || '';
            logger.info(`🔄 Impressora ${nome} alterada no WMS — recarregando a lista...`);
            this.recarregarConfiguracao({ forcar: true }).catch((err) => {
              logger.error(`Erro ao recarregar impressoras via Realtime: ${err.message}`);
            });
          }
        )
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') logger.info('📡 Realtime de impressoras conectado');
          else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            logger.warn('⚠️  Realtime de impressoras indisponível — a recarga de 1 minuto continua');
          }
        });
    } catch (err) {
      logger.warn(`Realtime de impressoras não disponível: ${err.message}. A recarga de 1 minuto continua.`);
    }
  }

  /**
   * Rede de segurança do Realtime: relê impressoras e templates a cada minuto.
   */
  iniciarReloadPeriodicoTemplates() {
    this.templatesReloadTimer = setInterval(() => {
      if (this.isRunning) {
        this.recarregarConfiguracao({ forcar: true }).catch(err => {
          logger.error(`Erro na recarga periódica: ${err.message}`);
        });
      }
    }, TEMPLATES_RELOAD_INTERVAL_MS);

    logger.debug(`Reload periódico de templates iniciado a cada ${TEMPLATES_RELOAD_INTERVAL_MS}ms`);
  }

  /**
   * Recarrega impressoras e templates do WMS. Usada quando chega um pedido
   * para uma impressora desconhecida (no máximo uma vez a cada 10 s) e na
   * recarga periódica.
   */
  async recarregarConfiguracao({ forcar = false } = {}) {
    const agora = Date.now();
    if (!forcar && this.ultimaRecarga && agora - this.ultimaRecarga < 10000) return;
    this.ultimaRecarga = agora;
    try {
      const antes = this.impressoras.length;
      await this.carregarConfiguracao();
      this.publicarImpressoras(estado.obter().impressoras.map((i) => ({ impressora_id: i.id, status: i.status })));
      if (this.impressoras.length !== antes) {
        logger.info(`Lista de impressoras atualizada: ${this.impressoras.length} impressora(s).`);
      }
    } catch (err) {
      if (err instanceof AgenteDesativadoError) {
        this.marcarDesativado();
        return;
      }
      logger.warn(`Não foi possível recarregar a configuração: ${err.message}`);
    }
  }

  /**
   * Chama obter_config_impressao para pegar templates atualizados e
   * repopula o cache do renderer. NÃO recarrega impressoras aqui —
   * mudança de impressora tem outro fluxo (heartbeat + verificação).
   */
  async recarregarTemplates() {
    try {
      const resultado = await callRpc('obter_config_impressao', {
        p_agent_id: config.agentId,
      });

      if (!resultado?.success) {
        logger.warn(`Falha ao recarregar templates: ${resultado?.error || 'resposta inválida'}`);
        return;
      }

      const novosTemplates = resultado.templates || [];
      this.templates = novosTemplates;
      atualizarCacheTemplates(this.templates);
      logger.debug(`✅ Cache de templates atualizado: ${novosTemplates.length} template(s)`);
    } catch (err) {
      logger.error(`Erro ao recarregar templates: ${err.message}`);
    }
  }

  // ============================================================
  // HEARTBEAT — SINAL DE VIDA
  // ============================================================

  iniciarHeartbeat() {
    this.heartbeatTimer = setInterval(() => {
      if (this.isRunning) {
        this.enviarHeartbeat().catch(err => {
          logger.error(`Erro no heartbeat: ${err.message}`);
        });
      }
    }, config.heartbeatIntervalMs);

    logger.debug(`Heartbeat iniciado a cada ${config.heartbeatIntervalMs}ms`);
  }

  async enviarHeartbeat() {
    try {
      // Obter status atualizado das impressoras
      const impressorasStatus = await verificarTodasImpressoras(this.impressoras);
      this.publicarImpressoras(impressorasStatus);

      const resposta = await callRpc('registrar_heartbeat_agent', {
        p_agent_id: config.agentId,
        p_versao: config.version,
        p_hostname: os.hostname(),
        p_sistema_operacional: `${os.platform()} ${os.release()}`,
        p_ip_local: this.getIpLocal(),
        p_impressoras_status: impressorasStatus,
      });

      if (naoAutorizado(resposta)) {
        this.marcarDesativado();
        return;
      }

      estado.registrarContato();
      if (this.isRunning) estado.definirFase('conectado');
      logger.debug(`💓 Heartbeat enviado — ${impressorasStatus.filter(i => i.status === 'ONLINE').length}/${impressorasStatus.length} impressoras online`);
    } catch (err) {
      logger.error(`Erro ao enviar heartbeat: ${err.message}`);
      if (this.isRunning) estado.definirFase('sem_conexao', 'Sem conexão com o WMS. Tentando de novo.');
    }
  }

  /**
   * Atualiza a lista de impressoras mostrada no painel do aplicativo.
   */
  publicarImpressoras(statusList) {
    const porId = Object.fromEntries((statusList || []).map((s) => [s.impressora_id, s.status]));
    estado.definirImpressoras(this.impressoras.map((imp) => ({
      id: imp.id,
      nome: imp.nome,
      codigo: imp.codigo,
      tipo_conexao: imp.tipo_conexao,
      endereco: imp.tipo_conexao === 'REDE' ? `${imp.endereco_ip}:${imp.porta || 9100}` : (imp.nome_sistema || null),
      nome_sistema: imp.nome_sistema || null,
      endereco_ip: imp.endereco_ip || null,
      linguagem: imp.linguagem,
      status: porId[imp.id] || 'DESCONHECIDO',
    })));
  }

  // ============================================================
  // VERIFICAÇÃO DE IMPRESSORAS
  // ============================================================

  iniciarVerificacaoImpressoras() {
    this.printerCheckTimer = setInterval(() => {
      if (this.isRunning) {
        this.verificarImpressoras().catch(err => {
          logger.error(`Erro na verificação de impressoras: ${err.message}`);
        });
      }
    }, config.printerCheckIntervalMs);

    logger.debug(`Verificação de impressoras iniciada a cada ${config.printerCheckIntervalMs}ms`);
  }

  async verificarImpressoras() {
    const resultados = await verificarTodasImpressoras(this.impressoras);
    this.publicarImpressoras(resultados);
    for (const r of resultados) {
      const imp = this.impressorasMap[r.impressora_id];
      const emoji = r.status === 'ONLINE' ? '🟢' : '🔴';
      logger.info(`  ${emoji} ${imp?.nome || r.impressora_id} — ${r.status}`);
    }
  }

  // ============================================================
  // UTILIDADES
  // ============================================================

  /**
   * Obtém o IP local da máquina (primeira interface não-loopback).
   */
  getIpLocal() {
    const interfaces = os.networkInterfaces();
    for (const name of Object.keys(interfaces)) {
      for (const iface of interfaces[name]) {
        if (iface.family === 'IPv4' && !iface.internal) {
          return iface.address;
        }
      }
    }
    return '127.0.0.1';
  }
}

module.exports = LogiTrackPrintAgent;
module.exports.AgenteDesativadoError = AgenteDesativadoError;
module.exports.naoAutorizado = naoAutorizado;
