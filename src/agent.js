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
const { initSupabase, callRpc, getClient } = require('./supabase');
const { enviarParaImpressora, verificarTodasImpressoras } = require('./printer');
const { renderizarTemplate, atualizarCacheTemplates } = require('./renderer');
const logger = require('./logger');
const os = require('os');

// Intervalo de recarga periódica de templates (safety net caso o Realtime caia)
const TEMPLATES_RELOAD_INTERVAL_MS = 5 * 60 * 1000; // 5 minutos

class LogiTrackPrintAgent {
  constructor() {
    this.impressoras = [];        // Config das impressoras (do banco)
    this.impressorasMap = {};     // Mapa por ID para acesso rápido
    this.templates = [];          // Templates de etiquetas
    this.tenantId = null;
    this.armazemId = null;
    this.isRunning = false;
    this.pollingTimer = null;
    this.heartbeatTimer = null;
    this.printerCheckTimer = null;
    this.realtimeChannel = null;
    this.templatesChannel = null;         // Canal Realtime para etiqueta_template
    this.templatesReloadTimer = null;     // Timer de recarga periódica de templates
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

      // 1. Conectar ao Supabase
      logger.info('Conectando ao Supabase...');
      await initSupabase();
      logger.info('Conexão estabelecida');

      // 2. Carregar configuração do banco
      logger.info('Carregando configuração...');
      await this.carregarConfiguracao();

      // 3. Verificar impressoras
      logger.info('Verificando impressoras...');
      await this.verificarImpressoras();

      // 4. Enviar heartbeat inicial
      await this.enviarHeartbeat();

      // 5. Iniciar loops
      this.isRunning = true;
      this.stats.iniciadoEm = new Date();

      this.iniciarPolling();
      this.iniciarHeartbeat();
      this.iniciarVerificacaoImpressoras();
      this.iniciarRealtime();
      this.iniciarRealtimeTemplates();
      this.iniciarReloadPeriodicoTemplates();

      logger.info('═══════════════════════════════════════════════════');
      logger.info('  Agent iniciado e aguardando jobs de impressão');
      logger.info(`  Impressoras: ${this.impressoras.length}`);
      logger.info(`  Templates: ${this.templates.length}`);
      logger.info(`  Polling: a cada ${config.pollingIntervalMs}ms`);
      logger.info(`  Heartbeat: a cada ${config.heartbeatIntervalMs}ms`);
      logger.info(`  Recarga de templates: a cada ${TEMPLATES_RELOAD_INTERVAL_MS}ms`);
      logger.info('═══════════════════════════════════════════════════');
    } catch (err) {
      logger.error(`Erro fatal ao iniciar o agent: ${err.message}`);
      throw err;
    }
  }

  /**
   * Para o agent graciosamente.
   */
  async parar() {
    logger.info('Parando o agent...');
    this.isRunning = false;

    if (this.pollingTimer) clearInterval(this.pollingTimer);
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.printerCheckTimer) clearInterval(this.printerCheckTimer);
    if (this.templatesReloadTimer) clearInterval(this.templatesReloadTimer);

    const supabase = getClient();

    if (this.realtimeChannel && supabase) {
      supabase.removeChannel(this.realtimeChannel);
    }

    if (this.templatesChannel && supabase) {
      supabase.removeChannel(this.templatesChannel);
    }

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

    if (this.impressoras.length === 0) {
      logger.warn('⚠️  Nenhuma impressora vinculada a este agent. Cadastre impressoras no painel.');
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
   * Busca e processa jobs pendentes.
   * Chamada pelo polling e pelo Realtime.
   */
  async processarJobsPendentes() {
    try {
      const resultado = await callRpc('buscar_jobs_pendentes', {
        p_agent_id: config.agentId,
        p_limite: config.jobsPerCycle,
      });

      if (!resultado?.success) {
        logger.warn(`Falha ao buscar jobs: ${resultado?.error}`);
        return;
      }

      const jobs = resultado.jobs || [];
      if (jobs.length === 0) return;

      logger.info(`📋 ${jobs.length} job(s) pendente(s) encontrado(s)`);

      // Processar cada job
      const resultados = [];
      for (const job of jobs) {
        const res = await this.processarJob(job);
        resultados.push(res);
      }

      // Reportar resultados em batch
      if (resultados.length > 0) {
        try {
          await callRpc('atualizar_status_jobs_batch', {
            p_resultados: resultados,
          });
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
    } catch (err) {
      logger.error(`Erro ao processar jobs pendentes: ${err.message}`);
    }
  }

  /**
   * Processa um único job: renderiza template e envia para impressora.
   */
  async processarJob(job) {
    const impressora = this.impressorasMap[job.impressora_id];
    this.stats.jobsProcessados++;

    logger.info(`🖨️  Processando job ${job.id.substring(0, 8)}... → ${impressora?.nome || 'impressora desconhecida'} (tentativa ${job.tentativa})`);

    // 1. Verificar se a impressora existe na config
    if (!impressora) {
      this.stats.jobsErro++;
      logger.error(`Impressora ${job.impressora_id} não encontrada no agent`);
      return {
        job_id: job.id,
        status: 'ERRO',
        erro_mensagem: 'Impressora não encontrada na configuração do agent',
      };
    }

    // 2. Renderizar template
    const renderResult = await renderizarTemplate(
      job.template_id,
      job.dados,
      impressora.linguagem || 'ZPL'
    );

    if (!renderResult.success) {
      this.stats.jobsErro++;
      logger.error(`Erro ao renderizar template: ${renderResult.erro}`);
      return {
        job_id: job.id,
        status: 'ERRO',
        erro_mensagem: `Erro de renderização: ${renderResult.erro}`,
      };
    }

    // 3. Enviar para impressora
    const printResult = await enviarParaImpressora(
      impressora,
      renderResult.comando,
      job.quantidade_copias || 1
    );

    if (printResult.success) {
      this.stats.jobsImpressos++;
      logger.info(`✅ Job ${job.id.substring(0, 8)} impresso com sucesso em "${impressora.nome}"`);
      const vazios = renderResult.camposVazios || [];
      if (vazios.length > 0) {
        logger.warn(`⚠️  Job ${job.id.substring(0, 8)} impresso com campos sem valor: ${vazios.join(', ')}`);
      }
      return {
        job_id: job.id,
        status: 'IMPRESSO',
        comando_gerado: renderResult.comando,
        // Aviso, não erro: a etiqueta saiu, mas com campos em branco (A29/AG3)
        erro_mensagem: vazios.length > 0 ? `AVISO: campos sem valor: ${vazios.join(', ')}` : null,
      };
    } else {
      this.stats.jobsErro++;
      logger.error(`❌ Job ${job.id.substring(0, 8)} falhou: ${printResult.message}`);
      return {
        job_id: job.id,
        status: 'ERRO',
        comando_gerado: renderResult.comando,
        erro_mensagem: printResult.message,
      };
    }
  }

  // ============================================================
  // REALTIME — RECEBE EVENTOS INSTANTÂNEOS DE JOBS
  // ============================================================

  iniciarRealtime() {
    try {
      const supabase = getClient();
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
      const supabase = getClient();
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
   * Safety net caso o Realtime caia: recarrega templates a cada 5 minutos.
   * Não substitui o Realtime, apenas complementa para casos de falha de canal.
   */
  iniciarReloadPeriodicoTemplates() {
    this.templatesReloadTimer = setInterval(() => {
      if (this.isRunning) {
        this.recarregarTemplates().catch(err => {
          logger.error(`Erro no reload periódico de templates: ${err.message}`);
        });
      }
    }, TEMPLATES_RELOAD_INTERVAL_MS);

    logger.debug(`Reload periódico de templates iniciado a cada ${TEMPLATES_RELOAD_INTERVAL_MS}ms`);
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

      await callRpc('registrar_heartbeat_agent', {
        p_agent_id: config.agentId,
        p_versao: config.version,
        p_hostname: os.hostname(),
        p_sistema_operacional: `${os.platform()} ${os.release()}`,
        p_ip_local: this.getIpLocal(),
        p_impressoras_status: impressorasStatus,
      });

      logger.debug(`💓 Heartbeat enviado — ${impressorasStatus.filter(i => i.status === 'ONLINE').length}/${impressorasStatus.length} impressoras online`);
    } catch (err) {
      logger.error(`Erro ao enviar heartbeat: ${err.message}`);
    }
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
