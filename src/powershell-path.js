/**
 * LOGITRACK PRINT AGENT — Caminho do PowerShell
 *
 * Quando o agente roda como serviço (conta LocalSystem), o PATH do processo
 * pode não incluir o PowerShell. Por isso o caminho é resolvido como absoluto.
 *
 * Desde a 1.2.0 todo programa externo é chamado com execFile (sem terminal),
 * então variáveis como %SystemRoot% não seriam expandidas: o caminho final é
 * sempre montado aqui, a partir de SystemRoot/windir ou de C:\Windows.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

function resolverPowerShell() {
  if (os.platform() !== 'win32') {
    return 'pwsh';
  }

  // Teste da 1.2.2: simula um Windows sem PowerShell (versões "Lite").
  if (process.env.LT_SEM_POWERSHELL === '1') {
    return 'C:\\LT_SEM_POWERSHELL\\powershell.exe';
  }

  const raizes = [process.env.SystemRoot, process.env.windir, 'C:\\Windows', 'D:\\Windows'].filter(Boolean);

  for (const raiz of raizes) {
    const candidato = path.join(raiz, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    try {
      if (fs.existsSync(candidato)) {
        return candidato;
      }
    } catch (_) {
      // caminho inválido: tenta o próximo
    }
  }

  // Último recurso: depende do PATH do processo
  return 'powershell.exe';
}

module.exports = resolverPowerShell();
