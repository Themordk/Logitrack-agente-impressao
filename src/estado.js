/**
 * LOGITRACK PRINT AGENT — Estado em memória
 *
 * O que o aplicativo mostra no painel: fase do agente, último contato com o
 * WMS, impressoras e últimas impressões. Não guarda chaves nem senhas.
 *
 * Fases:
 *   aguardando_ativacao  nenhuma chave ainda
 *   iniciando            conectando ao WMS
 *   conectado            recebendo etiquetas
 *   sem_conexao          sem internet ou WMS fora do ar (tenta de novo sozinho)
 *   desativado           agente desativado no WMS
 *   erro                 falha que precisa de ação (detalhe em mensagem)
 */

const MAX_IMPRESSOES = 50;

const estado = {
  fase: 'iniciando',
  mensagem: '',
  desde: new Date().toISOString(),
  ultimoContato: null,
  impressoras: [],
  ultimasImpressoes: [],
  migracao: null,
  proxy: null,
};

function definirFase(fase, mensagem = '') {
  if (estado.fase !== fase || estado.mensagem !== mensagem) {
    estado.fase = fase;
    estado.mensagem = mensagem;
    estado.desde = new Date().toISOString();
  }
}

function registrarContato() {
  estado.ultimoContato = new Date().toISOString();
}

/**
 * @param {Array<{ id, nome, tipo_conexao, linguagem, status }>} lista
 */
function definirImpressoras(lista) {
  estado.impressoras = lista;
}

function registrarImpressao({ jobId = null, impressora, tipo = 'Etiqueta', status, mensagem = null, teste = false }) {
  estado.ultimasImpressoes.unshift({
    quando: new Date().toISOString(),
    jobId,
    impressora,
    tipo,
    status,
    mensagem,
    teste,
  });
  if (estado.ultimasImpressoes.length > MAX_IMPRESSOES) {
    estado.ultimasImpressoes.length = MAX_IMPRESSOES;
  }
}

function definir(campo, valor) {
  estado[campo] = valor;
}

function obter() {
  return JSON.parse(JSON.stringify(estado));
}

module.exports = { definirFase, registrarContato, definirImpressoras, registrarImpressao, definir, obter };
