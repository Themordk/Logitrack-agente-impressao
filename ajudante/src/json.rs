//! JSON de saída da lista de impressoras, com os mesmos campos que o
//! script do PowerShell (src/descoberta.js) devolvia.

pub struct Impressora {
    pub nome: String,
    pub driver: Option<String>,
    pub porta: Option<String>,
    pub tipo: &'static str,
    pub compartilhada: bool,
    pub nome_compartilhamento: Option<String>,
    pub status: &'static str,
    pub host_porta: Option<String>,
    pub numero_porta: Option<u32>,
}

pub fn texto(s: &str) -> String {
    let mut r = String::with_capacity(s.len() + 2);
    r.push('"');
    for c in s.chars() {
        match c {
            '"' => r.push_str("\\\""),
            '\\' => r.push_str("\\\\"),
            '\n' => r.push_str("\\n"),
            '\r' => r.push_str("\\r"),
            '\t' => r.push_str("\\t"),
            c if (c as u32) < 0x20 => r.push_str(&format!("\\u{:04x}", c as u32)),
            c => r.push(c),
        }
    }
    r.push('"');
    r
}

fn opcional(s: &Option<String>) -> String {
    match s {
        Some(v) => texto(v),
        None => "null".into(),
    }
}

pub fn impressoras(lista: &[Impressora]) -> String {
    let itens: Vec<String> = lista
        .iter()
        .map(|i| {
            format!(
                "{{\"nome\":{},\"driver\":{},\"porta\":{},\"tipo\":{},\"compartilhada\":{},\"nomeCompartilhamento\":{},\"status\":{},\"hostPorta\":{},\"numeroPorta\":{}}}",
                texto(&i.nome),
                opcional(&i.driver),
                opcional(&i.porta),
                texto(i.tipo),
                i.compartilhada,
                opcional(&i.nome_compartilhamento),
                texto(i.status),
                opcional(&i.host_porta),
                i.numero_porta.map(|n| n.to_string()).unwrap_or_else(|| "null".into()),
            )
        })
        .collect();
    format!("[{}]", itens.join(","))
}

#[cfg_attr(not(windows), allow(dead_code))]
/// Status do spooler (PRINTER_STATUS_*) no nome que o Get-Printer usava.
pub fn status(bits: u32) -> &'static str {
    const NOMES: [(u32, &str); 8] = [
        (0x0000_0001, "Paused"),
        (0x0000_0002, "Error"),
        (0x0000_0008, "PaperJam"),
        (0x0000_0010, "PaperOut"),
        (0x0000_0080, "Offline"),
        (0x0000_0200, "Busy"),
        (0x0000_0400, "Printing"),
        (0x0000_0004, "PendingDeletion"),
    ];
    if bits == 0 {
        return "Normal";
    }
    NOMES.iter().find(|(b, _)| bits & b != 0).map(|(_, n)| *n).unwrap_or("Other")
}

#[cfg(test)]
mod testes {
    use super::*;

    #[test]
    fn escapa_e_monta() {
        let lista = vec![Impressora {
            nome: r#"\\PC\Elgin "L42""#.into(),
            driver: Some("ELGIN L42Pro".into()),
            porta: None,
            tipo: "Connection",
            compartilhada: true,
            nome_compartilhamento: None,
            status: status(0x80),
            host_porta: Some("192.168.1.80".into()),
            numero_porta: Some(9100),
        }];
        assert_eq!(
            impressoras(&lista),
            r#"[{"nome":"\\\\PC\\Elgin \"L42\"","driver":"ELGIN L42Pro","porta":null,"tipo":"Connection","compartilhada":true,"nomeCompartilhamento":null,"status":"Offline","hostPorta":"192.168.1.80","numeroPorta":9100}]"#
        );
        assert_eq!(status(0), "Normal");
        assert_eq!(status(0x401), "Paused");
        assert_eq!(texto("a\u{1}b"), "\"a\\u0001b\"");
    }
}
