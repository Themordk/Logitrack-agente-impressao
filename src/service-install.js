/**
 * LOGITRACK PRINT AGENT — Instalação do serviço do Windows
 *
 * Registra o agente como serviço usando o NSSM (binário portátil que o
 * instalador coloca na pasta do programa).
 *
 * Desde a 1.2.0 todo comando é chamado com execFileSync e argumentos em
 * lista (sem terminal), seguindo a regra A25. Os logs do serviço vão para
 * a pasta de dados (ProgramData), não para a pasta do programa.
 *
 * Uso:
 *   LogiTrackPrintAgent.exe --install-service
 *   LogiTrackPrintAgent.exe --uninstall-service
 */

const { execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { PASTA_PROGRAMA, PASTA_LOGS, garantirPastas } = require('./paths');
const { protegerPastaDados } = require('./acl');

// O nome interno continua o mesmo da 1.0.0/1.1.0: a migração e o
// instalador usam esse nome para encontrar e trocar o serviço antigo.
const SERVICE_NAME = 'LogiTrackPrintAgent';
const SERVICE_DISPLAY = 'CORE LogiTrack - Agente de impressão';
const SERVICE_DESCRIPTION = 'Recebe as etiquetas do WMS CORE LogiTrack e envia para as impressoras deste computador.';

function localizarNssm() {
  const candidatos = [
    path.join(PASTA_PROGRAMA, 'nssm.exe'),
    path.join(PASTA_PROGRAMA, 'tools', 'nssm.exe'),
    path.join(PASTA_PROGRAMA, '..', 'nssm.exe'),
  ];
  return candidatos.find((p) => fs.existsSync(p)) || null;
}

function nssm(executavel, args, opcoes = {}) {
  return execFileSync(executavel, args, { windowsHide: true, encoding: 'utf8', timeout: 20000, ...opcoes });
}

function servicoExiste(executavel) {
  try {
    nssm(executavel, ['status', SERVICE_NAME], { stdio: 'pipe' });
    return true;
  } catch (_) {
    return false;
  }
}

async function instalarServico() {
  if (os.platform() !== 'win32') {
    console.log('');
    console.log('  Instalação de serviço disponível apenas no Windows.');
    console.log('  No Linux, use o systemd (veja o README).');
    console.log('');
    return;
  }

  const executavelNssm = localizarNssm();
  if (!executavelNssm) {
    throw new Error(`nssm.exe não encontrado em ${PASTA_PROGRAMA}`);
  }

  garantirPastas();
  const protecao = protegerPastaDados();
  if (!protecao.ok) {
    console.warn(`  Aviso: não foi possível ajustar as permissões da pasta de dados (${protecao.erro}).`);
  }

  console.log('');
  console.log(`  Instalando o serviço ${SERVICE_NAME}...`);

  if (servicoExiste(executavelNssm)) {
    console.log('  Serviço já existe. Removendo para reinstalar...');
    try { nssm(executavelNssm, ['stop', SERVICE_NAME], { stdio: 'pipe' }); } catch (_) { /* já parado */ }
    nssm(executavelNssm, ['remove', SERVICE_NAME, 'confirm'], { stdio: 'pipe' });
  }

  if (process.pkg) {
    nssm(executavelNssm, ['install', SERVICE_NAME, process.execPath], { stdio: 'pipe' });
  } else {
    nssm(executavelNssm, ['install', SERVICE_NAME, process.execPath, path.join(__dirname, 'index.js')], { stdio: 'pipe' });
  }

  const ajustes = [
    ['DisplayName', SERVICE_DISPLAY],
    ['Description', SERVICE_DESCRIPTION],
    ['AppDirectory', PASTA_PROGRAMA],
    ['Start', 'SERVICE_AUTO_START'],
    ['AppExit', 'Default', 'Restart'],
    ['AppRestartDelay', '10000'],
    ['AppStdout', path.join(PASTA_LOGS, 'service-stdout.log')],
    ['AppStderr', path.join(PASTA_LOGS, 'service-stderr.log')],
    ['AppStdoutCreationDisposition', '4'],
    ['AppStderrCreationDisposition', '4'],
    ['AppRotateFiles', '1'],
    ['AppRotateBytes', '10485760'],
  ];
  for (const ajuste of ajustes) {
    nssm(executavelNssm, ['set', SERVICE_NAME, ...ajuste], { stdio: 'pipe' });
  }

  console.log('  Iniciando o serviço...');
  nssm(executavelNssm, ['start', SERVICE_NAME], { stdio: 'pipe' });

  console.log('');
  console.log(`  Serviço "${SERVICE_DISPLAY}" instalado e iniciado.`);
  console.log('  Inicia junto com o Windows e reinicia sozinho em caso de falha.');
  console.log('');
}

async function desinstalarServico() {
  if (os.platform() !== 'win32') {
    console.log('');
    console.log('  Remoção de serviço disponível apenas no Windows.');
    console.log('');
    return;
  }

  const executavelNssm = localizarNssm();
  if (!executavelNssm) {
    throw new Error(`nssm.exe não encontrado em ${PASTA_PROGRAMA}`);
  }

  if (!servicoExiste(executavelNssm)) {
    console.log('  Serviço não encontrado (já foi removido).');
    return;
  }

  try { nssm(executavelNssm, ['stop', SERVICE_NAME], { stdio: 'pipe' }); } catch (_) { /* já parado */ }
  nssm(executavelNssm, ['remove', SERVICE_NAME, 'confirm'], { stdio: 'pipe' });
  console.log('  Serviço removido.');
}

/**
 * Unit do systemd (Linux), para instalação manual.
 */
function gerarSystemdUnit() {
  const exePath = process.pkg ? process.execPath : `${process.execPath} ${path.join(__dirname, 'index.js')}`;

  return `[Unit]
Description=CORE LogiTrack - Agente de impressao
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=${exePath}
WorkingDirectory=${PASTA_PROGRAMA}
Restart=always
RestartSec=10
StandardOutput=journal
StandardError=journal
SyslogIdentifier=logitrack-print-agent
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/var/lib/core-logitrack-agente

[Install]
WantedBy=multi-user.target
`;
}

module.exports = {
  instalarServico,
  desinstalarServico,
  gerarSystemdUnit,
  SERVICE_NAME,
  SERVICE_DISPLAY,
};
