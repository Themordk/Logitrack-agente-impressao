# Instala o Setup em modo silencioso, confere o que o instalador deve deixar
# pronto, instala de novo por cima (atualização) e desinstala.
param([Parameter(Mandatory = $true)][string]$Setup)
$ErrorActionPreference = 'Stop'

$produto = 'CORE LogiTrack - Agente de impressão'
$pasta = Join-Path $env:ProgramFiles $produto
$dados = Join-Path $env:ProgramData 'CORE LogiTrack\Agente de impressao'
$token = Join-Path $dados 'api-token'
$run = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run'
$nomeRun = 'CORE LogiTrack - Agente de impressao'

function Instalar([string]$descricao) {
  Write-Host "== $descricao"
  $p = Start-Process -FilePath $Setup -ArgumentList '/S' -Wait -PassThru
  if ($p.ExitCode -ne 0) { throw "$descricao terminou com código $($p.ExitCode)" }
}

function EsperarStatus {
  $fim = (Get-Date).AddSeconds(60)
  while ((Get-Date) -lt $fim) {
    try {
      if (Test-Path $token) {
        $t = (Get-Content -Raw $token).Trim()
        return Invoke-RestMethod -Uri 'http://127.0.0.1:17890/v1/status' -Headers @{ 'X-LT-Token' = $t } -TimeoutSec 3
      }
    } catch { }
    Start-Sleep -Seconds 2
  }
  Get-Content (Join-Path $dados 'logs\*') -ErrorAction SilentlyContinue | Select-Object -Last 40
  throw 'a interface local do serviço não respondeu em 60 s'
}

# ---------- 1. Instalação limpa ----------
Instalar 'Instalação limpa'

$app = Join-Path $pasta 'CORE-LogiTrack-Agente.exe'
$exeServico = Join-Path $pasta 'servico\LogiTrackPrintAgent.exe'
foreach ($f in @($app, $exeServico, (Join-Path $pasta 'servico\nssm.exe'), (Join-Path $pasta 'servico\lt-ajudante.exe'), (Join-Path $pasta 'uninstall.exe'))) {
  if (-not (Test-Path $f)) { throw "arquivo não instalado: $f" }
}

$servico = Get-Service -Name 'LogiTrackPrintAgent' -ErrorAction Stop
Write-Host "Serviço: $($servico.DisplayName) · $($servico.Status) · início $($servico.StartType)"
if ($servico.StartType -ne 'Automatic') { throw 'o serviço deveria iniciar com o Windows' }

$status = EsperarStatus
Write-Host "Interface local: fase $($status.fase), versão $($status.versao)"
if ($status.fase -ne 'aguardando_ativacao') { throw "fase inesperada: $($status.fase)" }

$valorRun = (Get-ItemProperty -Path $run -Name $nomeRun -ErrorAction Stop).$nomeRun
Write-Host "Início com o Windows: $valorRun"
if ($valorRun -notmatch '--bandeja') { throw 'o aplicativo deveria abrir com o Windows só na bandeja' }

$acl = icacls $dados
Write-Host ($acl -join "`n")

# ---------- 2. Aplicativo abre e fica rodando ----------
Write-Host '== Aplicativo (só bandeja)'
$pApp = Start-Process -FilePath $app -ArgumentList '--bandeja' -PassThru
Start-Sleep -Seconds 10
if ($pApp.HasExited) { throw "o aplicativo fechou sozinho (código $($pApp.ExitCode))" }
# Segunda cópia: deve só avisar a primeira e sair
$pDois = Start-Process -FilePath $app -PassThru
Start-Sleep -Seconds 5
if (-not $pDois.HasExited) { Stop-Process -Id $pDois.Id -Force; throw 'a segunda cópia do aplicativo deveria fechar (uma cópia só)' }
Stop-Process -Id $pApp.Id -Force

# ---------- 3. Atualização por cima mantém o token ----------
$tokenAntes = (Get-Content -Raw $token).Trim()
Instalar 'Instalação por cima (atualização)'
$status = EsperarStatus
if ((Get-Content -Raw $token).Trim() -ne $tokenAntes) { throw 'a atualização trocou o token local' }
Write-Host "Depois da atualização: fase $($status.fase)"

# ---------- 4. Desinstalação ----------
Write-Host '== Desinstalação'
$p = Start-Process -FilePath (Join-Path $pasta 'uninstall.exe') -ArgumentList '/S', "_?=$pasta" -Wait -PassThru
if ($p.ExitCode -ne 0) { throw "desinstalação terminou com código $($p.ExitCode)" }
Start-Sleep -Seconds 3
if (Get-Service -Name 'LogiTrackPrintAgent' -ErrorAction SilentlyContinue) { throw 'o serviço continua instalado' }
if (Test-Path $token) { throw 'a desinstalação deveria remover o token e a chave' }
if (Get-ItemProperty -Path $run -Name $nomeRun -ErrorAction SilentlyContinue) { throw 'o início com o Windows continua configurado' }
if (Test-Path $app) { throw 'o aplicativo continua instalado' }
Write-Host 'Instalação, atualização e desinstalação conferidas.'
