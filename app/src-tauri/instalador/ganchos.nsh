; ============================================================
; CORE LogiTrack - Agente de impressão: ganchos do instalador NSIS
; (Tauri: bundle.windows.nsis.installerHooks)
;
; Instalação: para o serviço antigo, copia os arquivos, importa a
; configuração da 1.0.0/1.1.0, registra o serviço pelo NSSM, inicia e
; põe o aplicativo para abrir com o Windows (só o ícone, --bandeja).
; Modo silencioso para a TI: Setup.exe /S /KEY=<chave do agente>
;
; Desinstalação: remove o serviço, o início com o Windows e a chave deste
; computador (uma nova instalação pede outra chave). Na atualização, a
; chave e as configurações ficam.
; ============================================================

!define LT_EXE_SERVICO "$INSTDIR\servico\LogiTrackPrintAgent.exe"
!define LT_SERVICO "LogiTrackPrintAgent"
!define LT_CHAVE_RUN "Software\Microsoft\Windows\CurrentVersion\Run"
!define LT_NOME_RUN "CORE LogiTrack - Agente de impressao"
!define LT_PASTA_DADOS "CORE LogiTrack\Agente de impressao"

; A página "já instalado" do instalador pode rodar a desinstalação da
; versão anterior antes de instalar. A desinstalação herda esta variável
; do processo do instalador e, com ela, não apaga a chave nem o
; início com o Windows.
!define MUI_CUSTOMFUNCTION_GUIINIT LtMarcarInstalador
Function LtMarcarInstalador
  System::Call 'Kernel32::SetEnvironmentVariable(t "LT_INSTALADOR_ATUALIZANDO", t "1")'
FunctionEnd

; Para o serviço e espera ele parar (o net stop só volta depois). Usa $R0.
!macro LtPararServico
  nsExec::ExecToLog '"$SYSDIR\net.exe" stop ${LT_SERVICO}'
  Pop $R0
!macroend

!macro NSIS_HOOK_PREINSTALL
  Push $R0
  Push $R1
  DetailPrint "Parando o serviço de impressão anterior, se existir"
  !insertmacro LtPararServico
  ; Agente aberto à mão (versões de teste): fecha para liberar a porta 17890
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /F /IM LogiTrackPrintAgent.exe'
  Pop $R0
  Pop $R1
  Pop $R0
!macroend

!macro NSIS_HOOK_POSTINSTALL
  Push $R0
  Push $R1

  DetailPrint "Importando a configuração da versão anterior, se houver"
  nsExec::ExecToLog '"${LT_EXE_SERVICO}" --migrar --json'
  Pop $R0

  DetailPrint "Registrando e iniciando o serviço de impressão"
  nsExec::ExecToLog '"${LT_EXE_SERVICO}" --install-service'
  Pop $R0
  ${If} $R0 != 0
    DetailPrint "Não foi possível registrar o serviço (código $R0)"
    ${IfNot} ${Silent}
      MessageBox MB_ICONEXCLAMATION|MB_OK "Os arquivos foram instalados, mas o serviço de impressão não foi registrado (código $R0).$\n$\nAbra o agente para ver o que falta ou instale de novo."
    ${EndIf}
    SetErrorLevel 3
  ${EndIf}

  ; Modo silencioso da TI: /KEY=<chave>
  ${GetParameters} $R1
  ClearErrors
  ${GetOptions} $R1 "/KEY=" $R1
  ${IfNot} ${Errors}
  ${AndIf} $R1 != ""
    DetailPrint "Ativando o agente com a chave informada"
    nsExec::ExecToLog '"${LT_EXE_SERVICO}" --trocar-chave "--key=$R1" --json'
    Pop $R0
    ${If} $R0 != 0
      DetailPrint "A chave informada não foi aceita (código $R0). Abra o agente para informar a chave."
      SetErrorLevel 4
    ${EndIf}
  ${EndIf}

  DetailPrint "Configurando o ícone ao lado do relógio para abrir com o Windows"
  WriteRegStr HKLM "${LT_CHAVE_RUN}" "${LT_NOME_RUN}" '"$INSTDIR\${MAINBINARYNAME}.exe" --bandeja'

  Pop $R1
  Pop $R0
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  Push $R0
  Push $R1
  Push $R9

  DetailPrint "Removendo o serviço de impressão"
  ${If} ${FileExists} "${LT_EXE_SERVICO}"
    nsExec::ExecToLog '"${LT_EXE_SERVICO}" --uninstall-service'
    Pop $R0
  ${EndIf}
  ; Garantia, se o programa do serviço já não existir
  !insertmacro LtPararServico
  nsExec::ExecToLog '"$SYSDIR\sc.exe" delete ${LT_SERVICO}'
  Pop $R0
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /F /IM LogiTrackPrintAgent.exe'
  Pop $R0

  ReadEnvStr $R9 LT_INSTALADOR_ATUALIZANDO
  ${If} $UpdateMode <> 1
  ${AndIf} $R9 != "1"
    DetailPrint "Removendo a chave deste computador e o início com o Windows"
    ReadEnvStr $R1 ProgramData
    Delete "$R1\${LT_PASTA_DADOS}\config.encrypted"
    Delete "$R1\${LT_PASTA_DADOS}\api-token"
    Delete "$R1\${LT_PASTA_DADOS}\impressoras-descobertas.json"
    DeleteRegValue HKLM "${LT_CHAVE_RUN}" "${LT_NOME_RUN}"
  ${EndIf}

  Pop $R9
  Pop $R1
  Pop $R0
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; "Remover também os logs do agente", marcado na confirmação
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    Push $R1
    ReadEnvStr $R1 ProgramData
    RMDir /r "$R1\${LT_PASTA_DADOS}"
    RMDir "$R1\CORE LogiTrack"
    Pop $R1
  ${EndIf}
!macroend
