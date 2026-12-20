//! Resumo do estado do agente: uma regra só para o selo da janela, o ícone
//! da bandeja e os avisos do Windows.

use crate::servico::SituacaoServico;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Nivel {
    Ok,
    Atencao,
    Erro,
    Ativacao,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Indicador {
    pub nivel: Nivel,
    pub titulo: String,
    pub detalhe: String,
}

fn ind(nivel: Nivel, titulo: &str, detalhe: impl Into<String>) -> Indicador {
    Indicador { nivel, titulo: titulo.to_string(), detalhe: detalhe.into() }
}

/// Impressoras cadastradas que o serviço marcou sem resposta ou com erro.
pub fn impressoras_paradas(agente: &Value) -> Vec<String> {
    agente["impressoras"]
        .as_array()
        .map(|lista| {
            lista
                .iter()
                .filter(|i| matches!(i["status"].as_str(), Some("OFFLINE") | Some("ERRO")))
                .filter_map(|i| i["nome"].as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

pub fn calcular(servico: SituacaoServico, agente: Option<&Value>) -> Indicador {
    let Some(a) = agente else {
        return match servico {
            SituacaoServico::NaoInstalado => ind(Nivel::Erro, "Serviço não instalado", "O serviço de impressão não está instalado. Instale o agente de novo."),
            SituacaoServico::Parado | SituacaoServico::Parando => ind(Nivel::Erro, "Serviço parado", "O serviço de impressão está parado. Nenhuma etiqueta sai neste computador."),
            _ => ind(Nivel::Atencao, "Iniciando", "O serviço de impressão está iniciando."),
        };
    };

    match a["fase"].as_str().unwrap_or("") {
        "aguardando_ativacao" => ind(Nivel::Ativacao, "Aguardando a chave", "Abra o agente e informe a chave do agente criada no WMS."),
        "iniciando" => ind(Nivel::Atencao, "Conectando", "Conectando ao WMS."),
        "sem_conexao" => ind(Nivel::Erro, "Sem conexão", "Sem conexão com o WMS. Verifique a internet deste computador. O agente tenta de novo sozinho."),
        "desativado" => ind(Nivel::Erro, "Desativado", "Este agente está desativado no WMS. Peça ao administrador para reativar ou troque a chave."),
        "erro" => ind(Nivel::Erro, "Com erro", a["mensagem"].as_str().filter(|m| !m.is_empty()).unwrap_or("O agente parou por um erro. Abra os logs.")),
        _ => {
            let total = a["impressoras"].as_array().map(Vec::len).unwrap_or(0);
            let paradas = impressoras_paradas(a);
            if total == 0 {
                ind(Nivel::Atencao, "Sem impressoras", "Nenhuma impressora cadastrada para este agente no WMS.")
            } else if paradas.len() == 1 {
                ind(Nivel::Atencao, "Impressora sem resposta", format!("{} não responde. Verifique se está ligada e conectada.", paradas[0]))
            } else if paradas.len() > 1 {
                ind(Nivel::Atencao, "Impressoras sem resposta", format!("{} impressoras não respondem: {}.", paradas.len(), paradas.join(", ")))
            } else if total == 1 {
                ind(Nivel::Ok, "Conectado", "1 impressora pronta")
            } else {
                ind(Nivel::Ok, "Conectado", format!("{total} impressoras prontas"))
            }
        }
    }
}

/// Texto do ícone da bandeja (o Windows corta em 127 caracteres).
pub fn dica_bandeja(i: &Indicador) -> String {
    let texto = format!("CORE LogiTrack - Agente de impressão\n{} · {}", i.titulo, i.detalhe);
    if texto.chars().count() <= 120 {
        texto
    } else {
        let mut t: String = texto.chars().take(117).collect();
        t.push('…');
        t
    }
}

#[cfg(test)]
mod testes {
    use super::*;
    use serde_json::json;

    fn agente(fase: &str, impressoras: Value) -> Value {
        json!({ "fase": fase, "mensagem": "", "impressoras": impressoras })
    }

    #[test]
    fn servico_fora_do_ar() {
        assert_eq!(calcular(SituacaoServico::Parado, None).nivel, Nivel::Erro);
        assert_eq!(calcular(SituacaoServico::NaoInstalado, None).titulo, "Serviço não instalado");
        assert_eq!(calcular(SituacaoServico::Rodando, None).nivel, Nivel::Atencao);
    }

    #[test]
    fn fases_do_agente() {
        let a = agente("aguardando_ativacao", json!([]));
        assert_eq!(calcular(SituacaoServico::Rodando, Some(&a)).nivel, Nivel::Ativacao);
        let a = agente("sem_conexao", json!([]));
        assert_eq!(calcular(SituacaoServico::Rodando, Some(&a)).titulo, "Sem conexão");
        let a = agente("desativado", json!([]));
        assert_eq!(calcular(SituacaoServico::Rodando, Some(&a)).nivel, Nivel::Erro);
    }

    #[test]
    fn impressoras_conectado() {
        let a = agente("conectado", json!([]));
        assert_eq!(calcular(SituacaoServico::Rodando, Some(&a)).titulo, "Sem impressoras");
        let a = agente("conectado", json!([{ "nome": "zebra", "status": "ONLINE" }]));
        let i = calcular(SituacaoServico::Rodando, Some(&a));
        assert_eq!((i.nivel, i.detalhe.as_str()), (Nivel::Ok, "1 impressora pronta"));
        let a = agente("conectado", json!([{ "nome": "zebra", "status": "ONLINE" }, { "nome": "Argox", "status": "OFFLINE" }]));
        let i = calcular(SituacaoServico::Rodando, Some(&a));
        assert_eq!(i.nivel, Nivel::Atencao);
        assert!(i.detalhe.starts_with("Argox não responde"));
        assert_eq!(impressoras_paradas(&a), vec!["Argox".to_string()]);
    }

    #[test]
    fn dica_curta() {
        let i = ind(Nivel::Atencao, "Impressoras sem resposta", "x".repeat(300));
        assert!(dica_bandeja(&i).chars().count() <= 120);
    }
}
