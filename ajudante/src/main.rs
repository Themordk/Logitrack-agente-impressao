//! lt-ajudante: o que o agente de impressão pedia ao PowerShell, feito
//! direto pela API do Windows. Existe porque há Windows "Lite" sem
//! PowerShell, antivírus que bloqueiam PowerShell aberto por serviço e
//! máquinas lentas em que ele passa do tempo.
//!
//! Comandos (o serviço chama sem terminal, argumento por argumento):
//!   versao
//!   dpapi-cifrar      entrada: base64 no stdin; saída: base64 cifrado
//!   dpapi-decifrar    entrada: base64 cifrado no stdin; saída: base64
//!   imprimir --impressora NOME --lista ARQUIVO [--documento NOME]
//!       ARQUIVO = um caminho por linha; para cada um, na hora:
//!       "OK:<indice>:<bytes>" ou "ERRO:<indice>:<motivo>"
//!   listar-impressoras  saída: base64 de um JSON (mesmos campos do Get-Printer)
//!   elevar --exe CAMINHO [--args TEXTO] [--pasta PASTA] [--sem-esperar]
//!       saída: "SAIDA:<codigo>", "CANCELADO" ou "ERRO:<motivo>"
//!
//! A cifra usa o escopo da máquina (CRYPTPROTECT_LOCAL_MACHINE), descrição
//! vazia e entropia vazia, como ProtectedData.Protect(..., null,
//! LocalMachine) do .NET: o arquivo gravado pela 1.2.1 abre aqui e o
//! gravado aqui abre pela 1.2.1.

use std::ffi::OsString;
use std::io::{self, Read, Write};

mod b64;
mod json;
#[cfg(windows)]
mod win;

fn main() {
    let args: Vec<OsString> = std::env::args_os().skip(1).collect();
    let comando = args.first().and_then(|a| a.to_str()).unwrap_or("").to_string();
    let resto = if args.is_empty() { &args[..] } else { &args[1..] };
    let codigo = match comando.as_str() {
        "versao" => {
            println!("{}", env!("CARGO_PKG_VERSION"));
            0
        }
        "dpapi-cifrar" => dpapi(true),
        "dpapi-decifrar" => dpapi(false),
        "imprimir" => imprimir(resto),
        "listar-impressoras" => listar(),
        "elevar" => elevar(resto),
        _ => {
            eprintln!("uso: lt-ajudante versao | dpapi-cifrar | dpapi-decifrar | imprimir --impressora N --lista A [--documento D] | listar-impressoras | elevar --exe C [--args T] [--pasta P] [--sem-esperar]");
            2
        }
    };
    std::process::exit(codigo);
}

/// Valor de "--nome valor" na lista de argumentos.
fn opcao(args: &[OsString], nome: &str) -> Option<OsString> {
    let mut i = 0;
    while i < args.len() {
        if args[i].to_str() == Some(nome) {
            return args.get(i + 1).cloned();
        }
        i += 1;
    }
    None
}

fn tem(args: &[OsString], nome: &str) -> bool {
    args.iter().any(|a| a.to_str() == Some(nome))
}

fn falhar(msg: &str) -> i32 {
    eprintln!("ERRO:{}", msg);
    1
}

fn dpapi(cifrar: bool) -> i32 {
    let mut bruto = Vec::new();
    if let Err(e) = io::stdin().read_to_end(&mut bruto) {
        return falhar(&format!("não foi possível ler a entrada: {e}"));
    }
    let entrada = texto_entrada(&bruto);
    let dados = match b64::decodificar(entrada.trim()) {
        Some(d) => d,
        None => return falhar("entrada não é base64"),
    };
    #[cfg(windows)]
    let r = win::dpapi(&dados, cifrar);
    #[cfg(not(windows))]
    let r: Result<Vec<u8>, String> = {
        let _ = (dados, cifrar);
        Err("disponível só no Windows".into())
    };
    match r {
        Ok(saida) => {
            print!("{}", b64::codificar(&saida));
            let _ = io::stdout().flush();
            0
        }
        Err(e) => falhar(&e),
    }
}

/// Texto da entrada padrão, aceitando o que cada chamador manda: UTF-8 com ou
/// sem BOM (o .NET Framework põe BOM) ou UTF-16LE.
fn texto_entrada(bruto: &[u8]) -> String {
    if bruto.starts_with(&[0xFF, 0xFE]) || (bruto.len() >= 2 && bruto[1] == 0) {
        let inicio = if bruto.starts_with(&[0xFF, 0xFE]) { 2 } else { 0 };
        let unidades: Vec<u16> = bruto[inicio..].chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        return String::from_utf16_lossy(&unidades);
    }
    let sem_bom = bruto.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bruto);
    String::from_utf8_lossy(sem_bom).into_owned()
}

fn imprimir(args: &[OsString]) -> i32 {
    let impressora = match opcao(args, "--impressora") {
        Some(v) => v,
        None => return falhar("falta --impressora"),
    };
    let lista = match opcao(args, "--lista") {
        Some(v) => v,
        None => return falhar("falta --lista"),
    };
    let documento = opcao(args, "--documento").unwrap_or_else(|| OsString::from("LogiTrack_Label"));
    let texto = match std::fs::read(&lista) {
        Ok(b) => String::from_utf8_lossy(&b).trim_start_matches('\u{feff}').to_string(),
        Err(e) => {
            println!("FALHA:não foi possível ler a lista: {e}");
            return 1;
        }
    };
    let arquivos: Vec<&str> = texto.lines().map(str::trim).filter(|l| !l.is_empty()).collect();

    let mut saida = io::stdout();
    let mut avisar = |linha: String| {
        let _ = writeln!(saida, "{}", linha.replace(['\r', '\n'], " "));
        let _ = saida.flush();
    };

    imprimir_so(&impressora, &documento, &arquivos, &mut avisar)
}

#[cfg(windows)]
fn imprimir_so(impressora: &OsString, documento: &OsString, arquivos: &[&str], avisar: &mut dyn FnMut(String)) -> i32 {
    win::imprimir(impressora, documento, arquivos, avisar);
    0
}

#[cfg(not(windows))]
fn imprimir_so(_impressora: &OsString, _documento: &OsString, arquivos: &[&str], avisar: &mut dyn FnMut(String)) -> i32 {
    for i in 0..arquivos.len() {
        avisar(format!("ERRO:{i}:disponível só no Windows"));
    }
    1
}

fn listar() -> i32 {
    #[cfg(windows)]
    let r = win::listar_impressoras();
    #[cfg(not(windows))]
    let r: Result<Vec<json::Impressora>, String> = Err("disponível só no Windows".into());
    match r {
        Ok(lista) => {
            print!("{}", b64::codificar(json::impressoras(&lista).as_bytes()));
            let _ = io::stdout().flush();
            0
        }
        Err(e) => falhar(&e),
    }
}

fn elevar(args: &[OsString]) -> i32 {
    let exe = match opcao(args, "--exe") {
        Some(v) => v,
        None => return falhar("falta --exe"),
    };
    let parametros = opcao(args, "--args").unwrap_or_default();
    let pasta = opcao(args, "--pasta");
    let esperar = !tem(args, "--sem-esperar");
    #[cfg(windows)]
    let linha = win::elevar(&exe, &parametros, pasta.as_deref(), esperar);
    #[cfg(not(windows))]
    let linha = {
        let _ = (exe, parametros, pasta, esperar);
        String::from("ERRO:disponível só no Windows")
    };
    println!("{linha}");
    if linha.starts_with("SAIDA:") { 0 } else { 1 }
}

#[cfg(test)]
mod testes {
    use super::texto_entrada;

    #[test]
    fn entrada_com_bom_ou_utf16() {
        assert_eq!(texto_entrada(b"Zm9v\r\n"), "Zm9v\r\n");
        assert_eq!(texto_entrada(b"\xEF\xBB\xBFZm9v"), "Zm9v");
        assert_eq!(texto_entrada(b"\xFF\xFEZ\x00m\x009\x00v\x00"), "Zm9v");
        assert_eq!(texto_entrada(b"Z\x00m\x00"), "Zm");
        assert_eq!(texto_entrada(b""), "");
    }
}
