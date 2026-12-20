# Imprime de verdade com o executável compilado: cria uma impressora do
# Windows ligada a uma porta que grava num arquivo, roda --imprimir-teste e
# confere se os bytes da etiqueta chegaram inteiros.
# Pega erros que só existem dentro do .exe (ex.: arquivo .ps1 no disco
# virtual do pkg, que o powershell.exe não consegue abrir).
param([Parameter(Mandatory = $true)][string]$Exe)
$ErrorActionPreference = 'Stop'

$saida = Join-Path $env:RUNNER_TEMP ("etiqueta-" + [guid]::NewGuid().ToString('N') + '.prn')
$nome = 'LT Teste RAW ' + (Get-Random)

$driver = 'Generic / Text Only'
try { Add-PrinterDriver -Name $driver } catch {
  # Com dados RAW o spooler entrega os bytes à porta sem passar pelo driver;
  # qualquer driver instalado serve.
  $driver = (Get-PrinterDriver | Select-Object -First 1).Name
}
Write-Host "Driver: $driver"
Add-PrinterPort -Name $saida
Add-Printer -Name $nome -DriverName $driver -PortName $saida

try {
  $env:LT_DATA_DIR = Join-Path $env:RUNNER_TEMP ('lt-impressao-' + (Get-Random))
  & $Exe --imprimir-teste "--impressora=$nome" --linguagem=EPL
  if ($LASTEXITCODE -ne 0) { throw "--imprimir-teste falhou ($LASTEXITCODE)" }

  $fim = (Get-Date).AddSeconds(30)
  while ((Get-Date) -lt $fim -and -not ((Test-Path $saida) -and (Get-Item $saida).Length -gt 0)) { Start-Sleep -Milliseconds 500 }
  if (-not (Test-Path $saida)) { throw 'a impressora de teste não recebeu nada' }
  $conteudo = Get-Content -Raw $saida
  Write-Host "Recebido ($((Get-Item $saida).Length) bytes):"
  Write-Host $conteudo
  if ($conteudo -notmatch 'CORE LogiTrack' -or $conteudo -notmatch 'P1') { throw 'a etiqueta EPL não chegou inteira' }
} finally {
  Remove-Printer -Name $nome -ErrorAction SilentlyContinue
}
