/**
 * LOGITRACK PRINT AGENT — Renderizador de Templates
 * 
 * Gera ZPL dinamicamente a partir das configurações do template
 * (campos, com_cabecalho, escala_fonte, duas_colunas, etc.)
 * para que a etiqueta impressa seja fiel ao preview do painel web.
 * 
 * Se o template tiver corpo_zpl preenchido, usa ele como override.
 * Se não, gera automaticamente baseado na configuração visual.
 * 
 * Referência ZPL @ 203 DPI: 1mm = 8 dots
 */

const { callRpc } = require('./supabase');
const logger = require('./logger');

// Cache local de templates
let templatesCache = {};

// ============================================================
// CONSTANTES DE LAYOUT (203 DPI)
// ============================================================

const DPI = 203;
const DOTS_PER_MM = 8; // 203 DPI ≈ 8 dots/mm

// Margens em dots
const MARGIN_LEFT = 16;    // 2mm
const MARGIN_TOP = 8;      // 1mm
const MARGIN_RIGHT = 16;   // 2mm

// Fontes (height em dots) — base para escala 1.0
const FONT = {
  HEADER_TITLE: 24,    // Título do cabeçalho ("CORE LogiTrack")
  HEADER_TIPO: 20,     // Tipo de etiqueta ("PRODUTO", "HU")
  LABEL: 16,           // Labels dos campos ("SKU:", "Descrição:")
  VALUE: 22,           // Valores dos campos
  BARCODE_LABEL: 14,   // Texto abaixo do código de barras
  FOOTER: 14,          // Rodapé (data/hora)
};

// Espaçamentos em dots
const SPACING = {
  AFTER_HEADER: 8,     // Depois do cabeçalho
  BETWEEN_FIELDS: 4,   // Entre campos
  BEFORE_BARCODE: 12,  // Antes do código de barras
  AFTER_BARCODE: 4,    // Depois do código de barras
  LINE_HEIGHT: 2,      // Altura da linha separadora
};

// ============================================================
// API PÚBLICA
// ============================================================

let assinaturaTemplates = null;

function atualizarCacheTemplates(templates) {
  templatesCache = {};
  for (const t of templates) {
    templatesCache[t.id] = t;
  }
  // A lista é relida a cada minuto: só registra quando muda.
  const assinatura = templates.map((t) => `${t.id}:${t.updated_at || ''}`).sort().join('|');
  if (assinatura !== assinaturaTemplates) {
    assinaturaTemplates = assinatura;
    logger.info(`Cache de templates atualizado: ${templates.length} templates`);
  }
}

async function renderizarTemplate(templateId, dados, linguagem = 'ZPL') {
  const template = templatesCache[templateId];

  if (template) {
    const resultado = renderizarLocal(template, dados, linguagem);
    if (resultado.success) return resultado;
    logger.debug(`Renderização local falhou para template ${templateId}, tentando server-side`);
  }

  try {
    const resultado = await callRpc('obter_template_renderizado', {
      p_template_id: templateId,
      p_dados: dados,
      p_linguagem: linguagem,
    });

    if (resultado?.success) {
      return { success: true, comando: resultado.comando, linguagem: resultado.linguagem };
    }
    return { success: false, comando: '', erro: resultado?.error || 'Erro server-side' };
  } catch (err) {
    return { success: false, comando: '', erro: `Erro RPC: ${err.message}` };
  }
}

// ============================================================
// RENDERIZAÇÃO LOCAL
// ============================================================

function renderizarLocal(template, dados, linguagem) {
  try {
    let corpo = null;

    // Prioridade 1: corpo manual por linguagem (override do cliente)
    if (linguagem === 'EPL' && template.corpo_epl) {
      corpo = template.corpo_epl;
    } else if (linguagem === 'TSPL' && template.corpo_tspl) {
      corpo = template.corpo_tspl;
    } else if (template.corpo_zpl) {
      corpo = template.corpo_zpl;
    }

    // Prioridade 2: gerar comando dinâmico da configuração visual
    if (!corpo && template.campos) {
      if (linguagem === 'EPL') {
        corpo = gerarEplDinamico(template, dados);
      } else {
        corpo = gerarZplDinamico(template, dados);
      }
    }

    if (!corpo) {
      return { success: false, comando: '', erro: 'Template sem corpo ZPL e sem campos configurados' };
    }

    // Substituir placeholders {{campo}} pelos dados reais
    // Tratar seta dinâmica para etiquetas de endereço
    if (dados.direcao_seta && dados.direcao_seta !== 'NENHUMA') {
      const setaMap = { CIMA: '^', BAIXO: 'v', ESQUERDA: '<', DIREITA: '>' };
      dados.seta_simbolo = setaMap[dados.direcao_seta] || '';
    } else if (!dados.seta_simbolo) {
      dados.seta_simbolo = '';
    }

    // Campos do template sem valor no job (A29/AG3): vão para o retorno do job
    const camposVazios = listarCamposVazios(corpo, dados);

    // Substituição com tratamento de caracteres especiais (A15/V5)
    let comandoFinal = (linguagem === 'EPL' || linguagem === 'TSPL')
      ? substituirTexto(corpo, dados)
      : substituirZpl(corpo, dados);

    // Limpar placeholders não preenchidos
    comandoFinal = comandoFinal.replace(/\{\{[^}]+\}\}/g, '');

    // EPL2: remover acentos do comando final (TLP2844 e similares usam code page 850)
    if (linguagem === 'EPL') {
      comandoFinal = removerAcentos(comandoFinal);
      // EPL2: normalizar line endings para CR+LF (obrigatório para TLP2844 e similares)
      comandoFinal = comandoFinal.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');
      // Garantir terminador CR+LF no final (P1 precisa ser terminado para a impressora executar)
      if (!comandoFinal.endsWith('\r\n')) {
        comandoFinal += '\r\n';
      }
    }

    // TSPL: normalizar line endings para CR+LF (padrão TSPL)
    if (linguagem === 'TSPL') {
      comandoFinal = comandoFinal.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');
      if (!comandoFinal.endsWith('\r\n')) {
        comandoFinal += '\r\n';
      }
    }

    return {
      success: true,
      comando: comandoFinal,
      camposVazios,
      linguagem: linguagem === 'EPL' ? 'EPL' : (linguagem === 'TSPL' && template.corpo_tspl ? 'TSPL' : 'ZPL'),
    };
  } catch (err) {
    return { success: false, comando: '', erro: `Erro na renderização: ${err.message}` };
  }
}

// ============================================================
// SUBSTITUIÇÃO SEGURA DE VALORES (A15 / V5)
// ============================================================

/** Placeholders {{campo}} do corpo que não têm valor nos dados do job. */
function listarCamposVazios(corpo, dados) {
  const chaves = new Set((corpo.match(/\{\{([^}]+)\}\}/g) || []).map((p) => p.slice(2, -2)));
  return [...chaves].filter((c) => c !== 'seta_simbolo' && (dados[c] == null || String(dados[c]).trim() === ''));
}

/** Valor como texto, sem quebras de linha (uma quebra iniciaria um novo comando). */
function valorTexto(valor) {
  return valor == null ? '' : String(valor).replace(/[\r\n\t]+/g, ' ');
}

/** ZPL com ^FH_: ^, ~ e _ viram hexadecimal, então nunca são lidos como comando. */
function hexZpl(texto) {
  return texto.replace(/[_^~]/g, (c) => '_' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
}

/**
 * ZPL: em cada campo ^FD...^FS que tem placeholder, insere ^FH_ antes do ^FD e
 * codifica os valores (e os "_" do texto fixo do mesmo campo). Se o template já
 * declarou ^FH no campo, respeita o indicador dele e só remove ^ e ~ dos valores.
 */
function substituirZpl(corpo, dados) {
  const partes = corpo.split('^FS');
  return partes.map((seg) => {
    const fd = seg.lastIndexOf('^FD');
    if (fd < 0 || seg.indexOf('{{', fd) < 0) return seg;
    const cabeca = seg.slice(0, fd);
    const conteudo = seg.slice(fd + 3);
    const temFhProprio = /\^FH/.test(cabeca.slice(cabeca.lastIndexOf('^FO') >= 0 ? cabeca.lastIndexOf('^FO') : 0));
    if (temFhProprio) {
      const dadosLimpos = conteudo.replace(/\{\{([^}]+)\}\}/g, (m, chave) =>
        chave in dados ? valorTexto(dados[chave]).replace(/[\^~]/g, ' ') : m);
      return cabeca + '^FD' + dadosLimpos;
    }
    // Texto fixo: só "_" precisa de escape (vira indicador hexadecimal com ^FH_)
    const pedacos = conteudo.split(/(\{\{[^}]+\}\})/);
    const novo = pedacos.map((p) => {
      const m = p.match(/^\{\{([^}]+)\}\}$/);
      if (m) return m[1] in dados ? hexZpl(valorTexto(dados[m[1]])) : p;
      return p.replace(/_/g, '_5F');
    }).join('');
    return cabeca + '^FH_^FD' + novo;
  }).join('^FS');
}

/** EPL/TSPL: valor entre aspas — troca aspas e barra invertida para não fechar o campo. */
function substituirTexto(corpo, dados) {
  return corpo.replace(/\{\{([^}]+)\}\}/g, (m, chave) =>
    chave in dados ? valorTexto(dados[chave]).replace(/"/g, "'").replace(/\\/g, '/') : m);
}

// ============================================================
// GERADOR ZPL DINÂMICO
// Reproduz fielmente o layout configurado no painel web
// ============================================================

function gerarZplDinamico(template, dados) {
  const escala = parseFloat(template.escala_fonte) || 1.0;
  const larguraMm = parseInt(template.largura_mm) || 100;
  const alturaMm = parseInt(template.altura_mm) || 40;
  const larguraDots = larguraMm * DOTS_PER_MM;
  const alturaDots = alturaMm * DOTS_PER_MM;
  const comCabecalho = template.com_cabecalho !== false;
  const duasColunas = template.duas_colunas === true;
  const tipo = template.tipo || '';

  // Área útil
  const areaUtil = larguraDots - MARGIN_LEFT - MARGIN_RIGHT;

  let zpl = '';
  let y = MARGIN_TOP;

  // --- INÍCIO DO LABEL ---
  zpl += '^XA\n';
  zpl += '^CI28\n';                         // UTF-8
  zpl += `^PW${larguraDots}\n`;             // Largura da etiqueta
  zpl += `^LL${alturaDots}\n`;              // Comprimento da etiqueta

  // --- CABEÇALHO ---
  if (comCabecalho) {
    const headerHeight = Math.round(FONT.HEADER_TITLE * escala);
    const tipoHeight = Math.round(FONT.HEADER_TIPO * escala);

    // Título centralizado: "CORE LogiTrack"
    zpl += `^CF0,${headerHeight}\n`;
    zpl += `^FO${MARGIN_LEFT},${y}^FB${areaUtil},1,0,C^FDCORE LogiTrack^FS\n`;
    y += headerHeight + 2;

    // Tipo da etiqueta: "PRODUTO", "HU", "VOLUME", "ENDERECO"
    const tipoLabel = getTipoLabel(tipo);
    zpl += `^CF0,${tipoHeight}\n`;
    zpl += `^FO${MARGIN_LEFT},${y}^FB${areaUtil},1,0,C^FD${tipoLabel}^FS\n`;
    y += tipoHeight + 2;

    // Linha separadora
    zpl += `^FO${MARGIN_LEFT},${y}^GB${areaUtil},${SPACING.LINE_HEIGHT},${SPACING.LINE_HEIGHT}^FS\n`;
    y += SPACING.LINE_HEIGHT + SPACING.AFTER_HEADER;
  }

  // --- CAMPOS ---
  const camposAtivos = (template.campos || [])
    .filter(c => c.ativo)
    .sort((a, b) => (a.ordem || 0) - (b.ordem || 0));

  // Separar campos de barcode dos campos de texto
  const campoBarcode = detectarCampoBarcode(camposAtivos, dados);
  const camposTexto = camposAtivos.filter(c => !campoBarcode || c.chave !== campoBarcode);

  // Calcular tamanhos de fonte escalados
  const labelSize = Math.round(FONT.LABEL * escala);
  const valueSize = Math.round(FONT.VALUE * escala);
  const lineStep = Math.round((labelSize + SPACING.BETWEEN_FIELDS) * 1.2);

  // Reservar espaço para barcode e rodapé
  const barcodeReservado = campoBarcode ? 90 : 0;
  const footerReservado = 24;
  const areaParaCampos = alturaDots - y - barcodeReservado - footerReservado - MARGIN_TOP;

  if (duasColunas && camposTexto.length > 2) {
    // --- MODO DUAS COLUNAS ---
    const colWidth = Math.floor(areaUtil / 2) - 4;
    const metade = Math.ceil(camposTexto.length / 2);
    const colEsquerda = camposTexto.slice(0, metade);
    const colDireita = camposTexto.slice(metade);

    const yInicial = y;
    // Coluna esquerda
    for (const campo of colEsquerda) {
      zpl += renderCampoZpl(campo, MARGIN_LEFT, y, colWidth, labelSize, valueSize, escala);
      y += lineStep;
    }

    // Coluna direita
    let yDir = yInicial;
    const xDir = MARGIN_LEFT + colWidth + 8;
    for (const campo of colDireita) {
      zpl += renderCampoZpl(campo, xDir, yDir, colWidth, labelSize, valueSize, escala);
      yDir += lineStep;
    }
    y = Math.max(y, yDir);

  } else {
    // --- MODO COLUNA ÚNICA ---
    // Calcular se cabe tudo: se não, reduzir espaçamento
    const espacoNecessario = camposTexto.length * lineStep;
    const fatorCompressao = espacoNecessario > areaParaCampos
      ? areaParaCampos / espacoNecessario
      : 1.0;
    const lineStepReal = Math.round(lineStep * fatorCompressao);

    for (const campo of camposTexto) {
      zpl += renderCampoZpl(campo, MARGIN_LEFT, y, areaUtil, labelSize, valueSize, escala);
      y += lineStepReal;
    }
  }

  y += SPACING.BETWEEN_FIELDS;

  // --- CÓDIGO DE BARRAS ---
  if (campoBarcode) {
    y += SPACING.BEFORE_BARCODE;

    // Linha separadora antes do barcode
    zpl += `^FO${MARGIN_LEFT},${y}^GB${areaUtil},${SPACING.LINE_HEIGHT},${SPACING.LINE_HEIGHT}^FS\n`;
    y += SPACING.LINE_HEIGHT + 6;

    // Calcular altura do barcode para caber no espaço restante
    const espacoRestante = alturaDots - y - footerReservado - 4;
    const barcodeHeight = Math.min(Math.max(40, espacoRestante - 20), 70);

    // Code128 centrado
    zpl += `^BY2,2,${barcodeHeight}\n`;
    zpl += `^FO${MARGIN_LEFT},${y}^BC,${barcodeHeight},Y,N^FD{{${campoBarcode}}}^FS\n`;
    y += barcodeHeight + 20;
  }

  // --- RODAPÉ ---
  const footerSize = Math.round(FONT.FOOTER * escala);
  const yFooter = alturaDots - footerSize - 6;
  const agora = new Date().toLocaleString('pt-BR', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit'
  });

  // Linha separadora no rodapé
  zpl += `^FO${MARGIN_LEFT},${yFooter - 4}^GB${areaUtil},${SPACING.LINE_HEIGHT},${SPACING.LINE_HEIGHT}^FS\n`;

  // Data de impressão alinhada à esquerda
  zpl += `^CF0,${footerSize}\n`;
  zpl += `^FO${MARGIN_LEFT},${yFooter}^FDImpresso: ${agora}^FS\n`;

  // --- FIM DO LABEL ---
  zpl += '^XZ';

  return zpl;
}

// ============================================================
// GERADOR EPL2 DINÂMICO
// Para impressoras Zebra/Eltron com firmware EPL (ex: TLP2844)
// Referência EPL2 @ 203 DPI: 1mm ≈ 8 dots
// ============================================================

/**
 * Fontes EPL2 built-in:
 *   1 = 8×12 (20CPI)  |  2 = 10×16 (16CPI)  |  3 = 12×20 (13CPI)
 *   4 = 14×24 (11CPI) |  5 = 32×48 (5CPI)
 *
 * Comandos principais:
 *   N             — limpar buffer
 *   q<w>          — largura da etiqueta em dots
 *   Q<h>,<gap>    — comprimento da etiqueta e gap entre etiquetas
 *   D<d>          — densidade (0-15)
 *   A x,y,rot,font,hmult,vmult,N|R,"data"  — texto
 *   LO x,y,w,h   — linha/retângulo preenchido
 *   B x,y,rot,type,narrow,wide,height,readable,"data"  — código de barras
 *   P<n>          — imprimir n cópias
 */
function gerarEplDinamico(template, dados) {
  const escala = parseFloat(template.escala_fonte) || 1.0;
  const larguraMm = parseInt(template.largura_mm) || 100;
  const alturaMm = parseInt(template.altura_mm) || 40;
  const larguraDots = larguraMm * DOTS_PER_MM;
  const alturaDots = alturaMm * DOTS_PER_MM;
  const comCabecalho = template.com_cabecalho !== false;
  const tipo = template.tipo || '';

  // Área útil
  const ml = MARGIN_LEFT;
  const areaUtil = larguraDots - MARGIN_LEFT - MARGIN_RIGHT;

  let epl = '';
  let y = MARGIN_TOP;

  // --- INÍCIO ---
  epl += 'N\n';                                  // Limpar buffer
  epl += `q${larguraDots}\n`;                     // Largura
  epl += `Q${alturaDots},24\n`;                   // Comprimento + gap
  epl += 'D7\n';                                  // Densidade média
  epl += 'ZT\n';                                  // Imprimir do topo

  // --- CABEÇALHO ---
  if (comCabecalho) {
    // Título: "CORE LogiTrack" — font 3 (12×20)
    epl += `A${ml},${y},0,3,1,1,N,"CORE LogiTrack"\n`;

    // Tipo/subtítulo à direita — font 2 (10×16)
    const tipoLabel = getTipoLabel(tipo);
    // Posicionar à direita (estimativa baseada no comprimento do texto)
    const xTipo = larguraDots - MARGIN_RIGHT - (tipoLabel.length * 10);
    epl += `A${Math.max(xTipo, ml + 200)},${y + 2},0,2,1,1,N,"${tipoLabel}"\n`;
    y += 24;

    // Linha separadora
    epl += `LO${ml},${y},${areaUtil},2\n`;
    y += 8;
  }

  // --- CAMPOS ---
  const camposAtivos = (template.campos || [])
    .filter(c => c.ativo)
    .sort((a, b) => (a.ordem || 0) - (b.ordem || 0));

  // Separar campo de barcode
  const campoBarcode = detectarCampoBarcode(camposAtivos, dados);
  const camposTexto = camposAtivos.filter(c => !campoBarcode || c.chave !== campoBarcode);

  // Escolher fonte baseada na escala
  // escala ~1.0 → font 3 (12×20), ~1.5+ → font 4 (14×24)
  const fontCampo = escala >= 1.5 ? 4 : 3;
  const fontAltura = fontCampo === 4 ? 24 : 20;

  // Se é etiqueta de endereço com campo descricao, usar fonte grande
  const isEndereco = tipo === 'ENDERECO';

  for (const campo of camposTexto) {
    if (isEndereco && campo.chave === 'descricao') {
      // Endereço em destaque — font 5 (32×48) para máxima visibilidade
      epl += `A${ml},${y},0,5,1,1,N,"{{${campo.chave}}}"\n`;
      y += 52;
    } else {
      // Campo normal: "Label: {{valor}}"
      // Remover acentos do label para compatibilidade EPL (code page 850)
      const labelSafe = removerAcentos(campo.label);
      epl += `A${ml},${y},0,${fontCampo},1,1,N,"${labelSafe}: {{${campo.chave}}}"\n`;
      y += fontAltura + 4;
    }
  }

  // --- CÓDIGO DE BARRAS ---
  if (campoBarcode) {
    y += 4;
    // Linha separadora antes
    epl += `LO${ml},${y},${areaUtil},2\n`;
    y += 6;

    // Code 128 — universalmente suportado em EPL2
    const espacoRestante = alturaDots - y - 30;
    const barcodeHeight = Math.min(Math.max(30, espacoRestante - 20), 65);

    // B x,y,rotation,barcode,narrow,wide,height,humanReadable,"data"
    epl += `B${ml},${y},0,1,2,2,${barcodeHeight},B,"{{${campoBarcode}}}"\n`;
    y += barcodeHeight + 18;
  }

  // --- RODAPÉ ---
  const yFooter = alturaDots - 20;
  epl += `LO${ml},${yFooter - 6},${areaUtil},2\n`;

  const agora = new Date().toLocaleString('pt-BR', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit'
  });
  epl += `A${ml},${yFooter},0,1,1,1,N,"Impresso: ${agora}"\n`;

  // --- IMPRIMIR ---
  epl += 'P1\n';

  return epl;
}

/**
 * Remove acentos para compatibilidade com EPL2 (code page 850).
 * EPL2 usa character set fixo, acentos UTF-8 podem ser corrompidos.
 * PRESERVA \n e \r que são essenciais para separar comandos EPL2.
 */
function removerAcentos(texto) {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\n\r\x20-\x7E]/g, '');
}

// ============================================================
// RENDERIZAÇÃO DE UM CAMPO INDIVIDUAL (ZPL)
// Formato: "Label: {{valor}}" em uma linha
// ============================================================

function renderCampoZpl(campo, x, y, maxWidth, labelSize, valueSize, escala) {
  let zpl = '';

  // Usar formato compacto: "Label: {{valor}}" na mesma linha
  const fontSize = Math.round((FONT.LABEL + 2) * escala);

  zpl += `^CF0,${fontSize}\n`;
  zpl += `^FO${x},${y}^FB${maxWidth},1,0,L^FD${campo.label}: {{${campo.chave}}}^FS\n`;

  return zpl;
}

// ============================================================
// UTILITÁRIOS
// ============================================================

/**
 * Detecta qual campo deve virar código de barras.
 * Prioriza campos com "codigo", "ean", "sku" no nome.
 */
function detectarCampoBarcode(camposAtivos, dados) {
  const prioridade = ['ean', 'codigo_hu', 'codigo_volume', 'codigo_endereco', 'sku', 'codigo'];

  for (const chave of prioridade) {
    const campo = camposAtivos.find(c => c.chave === chave);
    if (campo && dados[chave] && String(dados[chave]).length >= 3) {
      return chave;
    }
  }
  return null;
}

/**
 * Retorna label legível para o tipo de etiqueta.
 */
function getTipoLabel(tipo) {
  const map = {
    'PRODUTO': 'ETIQUETA DE PRODUTO',
    'HU': 'HANDLING UNIT (HU)',
    'VOLUME': 'VOLUME DE EXPEDICAO',
    'ENDERECO': 'ETIQUETA DE ENDERECO',
  };
  return map[tipo] || tipo;
}

module.exports = {
  renderizarTemplate,
  atualizarCacheTemplates,
};
