/**
 * LOGITRACK PRINT AGENT — Busca de impressoras deste computador
 *
 * Windows: Get-Printer + Get-PrinterPort (nome, driver, porta, IP,
 * compartilhamento). Linux: lpstat -v.
 * Opcional: busca na rede local por equipamentos com a porta 9100 aberta.
 *
 * Para cada impressora encontrada, sugere o cadastro do WMS:
 *   - tipo_conexao: REDE (porta TCP/IP com endereço) ou USB (spooler local,
 *     inclusive compartilhadas, que o WMS cadastra pelo nome do Windows)
 *   - linguagem: ZPL, EPL ou TSPL, pelo nome do driver. Quando o driver não
 *     indica (Argox, Elgin, genéricos), a linguagem fica em branco para o
 *     usuário confirmar — o agente imprime apenas ZPL, EPL e TSPL.
 *
 * O serviço roda como Sistema: impressoras de rede conectadas só no perfil
 * de um usuário (\\servidor\fila) não aparecem aqui. Para elas, o
 * cadastro deve ser feito pelo IP, na porta 9100.
 */

const fs = require('fs');
const net = require('net');
const os = require('os');
const { execFile } = require('child_process');
const { executar, descreverFalha } = require('./powershell');
const ajudante = require('./ajudante');
const { nomeSeguro } = require('./printer');
const { ARQUIVO_DESCOBERTA, garantirPastas } = require('./paths');

const SCRIPT_WINDOWS = `
$ErrorActionPreference = 'SilentlyContinue'
$portas = @{}
Get-PrinterPort | ForEach-Object { $portas[$_.Name] = $_ }
$lista = @(Get-Printer | ForEach-Object {
  $p = $portas[$_.PortName]
  [pscustomobject]@{
    nome = $_.Name
    driver = $_.DriverName
    porta = $_.PortName
    tipo = [string]$_.Type
    compartilhada = [bool]$_.Shared
    nomeCompartilhamento = $_.ShareName
    status = [string]$_.PrinterStatus
    hostPorta = $(if ($p) { $p.PrinterHostAddress } else { $null })
    numeroPorta = $(if ($p) { $p.PortNumber } else { $null })
  }
})
$json = ConvertTo-Json -InputObject $lista -Compress -Depth 3
[Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json)))
`;

const VIRTUAIS = /microsoft print to pdf|microsoft xps|onenote|\bfax\b|pdf ?creator|cutepdf|adobe pdf|foxit|nitro|snagit|anydesk|teamviewer/i;
const PORTAS_VIRTUAIS = /^(portprompt:|file:|nul:?|xps|shrfax:|onenote|ts\d+|ne\d+:?)$/i;
// Impressoras comuns (jato de tinta, laser) e de cupom: o agente não imprime
// etiquetas nelas. Aparecem na busca, marcadas, para não serem cadastradas.
const NAO_ETIQUETA = /\bEPSON (L|WF|XP|ET|M)\d|\bEPSON TM-|\bHP (LaserJet|DeskJet|OfficeJet|Smart Tank|Ink Tank|ENVY|Neverstop)|\bCanon\b|\bBrother (?!QL|TD)|\bRicoh\b|\bXerox\b|\bLexmark\b|\bKyocera\b|\bSamsung\b|\bPOS-?(58|80)\b|\bBematech\b|\bDaruma\b|\bElgin (i9|i7|VOX)\b/i;

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const HOST = /^[A-Za-z0-9.-]{1,253}$/;

/**
 * Sugere a linguagem pelo driver ou pelo nome. null = o usuário confirma.
 */
function sugerirLinguagem(driver, nome) {
  const texto = `${driver || ''} ${nome || ''}`;
  if (/\bEPL\b|TLP ?2844|LP ?2844|GC ?420|ELTRON/i.test(texto)) return 'EPL';
  if (/\bZPL\b|ZDESIGNER|ZEBRA/i.test(texto)) return 'ZPL';
  if (/\bTSPL\b|\bTSC\b|\bTTP-|\bTDP-|\bTE[23]\d{2}\b|\bDA2\d{2}\b/i.test(texto)) return 'TSPL';
  return null;
}

/**
 * Converte um item do Get-Printer na sugestão de cadastro.
 */
function classificar(item) {
  const nome = item.nome || '';
  const porta = item.porta || '';
  const virtual = VIRTUAIS.test(`${nome} ${item.driver || ''}`) || PORTAS_VIRTUAIS.test(porta);

  const host = typeof item.hostPorta === 'string' ? item.hostPorta.trim() : '';
  const ehRede = host && (IPV4.test(host) || HOST.test(host));
  const conexaoUsuario = item.tipo === 'Connection' || nome.startsWith('\\\\');

  const sugestao = {
    nome_sistema: nome,
    driver: item.driver || null,
    porta: porta || null,
    tipo_conexao: ehRede ? 'REDE' : 'USB',
    endereco_ip: ehRede ? host : null,
    porta_tcp: ehRede ? (Number(item.numeroPorta) || 9100) : null,
    linguagem_sugerida: sugerirLinguagem(item.driver, nome),
    compartilhada: Boolean(item.compartilhada) || conexaoUsuario,
    virtual,
    nome_permitido: nomeSeguro(nome),
    etiqueta: !NAO_ETIQUETA.test(`${nome} ${item.driver || ''}`),
    status_windows: item.status || null,
    observacao: null,
  };

  if (virtual) {
    sugestao.observacao = 'Impressora virtual: ignorada.';
  } else if (!sugestao.etiqueta) {
    sugestao.observacao = 'Não parece impressora de etiquetas (jato de tinta, laser ou cupom).';
  } else if (!sugestao.nome_permitido) {
    sugestao.observacao = 'O nome tem caracteres não permitidos. Renomeie a impressora no Windows.';
  } else if (conexaoUsuario) {
    sugestao.observacao = 'Impressora de rede ligada a um perfil: cadastre pelo IP, na porta 9100.';
  } else if (!sugestao.linguagem_sugerida) {
    sugestao.observacao = 'Confirme a linguagem (ZPL, EPL ou TSPL) no cadastro.';
  }

  return sugestao;
}

function decodificarSaida(base64) {
  if (!base64) return [];
  const json = Buffer.from(base64, 'base64').toString('utf8');
  const dados = JSON.parse(json);
  return Array.isArray(dados) ? dados : [dados];
}

/**
 * Impressoras instaladas no Windows. 1.2.2: pelo lt-ajudante.exe (mesma
 * lista e mesmos campos do Get-Printer, sem PowerShell); o PowerShell fica
 * de reserva.
 */
async function listarWindows() {
  let falhaAjudante = null;
  if (ajudante.disponivel()) {
    const r = await ajudante.executar(['listar-impressoras'], { timeout: 30000 });
    if (r.ok) {
      try {
        return decodificarSaida(r.stdout);
      } catch (err) {
        falhaAjudante = `resposta ilegível (${err.message})`;
      }
    } else {
      falhaAjudante = r.erro;
    }
  }
  const r = await executar(SCRIPT_WINDOWS, { timeout: 30000 });
  if (!r.ok) {
    const ps = r.codigoErro === 'ENOENT' ? 'o PowerShell não existe neste Windows' : descreverFalha(r, 30000);
    const aj = falhaAjudante ? `${ajudante.NOME}: ${falhaAjudante}` : `${ajudante.NOME} não encontrado`;
    throw new Error(`Não foi possível ler as impressoras do Windows (${aj}; ${ps})`);
  }
  return decodificarSaida(r.stdout);
}

function listarLinux() {
  return new Promise((resolve) => {
    execFile('lpstat', ['-v'], { timeout: 10000 }, (err, stdout) => {
      if (err) return resolve([]);
      const itens = [];
      for (const linha of String(stdout).split(/\r?\n/)) {
        const m = linha.match(/^device for (.+?):\s*(\S+)/i) || linha.match(/^dispositivo para (.+?):\s*(\S+)/i);
        if (!m) continue;
        let hostPorta = null;
        let numeroPorta = null;
        try {
          const uri = new URL(m[2]);
          if (uri.protocol === 'socket:') { hostPorta = uri.hostname; numeroPorta = Number(uri.port) || 9100; }
        } catch (_) { /* uri não padrão */ }
        itens.push({ nome: m[1], driver: '', porta: m[2], tipo: 'Local', hostPorta, numeroPorta });
      }
      resolve(itens);
    });
  });
}

function testarPorta(ip, porta, timeoutMs) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let feito = false;
    const fim = (ok) => { if (!feito) { feito = true; socket.destroy(); resolve(ok); } };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => fim(true));
    socket.once('timeout', () => fim(false));
    socket.once('error', () => fim(false));
    socket.connect(porta, ip);
  });
}

/**
 * Procura equipamentos com a porta 9100 aberta nas redes /24 deste computador.
 */
async function procurarNaRede({ timeoutMs = 400, concorrencia = 64, maxRedes = 4 } = {}) {
  const proprios = new Set();
  const prefixos = [];
  for (const lista of Object.values(os.networkInterfaces())) {
    for (const iface of lista || []) {
      if (iface.family !== 'IPv4' || iface.internal || iface.address.startsWith('169.254.')) continue;
      proprios.add(iface.address);
      const prefixo = iface.address.split('.').slice(0, 3).join('.');
      if (!prefixos.includes(prefixo)) prefixos.push(prefixo);
    }
  }

  const alvos = [];
  for (const prefixo of prefixos.slice(0, maxRedes)) {
    for (let i = 1; i <= 254; i++) {
      const ip = `${prefixo}.${i}`;
      if (!proprios.has(ip)) alvos.push(ip);
    }
  }

  const encontrados = [];
  let indice = 0;
  async function trabalhador() {
    while (indice < alvos.length) {
      const ip = alvos[indice++];
      if (await testarPorta(ip, 9100, timeoutMs)) encontrados.push(ip);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concorrencia, alvos.length) }, trabalhador));
  return encontrados.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

/**
 * Busca completa. Grava o resultado na pasta de dados e devolve:
 * { quando, computador, impressoras: [...], rede: { pesquisada, encontrados } }
 */
async function procurarImpressoras({ rede = false } = {}) {
  const brutos = os.platform() === 'win32' ? await listarWindows() : await listarLinux();
  const impressoras = brutos.map(classificar);

  const resultado = {
    quando: new Date().toISOString(),
    computador: os.hostname(),
    impressoras,
    rede: { pesquisada: false, encontrados: 0 },
  };

  if (rede) {
    const conhecidos = new Set(impressoras.map((i) => i.endereco_ip).filter(Boolean));
    const ips = await procurarNaRede();
    for (const ip of ips) {
      if (conhecidos.has(ip)) continue;
      impressoras.push({
        nome_sistema: null,
        driver: null,
        porta: null,
        tipo_conexao: 'REDE',
        endereco_ip: ip,
        porta_tcp: 9100,
        linguagem_sugerida: null,
        compartilhada: false,
        virtual: false,
        nome_permitido: true,
        etiqueta: true,
        status_windows: null,
        observacao: 'Encontrada na rede (porta 9100). Confirme a linguagem no cadastro.',
      });
    }
    resultado.rede = { pesquisada: true, encontrados: ips.length };
  }

  try {
    garantirPastas();
    fs.writeFileSync(ARQUIVO_DESCOBERTA, JSON.stringify(resultado, null, 2), 'utf8');
  } catch (_) {
    // o resultado continua disponível na memória
  }

  return resultado;
}

function ultimaBusca() {
  try {
    return JSON.parse(fs.readFileSync(ARQUIVO_DESCOBERTA, 'utf8'));
  } catch (_) {
    return null;
  }
}

module.exports = {
  procurarImpressoras,
  ultimaBusca,
  sugerirLinguagem,
  classificar,
  // exportados para testes
  _decodificarSaida: decodificarSaida,
  _procurarNaRede: procurarNaRede,
};
