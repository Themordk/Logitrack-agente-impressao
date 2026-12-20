/**
 * LOGITRACK PRINT AGENT — Instalação de Serviço Windows
 *
 * Registra/desregistra o agent como serviço Windows usando NSSM
 * (Non-Sucking Service Manager). O NSSM é um binário portátil
 * de ~300KB que registra qualquer .exe como serviço nativo.
 *
 * Pré-requisito: nssm.exe deve estar no mesmo diretório do agent.
 * O instalador NSIS embute o nssm.exe automaticamente.
 *
 * Uso:
 *   LogiTrackPrintAgent.exe --install-service
 *   LogiTrackPrintAgent.exe --uninstall-service
 */

const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const SERVICE_NAME = 'LogiTrackPrintAgent';
const SERVICE_DISPLAY = 'LogiTrack Print Agent';
const SERVICE_DESCRIPTION = 'Agent de impressão automatizada para CORE LogiTrack WMS. Processa jobs da fila e envia comandos para impressoras térmicas.';

// Diretório do executável
const EXE_DIR = process.pkg
  ? path.dirname(process.execPath)
  : path.resolve(__dirname, '..');

const EXE_PATH = process.pkg
  ? process.execPath
  : path.join(EXE_DIR, 'node_modules', '.bin', 'node');

const LOG_DIR = path.join(EXE_DIR, 'logs');

// ============================================================
// LOCALIZAR NSSM
// ============================================================

function localizarNssm() {
  const possiblePaths = [
    path.join(EXE_DIR, 'nssm.exe'),
    path.join(EXE_DIR, 'tools', 'nssm.exe'),
    path.join(EXE_DIR, '..', 'nssm.exe'),
  ];

  for (const p of possiblePaths) {
    if (fs.existsSync(p)) {
      return p;
    }
  }

  return null;
}

// ============================================================
// INSTALAR SERVIÇO
// ============================================================

async function instalarServico() {
  if (os.platform() !== 'win32') {
    console.log('');
    console.log('  ℹ️  Instalação de serviço Windows disponível apenas no Windows.');
    console.log('  Para Linux, use o script install-linux.sh para configurar via systemd.');
    console.log('');
    return;
  }

  const nssm = localizarNssm();
  if (!nssm) {
    console.error('');
    console.error('  ❌ nssm.exe não encontrado.');
    console.error(`  Coloque o nssm.exe em: ${EXE_DIR}`);
    console.error('  Download: https://nssm.cc/download');
    console.error('');
    throw new Error('nssm.exe não encontrado');
  }

  console.log('');
  console.log('  Instalando serviço Windows...');
  console.log(`  Nome: ${SERVICE_NAME}`);
  console.log(`  Executável: ${EXE_PATH}`);
  console.log(`  NSSM: ${nssm}`);
  console.log('');

  try {
    // 1. Verificar se já existe
    try {
      execSync(`"${nssm}" status ${SERVICE_NAME}`, { windowsHide: true, encoding: 'utf8' });
      console.log('  ⚠️  Serviço já existe. Removendo para reinstalar...');
      try { execSync(`"${nssm}" stop ${SERVICE_NAME}`, { windowsHide: true, timeout: 10000 }); } catch (_) {}
      execSync(`"${nssm}" remove ${SERVICE_NAME} confirm`, { windowsHide: true });
      console.log('  Serviço anterior removido.');
    } catch (_) {
      // Serviço não existe — OK, vamos criar
    }

    // 2. Instalar serviço
    if (process.pkg) {
      // Executável standalone
      execSync(`"${nssm}" install ${SERVICE_NAME} "${EXE_PATH}"`, { windowsHide: true });
    } else {
      // Modo dev: rodar via node
      execSync(`"${nssm}" install ${SERVICE_NAME} "${process.execPath}" "${path.join(__dirname, 'index.js')}"`, { windowsHide: true });
    }

    // 3. Configurar propriedades
    execSync(`"${nssm}" set ${SERVICE_NAME} DisplayName "${SERVICE_DISPLAY}"`, { windowsHide: true });
    execSync(`"${nssm}" set ${SERVICE_NAME} Description "${SERVICE_DESCRIPTION}"`, { windowsHide: true });
    execSync(`"${nssm}" set ${SERVICE_NAME} AppDirectory "${EXE_DIR}"`, { windowsHide: true });
    execSync(`"${nssm}" set ${SERVICE_NAME} Start SERVICE_AUTO_START`, { windowsHide: true });

    // 4. Configurar restart automático
    execSync(`"${nssm}" set ${SERVICE_NAME} AppExit Default Restart`, { windowsHide: true });
    execSync(`"${nssm}" set ${SERVICE_NAME} AppRestartDelay 10000`, { windowsHide: true }); // 10s entre restarts

    // 5. Configurar logs do NSSM
    if (!fs.existsSync(LOG_DIR)) {
      fs.mkdirSync(LOG_DIR, { recursive: true });
    }
    execSync(`"${nssm}" set ${SERVICE_NAME} AppStdout "${path.join(LOG_DIR, 'service-stdout.log')}"`, { windowsHide: true });
    execSync(`"${nssm}" set ${SERVICE_NAME} AppStderr "${path.join(LOG_DIR, 'service-stderr.log')}"`, { windowsHide: true });
    execSync(`"${nssm}" set ${SERVICE_NAME} AppStdoutCreationDisposition 4`, { windowsHide: true }); // Append
    execSync(`"${nssm}" set ${SERVICE_NAME} AppStderrCreationDisposition 4`, { windowsHide: true }); // Append
    execSync(`"${nssm}" set ${SERVICE_NAME} AppRotateFiles 1`, { windowsHide: true });
    execSync(`"${nssm}" set ${SERVICE_NAME} AppRotateBytes 10485760`, { windowsHide: true }); // 10MB

    // 6. Iniciar o serviço
    console.log('  Iniciando serviço...');
    execSync(`"${nssm}" start ${SERVICE_NAME}`, { windowsHide: true });

    console.log('');
    console.log('  ╔══════════════════════════════════════════════════════╗');
    console.log('  ║          ✅ SERVIÇO INSTALADO COM SUCESSO            ║');
    console.log('  ╚══════════════════════════════════════════════════════╝');
    console.log('');
    console.log(`  Nome: ${SERVICE_NAME}`);
    console.log('  Tipo: Automático (inicia com o Windows)');
    console.log('  Restart: Automático em caso de falha');
    console.log('');
    console.log('  Gerenciar:');
    console.log(`    Parar:    nssm stop ${SERVICE_NAME}`);
    console.log(`    Iniciar:  nssm start ${SERVICE_NAME}`);
    console.log(`    Status:   nssm status ${SERVICE_NAME}`);
    console.log('    Ou via: services.msc (Serviços do Windows)');
    console.log('');

  } catch (err) {
    console.error(`  ❌ Erro ao instalar serviço: ${err.message}`);
    console.error('');
    console.error('  Possíveis causas:');
    console.error('    • Execute como Administrador');
    console.error('    • Verifique se o nssm.exe não está corrompido');
    console.error('');
    throw err;
  }
}

// ============================================================
// DESINSTALAR SERVIÇO
// ============================================================

async function desinstalarServico() {
  if (os.platform() !== 'win32') {
    console.log('');
    console.log('  ℹ️  Remoção de serviço Windows disponível apenas no Windows.');
    console.log('');
    return;
  }

  const nssm = localizarNssm();
  if (!nssm) {
    console.error('  ❌ nssm.exe não encontrado.');
    throw new Error('nssm.exe não encontrado');
  }

  console.log('');
  console.log('  Removendo serviço Windows...');

  try {
    // Parar serviço primeiro
    try {
      execSync(`"${nssm}" stop ${SERVICE_NAME}`, { windowsHide: true, timeout: 15000 });
      console.log('  Serviço parado.');
    } catch (_) {
      // Já estava parado
    }

    // Remover
    execSync(`"${nssm}" remove ${SERVICE_NAME} confirm`, { windowsHide: true });

    console.log('  ✅ Serviço removido com sucesso.');
    console.log('');
  } catch (err) {
    if (err.message && err.message.includes('does not exist')) {
      console.log('  ℹ️  Serviço não encontrado (já foi removido).');
    } else {
      console.error(`  ❌ Erro ao remover serviço: ${err.message}`);
      console.error('  Execute como Administrador.');
      throw err;
    }
    console.log('');
  }
}

// ============================================================
// GERAR SCRIPT SYSTEMD (Linux)
// ============================================================

/**
 * Gera o arquivo .service para systemd (Linux).
 * O instalador Linux chama esta função para criar o unit file.
 */
function gerarSystemdUnit() {
  const exePath = process.pkg ? process.execPath : `${process.execPath} ${path.join(__dirname, 'index.js')}`;
  const workDir = EXE_DIR;

  return `[Unit]
Description=LogiTrack Print Agent - Sistema de Impressão Automatizada
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=${exePath}
WorkingDirectory=${workDir}
Restart=always
RestartSec=10
StandardOutput=journal
StandardError=journal
SyslogIdentifier=logitrack-print-agent

# Segurança
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=${workDir}/logs

[Install]
WantedBy=multi-user.target
`;
}

module.exports = {
  instalarServico,
  desinstalarServico,
  gerarSystemdUnit,
  SERVICE_NAME,
};
