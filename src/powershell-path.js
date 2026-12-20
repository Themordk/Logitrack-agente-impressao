/**
 * LOGITRACK PRINT AGENT — Resolução do caminho do PowerShell
 *
 * Quando o agent roda como serviço Windows (conta LocalSystem),
 * o PATH do processo NÃO inclui o diretório do PowerShell e
 * variáveis de ambiente como %SystemRoot% podem não existir.
 *
 * Estratégia de resolução (em ordem de prioridade):
 *
 * 1. Caminho absoluto hardcoded C:\Windows\... — funciona em
 *    99.9% das instalações Windows. Verificado com fs.existsSync
 *    no momento do require (boot do agent).
 *
 * 2. %SystemRoot% expansion — expandido pelo cmd.exe no momento
 *    do exec/execSync. Não depende de process.env.
 *
 * 3. Bare "powershell" — depende do PATH do processo.
 *    Último recurso; falha em contexto de serviço.
 *
 * IMPORTANTE: Para impressoras UNC/compartilhadas, o printer.js
 * agora usa "copy /b" como método primário (built-in do cmd.exe),
 * eliminando a dependência de PowerShell para o caso mais comum.
 * PowerShell é necessário apenas para impressoras USB locais e
 * para o config-store.js (DPAPI encryption).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

let POWERSHELL_EXE = 'powershell'; // fallback final

if (os.platform() === 'win32') {
  // Lista de caminhos conhecidos do PowerShell 5.1 (Windows PowerShell)
  // Em ordem de probabilidade — o primeiro que existir vence.
  const candidatos = [
    // 1. Caminho padrão absoluto (funciona em 99.9% dos Windows)
    'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    // 2. Via process.env.SystemRoot (pode estar vazio em serviços)
    process.env.SystemRoot
      ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      : null,
    // 3. Via process.env.windir (alternativa ao SystemRoot)
    process.env.windir
      ? path.join(process.env.windir, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      : null,
    // 4. Disco D: (raro, mas algumas instalações usam)
    'D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
  ].filter(Boolean); // remover nulls

  let found = false;
  for (const candidato of candidatos) {
    try {
      if (fs.existsSync(candidato)) {
        POWERSHELL_EXE = candidato;
        found = true;
        break;
      }
    } catch (_) {
      // fs.existsSync pode lançar exceção em caminhos inválidos
    }
  }

  if (!found) {
    // Nenhum caminho absoluto encontrado via fs.existsSync.
    // Usar %SystemRoot% que será expandido pelo cmd.exe no momento
    // da execução — funciona mesmo se process.env está vazio.
    POWERSHELL_EXE = '%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  }
}

module.exports = POWERSHELL_EXE;
