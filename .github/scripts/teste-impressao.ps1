# Imprime de verdade com o executável compilado: cria uma impressora do
# Windows ligada a uma porta que grava num arquivo, roda --imprimir-teste e
# confere se os bytes da etiqueta chegaram inteiros.
# Pega erros que só existem dentro do .exe (ex.: arquivo .ps1 no disco
# virtual do pkg, que o powershell.exe não consegue abrir).
param([Parameter(Mandatory = $true)][string]$Exe, [string]$Rotulo = '')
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

# Leva de 40 etiquetas (1.2.1): uma a uma (como na 1.2.0) e em lote. A porta
# de arquivo sobrescreve a cada documento, então a impressora fica pausada: os
# 40 documentos ficam na fila do Windows, onde são contados e lidos na ordem.
function Testar-Leva([string]$Modo) {
  $impressora = 'LT Teste Leva ' + (Get-Random)
  $porta = Join-Path $env:RUNNER_TEMP ("leva-" + [guid]::NewGuid().ToString('N') + '.prn')
  Add-PrinterPort -Name $porta
  Add-Printer -Name $impressora -DriverName $driver -PortName $porta
  Get-CimInstance Win32_Printer -Filter "Name='$impressora'" | Invoke-CimMethod -MethodName Pause | Out-Null
  try {
    $extra = @()
    if ($Modo -eq 'um-a-um') { $extra = @('--um-a-um') }
    $linhas = @(& $Exe --imprimir-teste "--impressora=$impressora" --linguagem=EPL --lote=40 --json @extra)
    $codigo = $LASTEXITCODE
    # O JSON sai formatado em várias linhas, depois do log: começa na última linha "{".
    $inicio = -1
    for ($k = 0; $k -lt $linhas.Count; $k++) { if ("$($linhas[$k])".Trim() -eq '{') { $inicio = $k } }
    if ($inicio -lt 0) { throw "leva ${Modo}: sem resposta JSON: $($linhas -join ' / ')" }
    $r = ($linhas[$inicio..($linhas.Count - 1)] -join "`n") | ConvertFrom-Json
    if ($codigo -ne 0) { throw "leva $Modo falhou: $($r.mensagem) $($r.falhas -join ' | ')" }

    $fim = (Get-Date).AddSeconds(30)
    do { Start-Sleep -Milliseconds 300; $jobs = @(Get-PrintJob -PrinterName $impressora | Sort-Object Id) } while ((Get-Date) -lt $fim -and $jobs.Count -lt 40)
    if ($jobs.Count -ne 40) { throw "leva ${Modo}: a fila do Windows recebeu $($jobs.Count) de 40 documentos" }

    $pasta = Join-Path $env:SystemRoot 'System32\spool\PRINTERS'
    $numeros = foreach ($j in $jobs) {
      $spl = Get-ChildItem -Path $pasta -Filter ('*{0:D5}.SPL' -f $j.Id) -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($spl) {
        try {
          $texto = [System.IO.File]::ReadAllText($spl.FullName)
          $m = [regex]::Match($texto, 'CORE LogiTrack #(\d{3})')
          if ($m.Success) { [int]$m.Groups[1].Value }
        } catch { }
      }
    }
    if (@($numeros).Count -eq 40) {
      if (Compare-Object @($numeros) @(1..40) -SyncWindow 0) { throw "leva ${Modo}: etiquetas fora de ordem: $($numeros -join ',')" }
      Write-Host "Leva ${Modo}: 40 documentos na fila, na ordem 1..40"
    } else {
      Write-Warning "Leva ${Modo}: 40 documentos na fila; ordem conferida só em $(@($numeros).Count) (arquivos do spooler indisponíveis)"
    }
    Write-Host "Leva ${Modo}: $($r.mensagem)"
    return $r.ms
  } finally {
    Get-PrintJob -PrinterName $impressora -ErrorAction SilentlyContinue | Remove-PrintJob -ErrorAction SilentlyContinue
    Remove-Printer -Name $impressora -ErrorAction SilentlyContinue
  }
}

$msUmAUm = Testar-Leva 'um-a-um'
$msLote = Testar-Leva 'lote'
$linha = "| 40 etiquetas EPL $Rotulo | uma a uma: $([math]::Round($msUmAUm / 1000, 2)) s | em lote: $([math]::Round($msLote / 1000, 2)) s | $([math]::Round($msUmAUm / [math]::Max($msLote, 1), 1))x |"
Write-Host $linha
if ($env:GITHUB_STEP_SUMMARY) {
  "### Tempo de uma leva no spooler do Windows`n`n| Leva | Antes | Depois | Ganho |`n| --- | --- | --- | --- |`n$linha`n" | Out-File -Append -Encoding utf8 $env:GITHUB_STEP_SUMMARY
}
# Com o lt-ajudante.exe (1.2.2) a etiqueta avulsa também ficou rápida: a
# comparação só vale quando a avulsa passa pelo PowerShell (segundos).
if ($msUmAUm -gt 3000 -and $msLote -ge $msUmAUm) { throw "o lote ($msLote ms) não ficou mais rápido que uma a uma ($msUmAUm ms)" }
