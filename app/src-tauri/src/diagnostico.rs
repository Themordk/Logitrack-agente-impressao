//! Exportar diagnóstico: um .zip com logs, versões, Windows e impressoras
//! encontradas, para o caso raro de precisar do suporte. Não leva chaves
//! nem senhas: config.encrypted e api-token ficam de fora.

use crate::caminhos;
use crate::comandos;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};
use zip::write::SimpleFileOptions;

const DIAS_DE_LOG: u64 = 7;
const LIMITE_LOGS: u64 = 30 * 1024 * 1024;

/// Arquivos de log dos últimos dias, do mais novo para o mais antigo.
fn logs_recentes(pasta: &Path) -> Vec<PathBuf> {
    let limite = SystemTime::now() - Duration::from_secs(DIAS_DE_LOG * 24 * 3600);
    let mut lista: Vec<(SystemTime, PathBuf)> = std::fs::read_dir(pasta)
        .map(|it| {
            it.filter_map(Result::ok)
                .filter(|e| e.file_type().map(|t| t.is_file()).unwrap_or(false))
                .filter_map(|e| {
                    let quando = e.metadata().and_then(|m| m.modified()).ok()?;
                    (quando >= limite).then(|| (quando, e.path()))
                })
                .collect()
        })
        .unwrap_or_default();
    lista.sort_by_key(|item| std::cmp::Reverse(item.0));
    lista.into_iter().map(|(_, p)| p).collect()
}

fn texto_do_sistema(versao_app: &str) -> String {
    let mut s = String::new();
    s.push_str(&format!("Aplicativo: {versao_app}\n"));
    s.push_str(&format!("Computador: {}\n", comandos::computador()));
    s.push_str(&format!("Gerado em (UTC): {:?}\n", SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap_or_default().as_secs()));
    #[cfg(windows)]
    {
        if let Ok(o) = crate::sistema::comando("cmd.exe").args(["/c", "ver"]).output() {
            s.push_str(&format!("Windows: {}\n", String::from_utf8_lossy(&o.stdout).trim()));
        }
        for args in [["query", caminhos::NOME_SERVICO], ["qc", caminhos::NOME_SERVICO]] {
            if let Ok(o) = crate::sistema::comando("sc.exe").args(args).output() {
                s.push_str(&format!("\nsc {}:\n{}\n", args[0], String::from_utf8_lossy(&o.stdout).trim()));
            }
        }
    }
    s
}

pub fn exportar(destino: &Path, versao_app: &str) -> Result<PathBuf, String> {
    std::fs::create_dir_all(destino).map_err(|e| e.to_string())?;
    let nome = format!("diagnostico-agente-impressao-{}.zip", comandos::computador());
    let caminho = destino.join(nome);
    let arquivo = std::fs::File::create(&caminho).map_err(|e| e.to_string())?;
    let mut zip = zip::ZipWriter::new(arquivo);
    let opcoes = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);

    let mut escrever = |nome: &str, dados: &[u8]| -> Result<(), String> {
        zip.start_file(nome, opcoes).map_err(|e| e.to_string())?;
        zip.write_all(dados).map_err(|e| e.to_string())
    };

    escrever("sistema.txt", texto_do_sistema(versao_app).as_bytes())?;

    let status = comandos::ler_status(versao_app);
    escrever("status.json", serde_json::to_string_pretty(&status).unwrap_or_default().as_bytes())?;

    if let Ok(d) = std::fs::read(caminhos::arquivo_descobertas()) {
        escrever("impressoras-descobertas.json", &d)?;
    }

    let mut total = 0u64;
    let mut pastas = vec![caminhos::pasta_logs()];
    pastas.extend(caminhos::pasta_logs_reserva());
    for (n, pasta) in pastas.iter().enumerate() {
        for log in logs_recentes(pasta) {
            let Ok(dados) = std::fs::read(&log) else { continue };
            total += dados.len() as u64;
            if total > LIMITE_LOGS {
                break;
            }
            let nome = log.file_name().map(|f| f.to_string_lossy().to_string()).unwrap_or_default();
            let prefixo = if n == 0 { "logs" } else { "logs-usuario" };
            escrever(&format!("{prefixo}/{nome}"), &dados)?;
        }
    }

    zip.finish().map_err(|e| e.to_string())?;
    Ok(caminho)
}
