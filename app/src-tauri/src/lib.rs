//! CORE LogiTrack - Agente de impressão: aplicativo (janela + bandeja).
//! Quem imprime é o serviço do Windows; este aplicativo só mostra o estado
//! e faz a configuração. Fechar a janela não para a impressão.

mod bandeja;
mod caminhos;
mod comandos;
mod diagnostico;
mod estado;
mod servico;
mod sistema;

use tauri::{Manager, WindowEvent};

pub fn run() {
    // Aberto pelo início do Windows: só o ícone na bandeja, sem janela.
    let so_bandeja = std::env::args().any(|a| a == "--bandeja");

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // Segunda cópia aberta: mostra a janela da primeira.
            bandeja::mostrar_janela(app);
        }))
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![
            comandos::obter_status,
            comandos::ativar,
            comandos::procurar_impressoras,
            comandos::impressoras_descobertas,
            comandos::imprimir_teste,
            comandos::cadastrar_impressora,
            comandos::trocar_chave,
            comandos::iniciar_servico,
            comandos::abrir_pasta_logs,
            comandos::exportar_diagnostico,
            comandos::esconder_janela,
        ])
        .on_window_event(|janela, evento| {
            if let WindowEvent::CloseRequested { api, .. } = evento {
                // Fechar a janela só esconde: o ícone continua ao lado do relógio.
                api.prevent_close();
                let _ = janela.hide();
            }
        })
        .setup(move |app| {
            bandeja::criar(app.handle())?;
            bandeja::iniciar_monitor(app.handle().clone());
            if !so_bandeja {
                if let Some(j) = app.get_webview_window("main") {
                    j.show()?;
                    j.set_focus()?;
                }
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("erro ao iniciar o aplicativo do agente de impressão");
}
