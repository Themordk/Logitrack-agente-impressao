//! Base64 padrão (RFC 4648, com "="), sem dependências.

const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub fn codificar(dados: &[u8]) -> String {
    let mut s = String::with_capacity(dados.len().div_ceil(3) * 4);
    for bloco in dados.chunks(3) {
        let b = [bloco[0], *bloco.get(1).unwrap_or(&0), *bloco.get(2).unwrap_or(&0)];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        s.push(T[(n >> 18) as usize & 63] as char);
        s.push(T[(n >> 12) as usize & 63] as char);
        s.push(if bloco.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        s.push(if bloco.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    s
}

fn valor(c: u8) -> Option<u32> {
    match c {
        b'A'..=b'Z' => Some(u32::from(c - b'A')),
        b'a'..=b'z' => Some(u32::from(c - b'a') + 26),
        b'0'..=b'9' => Some(u32::from(c - b'0') + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

/// None se o texto não for base64 válido. Espaços e quebras de linha são ignorados.
pub fn decodificar(texto: &str) -> Option<Vec<u8>> {
    let limpo: Vec<u8> = texto.bytes().filter(|c| !c.is_ascii_whitespace()).collect();
    if limpo.len() % 4 != 0 {
        return None;
    }
    let mut saida = Vec::with_capacity(limpo.len() / 4 * 3);
    for (i, bloco) in limpo.chunks(4).enumerate() {
        let ultimo = i == limpo.len() / 4 - 1;
        let pad = bloco.iter().rev().take_while(|&&c| c == b'=').count();
        if pad > 2 || (pad > 0 && !ultimo) {
            return None;
        }
        let mut n: u32 = 0;
        for &c in &bloco[..4 - pad] {
            n = (n << 6) | valor(c)?;
        }
        n <<= 6 * pad as u32;
        saida.push((n >> 16) as u8);
        if pad < 2 {
            saida.push((n >> 8) as u8);
        }
        if pad < 1 {
            saida.push(n as u8);
        }
    }
    Some(saida)
}

#[cfg(test)]
mod testes {
    use super::*;

    #[test]
    fn ida_e_volta() {
        for texto in ["", "f", "fo", "foo", "foob", "fooba", "foobar", "Configuração ção 🖨"] {
            let c = codificar(texto.as_bytes());
            assert_eq!(decodificar(&c).unwrap(), texto.as_bytes());
        }
        assert_eq!(codificar(b"foobar"), "Zm9vYmFy");
        assert_eq!(codificar(b"fo"), "Zm8=");
    }

    #[test]
    fn recusa_invalido() {
        assert!(decodificar("abc").is_none());
        assert!(decodificar("ab=c").is_none());
        assert!(decodificar("Zm8=Zm8=").is_none());
        assert!(decodificar("Zm9v\r\nYmFy").is_some());
    }
}
