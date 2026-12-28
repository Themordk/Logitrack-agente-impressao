//! Pastas e arquivos do agente. Os mesmos de src/paths.js do serviço.

use std::path::PathBuf;

pub const NOME_SERVICO: &str = "LogiTrackPrintAgent";
pub const PORTA_API_PADRAO: u16 = 17890;

/// C:\ProgramData\CORE LogiTrack\Agente de impressao
pub fn pasta_dados() -> PathBuf {
    if let Ok(p) = std::env::var("LT_DATA_DIR") {
        if !p.trim().is_empty() {
            return PathBuf::from(p);
        }
    }
    let base = std::env::var("ProgramData")
        .or_else(|_| std::env::var("PROGRAMDATA"))
        .unwrap_or_else(|_| String::from(r"C:\ProgramData"));
    PathBuf::from(base).join("CORE LogiTrack").join("Agente de impressao")
}

pub fn arquivo_token() -> PathBuf {
    pasta_dados().join("api-token")
}

pub fn arquivo_descobertas() -> PathBuf {
    pasta_dados().join("impressoras-descobertas.json")
}

pub fn pasta_logs() -> PathBuf {
    pasta_dados().join("logs")
}

/// Pasta reserva de logs quando o ProgramData não aceita gravação (execução
/// manual, sem permissão de administrador).
pub fn pasta_logs_reserva() -> Option<PathBuf> {
    std::env::var("LOCALAPPDATA")
        .ok()
        .map(|p| PathBuf::from(p).join("CORE LogiTrack").join("Agente de impressao").join("logs"))
}

/// Executável do serviço, que o instalador coloca em <instalação>\servico.
pub fn exe_servico() -> PathBuf {
    pasta_servico().join("LogiTrackPrintAgent.exe")
}

/// lt-ajudante.exe (1.2.2): cifra, impressão e permissão de administrador
/// sem PowerShell. Fica ao lado do serviço.
pub fn exe_ajudante() -> PathBuf {
    pasta_servico().join("lt-ajudante.exe")
}

fn pasta_servico() -> PathBuf {
    let pasta = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_default();
    pasta.join("servico")
}

pub fn porta_api() -> u16 {
    std::env::var("LT_API_PORTA")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(PORTA_API_PADRAO)
}
