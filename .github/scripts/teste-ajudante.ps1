# Confere o lt-ajudante.exe (1.2.2) contra o Windows de verdade:
#  - DPAPI compatível com o PowerShell nos dois sentidos (a configuração
#    gravada pela 1.2.1 abre na 1.2.2 e vice-versa);
#  - lista de impressoras igual à do Get-Printer, com endereço e porta TCP/IP;
#  - impressão RAW em lote, na ordem, e erro claro para impressora inexistente;
#  - pedido de administrador (UAC) devolvendo o código de saída.
# Roda no Windows PowerShell 5.1, o mesmo que o agente usava.
param([Parameter(Mandatory = $true)][string]$Ajudante)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$Ajudante = (Resolve-Path $Ajudante).Path

function Ajudante([string[]]$Argumentos, [string]$Entrada = $null) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $Ajudante
  $psi.Arguments = ($Argumentos | ForEach-Object { '"' + ($_ -replace '"', '\"') + '"' }) -join ' '
  $psi.UseShellExecute = $false
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.StandardOutputEncoding = [Text.Encoding]::UTF8
  $p = [System.Diagnostics.Process]::Start($psi)
  if ($Entrada) { $p.StandardInput.Write($Entrada) }
  $p.StandardInput.Close()
  $saida = $p.StandardOutput.ReadToEnd()
  $erro = $p.StandardError.ReadToEnd()
  if (-not $p.WaitForExit(60000)) { $p.Kill(); throw "lt-ajudante $($Argumentos[0]) não terminou em 60 s" }
  [pscustomobject]@{ Codigo = $p.ExitCode; Saida = $saida.Trim(); Erro = $erro.Trim() }
}

$resumo = @()

# --- versão -------------------------------------------------------------
$v = Ajudante @('versao')
if ($v.Codigo -ne 0 -or -not $v.Saida) { throw "versao falhou: $($v.Erro)" }
Write-Host "lt-ajudante $($v.Saida) · $([math]::Round((Get-Item $Ajudante).Length / 1KB)) KB"

# --- DPAPI ----------------------------------------------------------------
$texto = '{"AGENT_ID":"teste","SENHA":"Configuração çãõ 123 / +=?"}'
$b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($texto))
$escopo = [System.Security.Cryptography.DataProtectionScope]::LocalMachine

$c = Ajudante @('dpapi-cifrar') $b64
if ($c.Codigo -ne 0) { throw "dpapi-cifrar falhou: $($c.Erro)" }
$aberto = [System.Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($c.Saida), $null, $escopo)
if ([Text.Encoding]::UTF8.GetString($aberto) -ne $texto) { throw 'o PowerShell não abriu o que o ajudante cifrou' }

$cifradoPs = [Convert]::ToBase64String([System.Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($texto), $null, $escopo))
$d = Ajudante @('dpapi-decifrar') $cifradoPs
if ($d.Codigo -ne 0) { throw "dpapi-decifrar falhou: $($d.Erro)" }
if ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($d.Saida)) -ne $texto) { throw 'o ajudante não abriu o que o PowerShell cifrou' }

$ruim = Ajudante @('dpapi-decifrar') 'AAAA'
if ($ruim.Codigo -eq 0 -or $ruim.Erro -notmatch 'CryptUnprotectData falhou') { throw "dado inválido deveria falhar com mensagem: $($ruim.Erro)" }
$resumo += '| DPAPI | ajudante ↔ PowerShell nos dois sentidos | ok |'
Write-Host "DPAPI ok (erro de exemplo: $($ruim.Erro))"

# --- Lista de impressoras ---------------------------------------------------
$driver = 'Generic / Text Only'
try { Add-PrinterDriver -Name $driver } catch { $driver = (Get-PrinterDriver | Select-Object -First 1).Name }
$ip = '10.77.1.' + (Get-Random -Minimum 2 -Maximum 250)
$portaIp = 'LT_IP_' + $ip
$nomeIp = 'LT Teste IP ' + (Get-Random)
Add-PrinterPort -Name $portaIp -PrinterHostAddress $ip -PortNumber 9101
Add-Printer -Name $nomeIp -DriverName $driver -PortName $portaIp
try {
  $l = Ajudante @('listar-impressoras')
  if ($l.Codigo -ne 0) { throw "listar-impressoras falhou: $($l.Erro)" }
  # No PowerShell 5.1 o ConvertFrom-Json devolve a lista como um objeto só: desembrulha.
  $lista = @([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($l.Saida)) | ConvertFrom-Json | ForEach-Object { $_ })
  $nomesAjudante = @($lista | ForEach-Object { $_.nome } | Sort-Object)
  $nomesPs = @(Get-Printer | ForEach-Object { $_.Name } | Sort-Object)
  if (Compare-Object $nomesAjudante $nomesPs) { throw "listas diferentes: ajudante [$($nomesAjudante -join '; ')] × Get-Printer [$($nomesPs -join '; ')]" }
  $item = @($lista | Where-Object { $_.nome -eq $nomeIp })[0]
  if ($item.hostPorta -ne $ip -or $item.numeroPorta -ne 9101 -or $item.porta -ne $portaIp -or $item.tipo -ne 'Local') {
    throw "porta TCP/IP lida errado: $($item | ConvertTo-Json -Compress)"
  }
  $resumo += "| Impressoras | $($lista.Count) iguais ao Get-Printer, porta TCP/IP $ip`:9101 | ok |"
  Write-Host ($lista | ConvertTo-Json -Compress)
} finally {
  Remove-Printer -Name $nomeIp -ErrorAction SilentlyContinue
  Remove-PrinterPort -Name $portaIp -ErrorAction SilentlyContinue
}

# --- Impressão em lote -----------------------------------------------------
$nome = 'LT Teste Ajudante ' + (Get-Random)
$porta = Join-Path $env:RUNNER_TEMP ('ajudante-' + [guid]::NewGuid().ToString('N') + '.prn')
Add-PrinterPort -Name $porta
Add-Printer -Name $nome -DriverName $driver -PortName $porta
Get-CimInstance Win32_Printer -Filter "Name='$nome'" | Invoke-CimMethod -MethodName Pause | Out-Null
$pasta = Join-Path $env:RUNNER_TEMP ('ajudante-lote-' + (Get-Random))
New-Item -ItemType Directory $pasta | Out-Null
try {
  $arquivos = foreach ($i in 1..5) {
    $f = Join-Path $pasta ("{0:D4}.bin" -f $i)
    [IO.File]::WriteAllText($f, "N`nA50,50,0,3,1,1,N,`"Etiqueta #$i ção`"`nP1`n")
    $f
  }
  $listaArq = Join-Path $pasta 'lista.txt'
  [IO.File]::WriteAllText($listaArq, ($arquivos -join "`r`n"), (New-Object Text.UTF8Encoding $false))
  $r = Ajudante @('imprimir', '--impressora', $nome, '--lista', $listaArq, '--documento', 'LogiTrack_Label')
  $linhas = @($r.Saida -split "`r?`n" | Where-Object { $_ })
  Write-Host ($linhas -join ' | ')
  $esperado = 0..4 | ForEach-Object { "OK:${_}:" }
  for ($i = 0; $i -lt 5; $i++) { if (-not $linhas[$i].StartsWith($esperado[$i])) { throw "resposta $i inesperada: $($linhas -join ' | ')" } }
  $jobs = @(Get-PrintJob -PrinterName $nome | Sort-Object Id)
  if ($jobs.Count -ne 5) { throw "a fila recebeu $($jobs.Count) de 5 documentos" }
  if ($jobs[0].DocumentName -ne 'LogiTrack_Label') { throw "nome do documento: $($jobs[0].DocumentName)" }

  $x = Ajudante @('imprimir', '--impressora', 'Impressora que nao existe', '--lista', $listaArq)
  $linhasX = @($x.Saida -split "`r?`n" | Where-Object { $_ })
  if ($linhasX.Count -ne 5 -or $linhasX[0] -notmatch '^ERRO:0:Impressora nao encontrada no Windows \(codigo \d+\)$') { throw "impressora inexistente: $($x.Saida)" }
  $resumo += '| Impressão | 5 etiquetas RAW na ordem; impressora inexistente = erro por etiqueta | ok |'
} finally {
  Get-PrintJob -PrinterName $nome -ErrorAction SilentlyContinue | Remove-PrintJob -ErrorAction SilentlyContinue
  Remove-Printer -Name $nome -ErrorAction SilentlyContinue
  Remove-Item -Recurse -Force $pasta -ErrorAction SilentlyContinue
}

# --- Administrador (UAC) -----------------------------------------------------
$cmd = Join-Path $env:SystemRoot 'System32\cmd.exe'
$job = Start-Job -ScriptBlock { param($a, $c) & $a elevar --exe $c --args '/c exit 7' } -ArgumentList $Ajudante, $cmd
if (Wait-Job $job -Timeout 60) {
  $e = (Receive-Job $job | Out-String).Trim()
  if ($e -ne 'SAIDA:7') { throw "elevar devolveu '$e'" }
  $resumo += '| Administrador | ShellExecuteEx runas, código de saída 7 | ok |'
} else {
  Stop-Job $job
  Write-Warning 'elevar não terminou em 60 s neste executor (sem resposta do UAC); não conferido'
  $resumo += '| Administrador | não conferido neste executor | aviso |'
}

$tabela = "### lt-ajudante.exe $($v.Saida)`n`n| Parte | O que foi conferido | Resultado |`n| --- | --- | --- |`n" + ($resumo -join "`n") + "`n"
Write-Host $tabela
if ($env:GITHUB_STEP_SUMMARY) { $tabela | Out-File -Append -Encoding utf8 $env:GITHUB_STEP_SUMMARY }
