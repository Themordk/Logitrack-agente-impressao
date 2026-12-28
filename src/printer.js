/**
 * LOGITRACK PRINT AGENT — Módulo de Impressão
 * 
 * Envia comandos para impressoras térmicas via:
 * - TCP/IP (porta 9100) — impressoras com placa de rede própria
 * - Windows Shared/SMB (\\ip\nome) — impressoras compartilhadas via Windows
 * - Spooler local (nome_sistema) — impressoras USB locais
 * - lp/lpr (Linux) — impressoras em Linux
 * 
 * Suporta ZPL, TSPL e EPL (texto puro enviado via socket RAW).
 */

const net = require('net');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const logger = require('./logger');
const POWERSHELL_EXE = require('./powershell-path');
const powershell = require('./powershell');
const ajudante = require('./ajudante');
const { SCRIPT_RAW, SCRIPT_RAW_LOTE } = require('./raw-print-script');
const crypto = require('crypto');

const TCP_CONNECT_TIMEOUT = 5000;
const TCP_WRITE_TIMEOUT = 10000;
const CMD_TIMEOUT = 20000;

// ============================================================
// SEGURANÇA (A25 / V9) — nome de impressora e host nunca passam por
// terminal: todo programa externo é chamado com execFile e argumentos em
// lista, e valores que chegam do banco são validados antes do uso.
// A mesma regra existe no banco (ck_impressora_nome_sistema_seguro).
// ============================================================
const CARACTERES_PROIBIDOS = /["'`$;&|<>%^!*?{}\[\]~\r\n\t]/;
const HOST_VALIDO = /^[A-Za-z0-9._-]{1,253}$/;

function nomeSeguro(nome) {
  return typeof nome === 'string' && nome.length > 0 && nome.length <= 200 && !CARACTERES_PROIBIDOS.test(nome);
}

// ============================================================
// DETECÇÃO DO TIPO DE IMPRESSORA
// ============================================================

/**
 * Detecta se o nome_sistema é um caminho UNC (impressora compartilhada Windows).
 * Converte para forward slashes primeiro para evitar problemas de escaping.
 */
function isUncPath(nomeSistema) {
  if (!nomeSistema) return false;
  const s = toForwardSlashes(nomeSistema);
  return s.startsWith('//');
}

/**
 * Normaliza o caminho UNC:
 * - Reduz múltiplas barras consecutivas para exatamente 2 no início e 1 no meio
 * - Funciona com \\ e // misturados
 * - Corrige double-escaping do banco de dados
 */
function normalizeUncPath(nomeSistema) {
  if (!nomeSistema) return nomeSistema;
  // Converter para forward slashes para normalizar
  let s = toForwardSlashes(nomeSistema);
  // Se é UNC, garantir exatamente // no início
  if (s.startsWith('//')) {
    // Remover barras extras do início
    const withoutLeading = s.replace(/^\/+/, '');
    // Reconstruir: // + restante (trocando múltiplas barras por uma)
    s = '//' + withoutLeading.replace(/\/+/g, '/');
  }
  // Converter de volta para backslashes (Windows UNC)
  return toBackslashes(s);
}

/** Troca todas as \\ por / */
function toForwardSlashes(s) {
  return s.split('\\').join('/');
}

/** Troca todas as / por \\ */
function toBackslashes(s) {
  return s.split('/').join('\\');
}

// ============================================================
// ENVIO PARA IMPRESSORA (DECISÃO AUTOMÁTICA)
// ============================================================

/**
 * Envia um comando para a impressora.
 * Detecta automaticamente o melhor método de envio:
 * 
 * 1. REDE (TCP 9100) — impressora com IP próprio e porta RAW
 * 2. COMPARTILHADA (SMB) — \\ip\nome via Windows sharing
 * 3. USB LOCAL — impressora instalada na máquina do Agent
 */
async function enviarParaImpressora(impressora, comando, copias = 1) {
  const comandoFinal = copias > 1 ? Array(copias).fill(comando).join('\n') : comando;
  const nomeSistema = normalizeUncPath(impressora.nome_sistema);

  for (const valor of [impressora.nome_sistema, impressora.endereco_ip]) {
    if (valor && !nomeSeguro(valor)) {
      logger.error(`Impressora "${impressora.nome}" recusada: nome do sistema ou endereço com caracteres não permitidos`);
      return {
        success: false,
        message: `Impressora "${impressora.nome}" com nome/endereço inválido (caracteres não permitidos). Corrija o cadastro da impressora.`,
      };
    }
  }

  logger.info(`📤 Enviando para "${impressora.nome}" | Conexão: ${impressora.tipo_conexao} | ${comandoFinal.length} bytes | ${copias} cópia(s)`);

  try {
    // Prioridade 1: Se é REDE e tem IP puro (sem \\), usar TCP direto
    if (impressora.tipo_conexao === 'REDE' && impressora.endereco_ip && !isUncPath(impressora.endereco_ip)) {
      // Extrair IP limpo (remover \\, barras, etc.)
      const ipLimpo = impressora.endereco_ip.replace(/[\\\/]/g, '').trim();
      logger.debug(`Tentando TCP direto: ${ipLimpo}:${impressora.porta || 9100}`);
      return await enviarViaTcp(ipLimpo, impressora.porta || 9100, comandoFinal);
    }

    // Prioridade 2: Se nome_sistema é UNC path, usar impressora compartilhada
    if (nomeSistema && isUncPath(nomeSistema)) {
      logger.debug(`Detectado caminho UNC: ${nomeSistema} → usando impressão via compartilhamento Windows`);
      return await enviarViaCompartilhamento(nomeSistema, comandoFinal);
    }

    // Prioridade 3: Se endereco_ip é UNC path (configuração alternativa)
    if (impressora.endereco_ip && isUncPath(impressora.endereco_ip)) {
      const uncFromIp = normalizeUncPath(impressora.endereco_ip);
      logger.debug(`Detectado UNC no campo endereco_ip: ${uncFromIp} → usando compartilhamento`);
      return await enviarViaCompartilhamento(uncFromIp, comandoFinal);
    }

    // Prioridade 4: Se tem nome_sistema (impressora local), usar spooler
    if (nomeSistema) {
      logger.debug(`Usando spooler local: ${nomeSistema}`);
      return await enviarViaSpooler(nomeSistema, comandoFinal);
    }

    return {
      success: false,
      message: `Impressora "${impressora.nome}" sem configuração de conexão válida. Configure endereco_ip (para rede) ou nome_sistema (para USB/compartilhada).`,
    };
  } catch (err) {
    logger.error(`Exceção ao imprimir em "${impressora.nome}": ${err.message}`);
    return {
      success: false,
      message: `Erro ao imprimir em "${impressora.nome}": ${err.message}`,
    };
  }
}

// ============================================================
// MÉTODO 1: TCP DIRETO (porta 9100)
// Para impressoras com placa de rede própria (Zebra, etc.)
// ============================================================

function enviarViaTcp(ip, porta, comando) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let resolved = false;

    const cleanup = (result) => {
      if (resolved) return;
      resolved = true;
      socket.destroy();
      resolve(result);
    };

    socket.setTimeout(TCP_CONNECT_TIMEOUT);

    socket.on('timeout', () => {
      logger.warn(`Timeout TCP ${ip}:${porta} (${TCP_CONNECT_TIMEOUT}ms)`);
      cleanup({ success: false, message: `Timeout: ${ip}:${porta} não respondeu em ${TCP_CONNECT_TIMEOUT}ms` });
    });

    socket.on('error', (err) => {
      logger.error(`Erro TCP ${ip}:${porta}: ${err.message}`);
      cleanup({ success: false, message: `Erro TCP ${ip}:${porta}: ${err.message}` });
    });

    socket.connect(porta, ip, () => {
      logger.debug(`TCP conectado em ${ip}:${porta} — enviando ${comando.length} bytes`);
      socket.setTimeout(TCP_WRITE_TIMEOUT);

      socket.write(comando, 'utf8', (err) => {
        if (err) {
          cleanup({ success: false, message: `Erro ao enviar dados TCP: ${err.message}` });
        } else {
          logger.info(`✅ Dados enviados via TCP para ${ip}:${porta}`);
          cleanup({ success: true, message: `Impresso via TCP em ${ip}:${porta}` });
        }
      });
    });
  });
}

// ============================================================
// MÉTODO 2: COMPARTILHAMENTO WINDOWS (SMB/UNC)
// Para impressoras compartilhadas: \\192.168.3.102\ilha-rec
// ============================================================

/**
 * Envia comando para impressora compartilhada via Windows.
 * Usa a API nativa do Windows Spooler (winspool.drv) com tipo RAW
 * via API do spooler (script em src/raw-print-script.js)
 */
function enviarViaCompartilhamento(uncPath, comando) {
  return enviarViaRawPrint(uncPath, comando);
}

// ============================================================
// MÉTODO 3: SPOOLER LOCAL (USB / nome amigável)
// Para impressoras instaladas diretamente na máquina do Agent
// ============================================================

function enviarViaSpooler(nomeSistema, comando) {
  if (os.platform() === 'win32') {
    // Windows: usar a mesma API RAW do Spooler
    return enviarViaRawPrint(nomeSistema, comando);
  }

  // Linux: usar lp
  return new Promise(async (resolve) => {
    const tmpFile = path.join(os.tmpdir(), `logitrack_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.bin`);
    try {
      fs.writeFileSync(tmpFile, comando, { encoding: 'utf8' });
      const result = await execFilePromise('lp', ['-d', nomeSistema, '-o', 'raw', tmpFile], CMD_TIMEOUT);
      limparTmp(tmpFile);
      if (result.success) {
        resolve({ success: true, message: `Impresso via lp em "${nomeSistema}"` });
      } else {
        resolve({ success: false, message: `Erro lp "${nomeSistema}": ${result.stderr || result.error}` });
      }
    } catch (err) {
      limparTmp(tmpFile);
      resolve({ success: false, message: `Erro: ${err.message}` });
    }
  });
}

// ============================================================
// MÉTODO PRINCIPAL WINDOWS: RAW PRINT via Windows Spooler API
// Funciona com QUALQUER tipo de impressora no Windows:
// - Nome amigável: "ilha-rec", "Zebra ZD420"
// - UNC compartilhada: \\192.168.3.102\ilha-rec
// - Porta direta: LPT1:
//
// Usa winspool.drv com datatype "RAW" — envia os bytes
// direto para a impressora sem passar pelo driver GDI.
// ============================================================

function enviarViaRawPrint(printerName, comando) {
  return new Promise(async (resolve) => {
    const tmpFile = path.join(os.tmpdir(), `logitrack_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.bin`);

    try {
      fs.writeFileSync(tmpFile, comando, { encoding: 'utf8' });
      logger.debug(`Arquivo temporário: ${tmpFile} (${comando.length} bytes)`);
    } catch (fsErr) {
      resolve({ success: false, message: `Erro ao criar arquivo temporário: ${fsErr.message}` });
      return;
    }

    // ────────────────────────────────────────────────────────
    // MÉTODO 0 (PRIORITÁRIO): gravação direta no compartilhamento UNC
    // Usa apenas built-ins do cmd.exe — NÃO depende de PowerShell.
    // Funciona mesmo quando o agent roda como serviço Windows
    // com PATH limitado. Envia bytes RAW via SMB direto para
    // a impressora compartilhada.
    // ────────────────────────────────────────────────────────
    if (os.platform() === 'win32' && isUncPath(printerName)) {
      // Grava os bytes direto no compartilhamento da impressora, sem cmd.exe
      // (equivalente ao antigo "copy /b", que passava o nome pelo terminal).
      logger.debug(`Gravando RAW direto no compartilhamento: ${printerName}`);
      try {
        await fs.promises.writeFile(printerName, fs.readFileSync(tmpFile));
        limparTmp(tmpFile);
        logger.info(`✅ ${comando.length} bytes enviados ao compartilhamento → "${printerName}"`);
        resolve({ success: true, message: `Impresso via compartilhamento em "${printerName}" (${comando.length} bytes)` });
        return;
      } catch (shareErr) {
        logger.warn(`Gravação direta falhou para "${printerName}": ${shareErr.message} — tentando RAW print via PowerShell...`);
      }
    }

    // ────────────────────────────────────────────────────────
    // RAW print pela API do spooler (winspool.drv).
    // Usado para impressoras locais (USB/nome amigável) e como
    // fallback para UNC quando a gravação direta falha.
    // 1.2.2: primeiro pelo lt-ajudante.exe (sem PowerShell); o
    // PowerShell fica de reserva. O script vai em memória
    // (-EncodedCommand): dentro do .exe um arquivo .ps1 fica num disco
    // virtual que o PowerShell não abre.
    // ────────────────────────────────────────────────────────
    let linha = null;
    let falhaAjudante = null;
    if (ajudante.disponivel()) {
      const lista = `${tmpFile}.lista`;
      try {
        fs.writeFileSync(lista, tmpFile, { encoding: 'utf8' });
        const r = await ajudante.transmitir(argsImprimir(printerName, lista), {
          timeout: CMD_TIMEOUT,
          aoLinha: (l) => {
            const m = /^(OK|ERRO):0:(.*)$/.exec(l);
            if (m) linha = `${m[1]}:${m[2]}`;
          },
        });
        if (!linha) falhaAjudante = r.erro || r.stderr || 'sem resposta';
        if (!linha && r.tempoEsgotado) linha = 'ERRO:o Windows não confirmou a etiqueta a tempo';
      } finally {
        limparTmp(lista);
      }
      if (!linha) logger.warn(`${ajudante.NOME} não imprimiu em "${printerName}" (${falhaAjudante}) — tentando pelo PowerShell`);
    }

    let detalhe = null;
    if (!linha) {
      const r = await powershell.executar(SCRIPT_RAW, {
        env: { LT_IMPRESSORA: printerName, LT_ARQUIVO: tmpFile, LT_DOCUMENTO: 'LogiTrack_Label' },
        timeout: CMD_TIMEOUT,
      });
      linha = (r.stdout.split(/\r?\n/).filter(Boolean).pop() || '').trim();
      if (!linha.startsWith('OK:') && !linha.startsWith('ERRO:')) {
        detalhe = r.codigoErro === 'ENOENT'
          ? semPowerShell(falhaAjudante)
          : (r.erro || r.stderr || linha || 'erro desconhecido');
      }
    }
    limparTmp(tmpFile);

    if (linha.startsWith('OK:')) {
      logger.info(`✅ ${linha.slice(3)} bytes enviados → "${printerName}"`);
      resolve({ success: true, message: `Impresso RAW em "${printerName}": ${linha.slice(3)} bytes` });
    } else {
      const motivo = linha.startsWith('ERRO:') ? linha.slice(5) : detalhe;
      logger.error(`❌ Impressão RAW falhou em "${printerName}": ${motivo}`);
      resolve({ success: false, message: `Erro RAW print "${printerName}": ${motivo}` });
    }
  });
}

function argsImprimir(nomeSistema, lista) {
  return ['imprimir', '--impressora', nomeSistema, '--lista', lista, '--documento', 'LogiTrack_Label'];
}

/** Motivo quando nem o ajudante nem o PowerShell puderam imprimir. */
function semPowerShell(falhaAjudante) {
  return falhaAjudante
    ? `o ${ajudante.NOME} falhou (${falhaAjudante}) e o PowerShell não existe neste Windows`
    : `o PowerShell não existe neste Windows e o ${ajudante.NOME} não foi encontrado; reinstale o agente 1.2.2 ou mais novo`;
}

// ============================================================
// VERIFICAÇÃO DE STATUS DAS IMPRESSORAS
// ============================================================

/**
 * Verifica status de todas as impressoras do agent.
 * Usa o melhor método de verificação para cada tipo.
 */
async function verificarTodasImpressoras(impressoras) {
  const resultados = [];
  // 1.2.2: uma leitura só das impressoras do Windows pelo lt-ajudante.exe
  // (sem PowerShell) serve para todas as verificações do ciclo.
  const nomesWindows = await nomesImpressorasWindows();

  for (const imp of impressoras) {
    if ((imp.nome_sistema && !nomeSeguro(imp.nome_sistema)) || (imp.endereco_ip && !nomeSeguro(imp.endereco_ip))) {
      logger.warn(`Impressora ${imp.nome || imp.id} ignorada na verificação: nome/endereço com caracteres não permitidos`);
      resultados.push({ impressora_id: imp.id, status: 'ERRO' });
      continue;
    }
    const nomeSistema = normalizeUncPath(imp.nome_sistema);

    // Caso 1: REDE com IP puro → TCP ping na 9100
    if (imp.tipo_conexao === 'REDE' && imp.endereco_ip && !isUncPath(imp.endereco_ip)) {
      const ipLimpo = imp.endereco_ip.replace(/[\\\/]/g, '').trim();
      const check = await verificarImpressoraRede(ipLimpo, imp.porta || 9100);
      resultados.push({ impressora_id: imp.id, status: check.online ? 'ONLINE' : 'OFFLINE' });
      continue;
    }

    // Caso 2: Caminho UNC (compartilhada) → verificar via Windows
    const uncToCheck = (nomeSistema && isUncPath(nomeSistema))
      ? nomeSistema
      : (imp.endereco_ip && isUncPath(imp.endereco_ip))
        ? normalizeUncPath(imp.endereco_ip)
        : null;

    if (uncToCheck) {
      const check = await verificarImpressoraCompartilhada(uncToCheck, nomesWindows);
      resultados.push({ impressora_id: imp.id, status: check.online ? 'ONLINE' : 'OFFLINE' });
      continue;
    }

    // Caso 3: USB local → verificar no spooler
    if (nomeSistema) {
      const exists = await verificarImpressoraLocal(nomeSistema, nomesWindows);
      resultados.push({ impressora_id: imp.id, status: exists ? 'ONLINE' : 'OFFLINE' });
      continue;
    }

    resultados.push({ impressora_id: imp.id, status: 'DESCONHECIDO' });
  }

  return resultados;
}

/**
 * Verifica impressora de rede via TCP (porta 9100).
 */
function verificarImpressoraRede(ip, porta = 9100) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let resolved = false;

    socket.setTimeout(3000);

    socket.on('connect', () => {
      if (!resolved) { resolved = true; socket.destroy(); resolve({ online: true, ip, porta }); }
    });
    socket.on('timeout', () => {
      if (!resolved) { resolved = true; socket.destroy(); resolve({ online: false, ip, porta, reason: 'timeout' }); }
    });
    socket.on('error', (err) => {
      if (!resolved) { resolved = true; socket.destroy(); resolve({ online: false, ip, porta, reason: err.message }); }
    });

    socket.connect(porta, ip);
  });
}

/**
 * Verifica impressora compartilhada Windows (UNC path).
 * Tenta múltiplas abordagens:
 * 1. Get-Printer (se instalada localmente)
 * 2. Test-Path no caminho UNC (verifica se o compartilhamento existe)
 * 3. Ping no IP do servidor (verifica se a máquina está ligada)
 */
async function verificarImpressoraCompartilhada(uncPath, nomesWindows) {
  if (os.platform() !== 'win32') {
    return { online: false, reason: 'Verificação SMB disponível apenas no Windows' };
  }

  // Tentativa 1: a impressora está instalada neste Windows
  if (nomesWindows) {
    if (nomesWindows.has(uncPath.toUpperCase())) {
      logger.debug(`✅ Impressora ${uncPath} encontrada no Windows`);
      return { online: true };
    }
  } else try {
    const r1 = await execFilePromise(POWERSHELL_EXE, [
      '-NoProfile', '-Command',
      "if (Get-Printer -Name $env:LT_PRINTER -ErrorAction SilentlyContinue) { 'OK' } else { 'NOTFOUND' }",
    ], 5000, { LT_PRINTER: uncPath });
    if (r1.success && r1.stdout.trim() === 'OK') {
      logger.debug(`✅ Impressora ${uncPath} encontrada via Get-Printer`);
      return { online: true };
    }
  } catch (_) {}

  // Tentativa 2: Verificar se o compartilhamento existe via net view ou Test-Path
  try {
    // Extrair IP/hostname do UNC path: \\192.168.3.102\ilha-rec → 192.168.3.102
    const match = uncPath.replace(/\\\\/g, '').match(/^([^\\]+)/);
    if (match) {
      const host = match[1];

      if (!HOST_VALIDO.test(host)) {
        return { online: false, reason: 'Host do compartilhamento com caracteres não permitidos' };
      }
      // Ping rápido no host (sem terminal)
      const pingResult = await execFilePromise('ping', ['-n', '1', '-w', '2000', host], 5000);
      if (pingResult.success && pingResult.stdout.includes('TTL=')) {
        logger.debug(`✅ Host ${host} respondendo ping — assumindo impressora ${uncPath} ONLINE`);
        return { online: true };
      } else {
        logger.debug(`❌ Host ${host} não respondeu ping`);
        return { online: false, reason: `Host ${host} não respondeu ping` };
      }
    }
  } catch (_) {}

  return { online: false, reason: 'Não foi possível verificar o status' };
}

/**
 * Verifica impressora local instalada no Windows/Linux.
 */
function verificarImpressoraLocal(nomeSistema, nomesWindows) {
  return new Promise(async (resolve) => {
    if (os.platform() === 'win32' && nomesWindows) {
      resolve(nomesWindows.has(nomeSistema.toUpperCase()));
    } else if (os.platform() === 'win32') {
      const r = await execFilePromise(POWERSHELL_EXE, [
        '-NoProfile', '-Command',
        'Get-Printer -Name $env:LT_PRINTER -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name',
      ], 8000, { LT_PRINTER: nomeSistema });
      const output = (r.stdout || '').trim();
      resolve(r.success && output.length > 0 && output.toUpperCase().includes(nomeSistema.toUpperCase()));
    } else {
      const r = await execFilePromise('lpstat', ['-p', nomeSistema], 8000);
      resolve(r.success && (r.stdout || '').trim().length > 0);
    }
  });
}

/**
 * Nomes (em maiúsculas) das impressoras instaladas no Windows, pelo
 * lt-ajudante.exe. null quando ele não está disponível ou falhou: aí as
 * verificações usam o PowerShell, como antes.
 */
async function nomesImpressorasWindows() {
  if (os.platform() !== 'win32' || !ajudante.disponivel()) return null;
  const r = await ajudante.executar(['listar-impressoras'], { timeout: 15000 });
  if (!r.ok) {
    logger.warn(`${ajudante.NOME} não listou as impressoras: ${r.erro}`);
    return null;
  }
  try {
    const lista = JSON.parse(Buffer.from(r.stdout, 'base64').toString('utf8'));
    return new Set((Array.isArray(lista) ? lista : [lista]).map((p) => String(p.nome || '').toUpperCase()));
  } catch (err) {
    logger.warn(`${ajudante.NOME} devolveu uma lista ilegível: ${err.message}`);
    return null;
  }
}

// ============================================================
// UTILITÁRIOS
// ============================================================

/**
 * Executa um programa SEM terminal (execFile): os argumentos vão em lista e
 * nunca são interpretados por cmd.exe, sh ou PowerShell.
 * extraEnv: variáveis de ambiente adicionais (usadas para passar nomes ao PowerShell).
 */
function execFilePromise(file, args, timeout = CMD_TIMEOUT, extraEnv) {
  return new Promise((resolve) => {
    const opts = { timeout, windowsHide: true };
    if (extraEnv) opts.env = { ...process.env, ...extraEnv };
    execFile(file, args, opts, (err, stdout, stderr) => {
      if (err) {
        resolve({
          success: false,
          error: err.message,
          stdout: stdout?.toString().trim() || '',
          stderr: stderr?.toString().trim() || '',
          code: err.code,
        });
      } else {
        resolve({
          success: true,
          stdout: stdout?.toString().trim() || '',
          stderr: stderr?.toString().trim() || '',
        });
      }
    });
  });
}

/**
 * Remove arquivo temporário silenciosamente.
 */
// ============================================================
// LOTE: várias etiquetas para a mesma impressora (1.2.1)
// ============================================================

/** Tempo máximo de um lote (ajudante ou PowerShell): base + um tanto por etiqueta. */
function tempoLote(qtd) {
  return CMD_TIMEOUT + qtd * 3000;
}

/**
 * Envia uma leva de etiquetas para UMA impressora, na ordem da lista.
 * Impressora local/USB no Windows: um único PowerShell para a leva inteira
 * (o acesso ao spooler é preparado uma vez), cada etiqueta como um documento
 * do spooler. Rede (porta 9100), compartilhamento e Linux: uma a uma, que já
 * não abrem programa por etiqueta.
 *
 * aoConcluir(indice, { success, message }) é chamado assim que cada etiqueta
 * sai, para o agente avisar o WMS sem esperar o fim da leva. Toda etiqueta
 * recebe exatamente uma resposta. Nunca rejeita.
 *
 * @param {object} impressora
 * @param {{ comando: string, copias?: number }[]} itens
 * @param {(indice: number, r: { success: boolean, message: string }) => void} aoConcluir
 */
async function enviarLoteParaImpressora(impressora, itens, aoConcluir) {
  const respondidos = new Set();
  const responder = (i, r) => {
    if (respondidos.has(i) || i < 0 || i >= itens.length) return;
    respondidos.add(i);
    try { aoConcluir(i, r); } catch (err) { logger.error(`Erro ao registrar etiqueta ${i}: ${err.message}`); }
  };
  if (itens.length === 0) return;

  const nomeSistema = normalizeUncPath(impressora.nome_sistema);
  const usaSpoolerLocal = os.platform() === 'win32'
    && !(impressora.tipo_conexao === 'REDE' && impressora.endereco_ip && !isUncPath(impressora.endereco_ip))
    && !(nomeSistema && isUncPath(nomeSistema))
    && !(impressora.endereco_ip && isUncPath(impressora.endereco_ip))
    && !!nomeSistema;

  if (!usaSpoolerLocal || itens.length === 1) {
    for (let i = 0; i < itens.length; i++) {
      responder(i, await enviarParaImpressora(impressora, itens[i].comando, itens[i].copias || 1));
    }
    return;
  }

  if (!nomeSeguro(impressora.nome_sistema)) {
    const r = {
      success: false,
      message: `Impressora "${impressora.nome}" com nome/endereço inválido (caracteres não permitidos). Corrija o cadastro da impressora.`,
    };
    itens.forEach((_, i) => responder(i, r));
    return;
  }

  let pasta;
  try {
    pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'logitrack_lote_'));
    const arquivos = itens.map((item, i) => {
      const copias = item.copias || 1;
      const comando = copias > 1 ? Array(copias).fill(item.comando).join('\n') : item.comando;
      const arquivo = path.join(pasta, `${String(i).padStart(4, '0')}.bin`);
      fs.writeFileSync(arquivo, comando, { encoding: 'utf8' });
      return arquivo;
    });
    const lista = path.join(pasta, 'lista.txt');
    fs.writeFileSync(lista, arquivos.join('\r\n'), { encoding: 'utf8' });

    const bytes = itens.reduce((s, it) => s + it.comando.length * (it.copias || 1), 0);
    logger.info(`📤 Lote de ${itens.length} etiqueta(s) para "${impressora.nome}" (${bytes} bytes) pelo spooler`);
    let falhaGeral = null;
    let confirmadas = 0;
    const aoLinha = (linha) => {
      const m = /^(OK|ERRO):(\d+):(.*)$/.exec(linha);
      if (m) {
        const i = Number(m[2]);
        confirmadas++;
        if (m[1] === 'OK') responder(i, { success: true, message: `Impresso RAW em "${nomeSistema}": ${m[3]} bytes` });
        else responder(i, { success: false, message: `Erro RAW print "${nomeSistema}": ${m[3]}` });
      } else if (linha.startsWith('FALHA:')) {
        falhaGeral = linha.slice(6);
      }
    };

    // 1.2.2: primeiro pelo lt-ajudante.exe. Só cai para o PowerShell se o
    // ajudante não chegou a responder nenhuma etiqueta (não abriu, falhou ao
    // ler a lista): nunca reenvia o que ele já pode ter mandado ao spooler.
    let r = null;
    let falhaAjudante = null;
    if (ajudante.disponivel()) {
      r = await ajudante.transmitir(argsImprimir(nomeSistema, lista), { timeout: tempoLote(itens.length), aoLinha });
      if (!r.ok && confirmadas === 0 && !r.tempoEsgotado) {
        falhaAjudante = falhaGeral || r.erro || r.stderr || 'sem resposta';
        logger.warn(`${ajudante.NOME} não imprimiu a leva em "${nomeSistema}" (${falhaAjudante}) — tentando pelo PowerShell`);
        falhaGeral = null;
        r = null;
      }
    }
    if (!r) {
      r = await powershell.transmitir(SCRIPT_RAW_LOTE, {
        env: { LT_IMPRESSORA: nomeSistema, LT_LISTA: lista, LT_DOCUMENTO: 'LogiTrack_Label' },
        timeout: tempoLote(itens.length),
        aoLinha,
      });
      if (r.codigoErro === 'ENOENT') r = { ...r, erro: semPowerShell(falhaAjudante) };
    }

    const motivo = falhaGeral
      || (r.tempoEsgotado ? 'o Windows não confirmou a etiqueta a tempo' : null)
      || r.erro || r.stderr || 'o Windows não confirmou a etiqueta';
    let semResposta = 0;
    itens.forEach((_, i) => {
      if (!respondidos.has(i)) {
        semResposta++;
        responder(i, { success: false, message: `Erro RAW print "${nomeSistema}": ${motivo}` });
      }
    });
    if (semResposta > 0) logger.error(`❌ ${semResposta} etiqueta(s) sem confirmação em "${nomeSistema}": ${motivo}`);
  } catch (err) {
    logger.error(`Exceção no lote para "${impressora.nome}": ${err.message}`);
    itens.forEach((_, i) => responder(i, { success: false, message: `Erro ao imprimir em "${impressora.nome}": ${err.message}` }));
  } finally {
    if (pasta) {
      try { fs.rmSync(pasta, { recursive: true, force: true }); } catch (_) {}
    }
  }
}

function limparTmp(filePath) {
  try { fs.unlinkSync(filePath); } catch (_) {}
}

module.exports = {
  enviarParaImpressora,
  enviarLoteParaImpressora,
  nomeSeguro,
  verificarImpressoraRede,
  verificarTodasImpressoras,
};
