//! Comandos chamados pela janela (src/lib/agente.ts).

use crate::caminhos;
use crate::diagnostico;
use crate::estado;
use crate::servico::{self, SituacaoServico};
use crate::sistema::{self, Elevado};
use serde_json::{json, Value};
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// Leitura completa do estado (usada pela janela e pela bandeja).
pub fn ler_status(versao_app: &str) -> Value {
    let (agente, erro) = match servico::get("/v1/status", Duration::from_secs(4)) {
        Ok(v) if v.get("fase").is_some() => (Some(v), None),
        Ok(v) => (None, v["mensagem"].as_str().map(str::to_string)),
        Err(e) => (None, Some(e)),
    };
    let mut situacao = servico::situacao();
    if situacao == SituacaoServico::Desconhecido && agente.is_some() {
        // sc.exe indisponível (fora do Windows) mas a interface responde
        situacao = SituacaoServico::Rodando;
    }
    let indicador = estado::calcular(situacao, agente.as_ref());
    json!({
        "indicador": indicador,
        "servico": situacao,
        "agente": agente,
        "erro": erro,
        "versaoApp": versao_app,
        "computador": computador(),
    })
}

pub fn computador() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| String::from("este computador"))
}

async fn em_segundo_plano<F>(f: F) -> Value
where
    F: FnOnce() -> Value + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .unwrap_or_else(|e| servico::sem_resposta(&e.to_string()))
}

fn acao(resultado: Result<Value, String>) -> Value {
    resultado.unwrap_or_else(|e| servico::sem_resposta(&e))
}

#[tauri::command]
pub async fn obter_status(app: AppHandle) -> Value {
    let versao = app.package_info().version.to_string();
    em_segundo_plano(move || ler_status(&versao)).await
}

#[tauri::command]
pub async fn ativar(chave: String) -> Value {
    em_segundo_plano(move || acao(servico::post("/v1/ativar", json!({ "chave": chave }), Duration::from_secs(40)))).await
}

#[tauri::command]
pub async fn procurar_impressoras(rede: bool) -> Value {
    let tempo = if rede { 150 } else { 60 };
    em_segundo_plano(move || acao(servico::post("/v1/impressoras/procurar", json!({ "rede": rede }), Duration::from_secs(tempo)))).await
}

#[tauri::command]
pub async fn impressoras_descobertas() -> Value {
    em_segundo_plano(|| acao(servico::get("/v1/impressoras/descobertas", Duration::from_secs(5)))).await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn imprimir_teste(impressora_id: String) -> Value {
    em_segundo_plano(move || acao(servico::post("/v1/impressoras/teste", json!({ "impressoraId": impressora_id }), Duration::from_secs(40)))).await
}

/// Cadastra no WMS uma impressora encontrada (o serviço chama a função do
/// banco com a sessão do agente; as regras ficam lá).
#[tauri::command]
pub async fn cadastrar_impressora(dados: Value) -> Value {
    em_segundo_plano(move || {
        if !dados.is_object() {
            return json!({ "ok": false, "codigo": "PEDIDO_INVALIDO", "mensagem": "Dados da impressora inválidos." });
        }
        acao(servico::post("/v1/impressoras/cadastrar", dados, Duration::from_secs(40)))
    })
    .await
}

/// 8-4-4-4-12 caracteres hexadecimais.
pub fn chave_valida(chave: &str) -> bool {
    let partes: Vec<&str> = chave.split('-').collect();
    partes.len() == 5
        && partes.iter().zip([8, 4, 4, 4, 12]).all(|(p, n)| p.len() == n && p.chars().all(|c| c.is_ascii_hexdigit()))
}

/// Troca de chave: o serviço só aceita com permissão de administrador, para
/// que um usuário comum não desvie as etiquetas para outro agente.
#[tauri::command]
pub async fn trocar_chave(chave: String) -> Value {
    em_segundo_plano(move || {
        let chave = chave.trim().to_lowercase();
        if !chave_valida(&chave) {
            return json!({ "ok": false, "codigo": "FORMATO_INVALIDO", "mensagem": "A chave tem 36 caracteres, com hífens. Copie de novo no WMS." });
        }
        let exe = caminhos::exe_servico();
        if !exe.exists() {
            return json!({ "ok": false, "codigo": "SERVICO_NAO_ENCONTRADO", "mensagem": format!("O programa do serviço não foi encontrado em {}. Instale o agente de novo.", exe.display()) });
        }
        let arquivo = std::env::temp_dir().join(format!(
            "lt-troca-chave-{}-{}.json",
            std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
        ));
        let argumentos = format!("--trocar-chave --key={chave} \"--resultado={}\" --json", arquivo.display());
        let r = sistema::executar_elevado(&exe.to_string_lossy(), &argumentos);
        let lido = std::fs::read_to_string(&arquivo).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok());
        let _ = std::fs::remove_file(&arquivo);
        match (r, lido) {
            (Elevado::Cancelado, _) => json!({ "ok": false, "codigo": "CANCELADO", "mensagem": "A troca foi cancelada na permissão do Windows." }),
            (_, Some(v)) => v,
            (Elevado::Saida(c), None) => json!({ "ok": false, "codigo": "SEM_RESULTADO", "mensagem": format!("A troca terminou sem resposta (código {c}). Abra os logs.") }),
            (Elevado::Erro(e), None) => json!({ "ok": false, "codigo": "ERRO", "mensagem": format!("Não foi possível pedir a permissão de administrador: {e}") }),
        }
    })
    .await
}

#[tauri::command]
pub async fn iniciar_servico() -> Value {
    em_segundo_plano(|| {
        let raiz = std::env::var("SystemRoot").unwrap_or_else(|_| String::from(r"C:\Windows"));
        let sc = format!(r"{raiz}\System32\sc.exe");
        match sistema::executar_elevado(&sc, &format!("start {}", caminhos::NOME_SERVICO)) {
            Elevado::Saida(0) | Elevado::Saida(1056) => json!({ "ok": true, "mensagem": "Serviço iniciado." }),
            Elevado::Saida(c) => json!({ "ok": false, "codigo": "FALHA_AO_INICIAR", "mensagem": format!("O Windows não conseguiu iniciar o serviço (código {c}). Abra os logs.") }),
            Elevado::Cancelado => json!({ "ok": false, "codigo": "CANCELADO", "mensagem": "Cancelado na permissão do Windows." }),
            Elevado::Erro(e) => json!({ "ok": false, "codigo": "ERRO", "mensagem": e }),
        }
    })
    .await
}

#[tauri::command]
pub fn abrir_pasta_logs() {
    let principal = caminhos::pasta_logs();
    let pasta = if principal.exists() {
        principal
    } else {
        caminhos::pasta_logs_reserva().filter(|p| p.exists()).unwrap_or_else(caminhos::pasta_dados)
    };
    sistema::abrir_no_explorer(&pasta, false);
}

#[tauri::command]
pub async fn exportar_diagnostico(app: AppHandle) -> Value {
    let versao = app.package_info().version.to_string();
    let destino = app
        .path()
        .desktop_dir()
        .or_else(|_| app.path().download_dir())
        .unwrap_or_else(|_| std::env::temp_dir());
    em_segundo_plano(move || match diagnostico::exportar(&destino, &versao) {
        Ok(arquivo) => {
            sistema::abrir_no_explorer(&arquivo, true);
            json!({ "ok": true, "arquivo": arquivo.display().to_string() })
        }
        Err(e) => json!({ "ok": false, "codigo": "FALHA_NO_DIAGNOSTICO", "mensagem": format!("Não foi possível gerar o diagnóstico: {e}") }),
    })
    .await
}

#[tauri::command]
pub fn esconder_janela(app: AppHandle) {
    if let Some(j) = app.get_webview_window("main") {
        let _ = j.hide();
    }
}

#[cfg(test)]
mod testes {
    use super::*;

    #[test]
    fn valida_formato_da_chave() {
        assert!(chave_valida("a7d47206-1111-2222-3333-444455556666"));
        assert!(!chave_valida("a7d47206-1111-2222-3333-44445555666"));
        assert!(!chave_valida("a7d47206-1111-2222-3333-44445555666g"));
        assert!(!chave_valida("a7d47206-1111-2222-3333-444455556666 --x"));
        assert!(!chave_valida(""));
    }
}
