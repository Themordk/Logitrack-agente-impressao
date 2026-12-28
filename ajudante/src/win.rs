//! Chamadas à API do Windows, declaradas à mão (sem crates): só DLLs que
//! existem em qualquer Windows 10/11 e Server, inclusive versões "Lite".

#![allow(non_snake_case, clippy::upper_case_acronyms)]

use std::ffi::{c_void, OsStr, OsString};
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::ptr::{null, null_mut};

use crate::json::{self, Impressora};

type HANDLE = *mut c_void;
type BOOL = i32;

#[repr(C)]
struct DataBlob {
    cb_data: u32,
    pb_data: *mut u8,
}

#[repr(C)]
struct DocInfo1W {
    doc_name: *const u16,
    output_file: *const u16,
    datatype: *const u16,
}

#[repr(C)]
struct PrinterInfo2W {
    server_name: *const u16,
    printer_name: *const u16,
    share_name: *const u16,
    port_name: *const u16,
    driver_name: *const u16,
    comment: *const u16,
    location: *const u16,
    dev_mode: *mut c_void,
    sep_file: *const u16,
    print_processor: *const u16,
    datatype: *const u16,
    parameters: *const u16,
    security_descriptor: *mut c_void,
    attributes: u32,
    priority: u32,
    default_priority: u32,
    start_time: u32,
    until_time: u32,
    status: u32,
    c_jobs: u32,
    average_ppm: u32,
}

#[repr(C)]
struct ShellExecuteInfoW {
    cb_size: u32,
    f_mask: u32,
    hwnd: HANDLE,
    lp_verb: *const u16,
    lp_file: *const u16,
    lp_parameters: *const u16,
    lp_directory: *const u16,
    n_show: i32,
    h_inst_app: HANDLE,
    lp_id_list: *mut c_void,
    lp_class: *const u16,
    hkey_class: HANDLE,
    dw_hot_key: u32,
    h_icon_or_monitor: HANDLE,
    h_process: HANDLE,
}

#[link(name = "crypt32")]
extern "system" {
    fn CryptProtectData(
        data_in: *const DataBlob,
        data_descr: *const u16,
        optional_entropy: *const DataBlob,
        reserved: *mut c_void,
        prompt: *const c_void,
        flags: u32,
        data_out: *mut DataBlob,
    ) -> BOOL;
    fn CryptUnprotectData(
        data_in: *const DataBlob,
        data_descr: *mut *mut u16,
        optional_entropy: *const DataBlob,
        reserved: *mut c_void,
        prompt: *const c_void,
        flags: u32,
        data_out: *mut DataBlob,
    ) -> BOOL;
}

#[link(name = "winspool")]
extern "system" {
    fn OpenPrinterW(name: *const u16, printer: *mut HANDLE, defaults: *const c_void) -> BOOL;
    fn ClosePrinter(printer: HANDLE) -> BOOL;
    fn StartDocPrinterW(printer: HANDLE, level: u32, doc_info: *const DocInfo1W) -> u32;
    fn EndDocPrinter(printer: HANDLE) -> BOOL;
    fn StartPagePrinter(printer: HANDLE) -> BOOL;
    fn EndPagePrinter(printer: HANDLE) -> BOOL;
    fn WritePrinter(printer: HANDLE, buf: *const c_void, count: u32, written: *mut u32) -> BOOL;
    fn EnumPrintersW(
        flags: u32,
        name: *const u16,
        level: u32,
        buf: *mut u8,
        cb_buf: u32,
        needed: *mut u32,
        returned: *mut u32,
    ) -> BOOL;
}

#[link(name = "advapi32")]
extern "system" {
    fn RegGetValueW(
        hkey: HANDLE,
        sub_key: *const u16,
        value: *const u16,
        flags: u32,
        ty: *mut u32,
        data: *mut c_void,
        cb_data: *mut u32,
    ) -> i32;
}

#[link(name = "shell32")]
extern "system" {
    fn ShellExecuteExW(info: *mut ShellExecuteInfoW) -> BOOL;
}

#[link(name = "kernel32")]
extern "system" {
    fn LocalFree(mem: *mut c_void) -> *mut c_void;
    fn GetLastError() -> u32;
    fn FormatMessageW(
        flags: u32,
        source: *const c_void,
        message_id: u32,
        language_id: u32,
        buffer: *mut u16,
        size: u32,
        arguments: *const c_void,
    ) -> u32;
    fn WaitForSingleObject(handle: HANDLE, ms: u32) -> u32;
    fn GetExitCodeProcess(process: HANDLE, code: *mut u32) -> BOOL;
    fn CloseHandle(handle: HANDLE) -> BOOL;
}

const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x1;
const CRYPTPROTECT_LOCAL_MACHINE: u32 = 0x4;
const PRINTER_ENUM_LOCAL: u32 = 0x2;
const PRINTER_ENUM_CONNECTIONS: u32 = 0x4;
const PRINTER_ATTRIBUTE_SHARED: u32 = 0x8;
const PRINTER_ATTRIBUTE_NETWORK: u32 = 0x10;
const ERROR_INSUFFICIENT_BUFFER: u32 = 122;
const ERROR_CANCELLED: u32 = 1223;
const RRF_RT_REG_SZ: u32 = 0x2;
const RRF_RT_REG_DWORD: u32 = 0x10;
const SEE_MASK_NOCLOSEPROCESS: u32 = 0x40;
const SEE_MASK_NOASYNC: u32 = 0x100;
const SEE_MASK_FLAG_NO_UI: u32 = 0x400;
const SW_HIDE: i32 = 0;
const SW_SHOWNORMAL: i32 = 1;
const INFINITE: u32 = 0xFFFF_FFFF;
const FORMAT_MESSAGE_FROM_SYSTEM: u32 = 0x1000;
const FORMAT_MESSAGE_IGNORE_INSERTS: u32 = 0x200;

fn hkey_local_machine() -> HANDLE {
    // ((HKEY)(ULONG_PTR)((LONG)0x80000002)): estendido com sinal em 64 bits.
    (0x8000_0002u32 as i32) as isize as HANDLE
}

fn largo(s: &OsStr) -> Vec<u16> {
    s.encode_wide().chain(std::iter::once(0)).collect()
}

fn largo_str(s: &str) -> Vec<u16> {
    largo(OsStr::new(s))
}

/// Texto de um ponteiro UTF-16 terminado em zero; None se nulo ou vazio.
unsafe fn ler_largo(p: *const u16) -> Option<String> {
    if p.is_null() {
        return None;
    }
    let mut n = 0usize;
    while *p.add(n) != 0 {
        n += 1;
    }
    if n == 0 {
        return None;
    }
    Some(OsString::from_wide(std::slice::from_raw_parts(p, n)).to_string_lossy().into_owned())
}

/// Mensagem do Windows para um código de erro, com o código entre parênteses.
fn descrever(codigo: u32) -> String {
    let mut buf = [0u16; 512];
    let n = unsafe {
        FormatMessageW(
            FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS,
            null(),
            codigo,
            0,
            buf.as_mut_ptr(),
            buf.len() as u32,
            null(),
        )
    };
    let texto = String::from_utf16_lossy(&buf[..n as usize]).trim().to_string();
    if texto.is_empty() {
        format!("codigo {codigo}")
    } else {
        format!("{texto} (codigo {codigo})")
    }
}

// ------------------------------------------------------------------
// DPAPI
// ------------------------------------------------------------------

pub fn dpapi(dados: &[u8], cifrar: bool) -> Result<Vec<u8>, String> {
    let entrada = DataBlob { cb_data: dados.len() as u32, pb_data: dados.as_ptr() as *mut u8 };
    // Entropia vazia e descrição vazia, como o ProtectedData do .NET.
    let entropia = DataBlob { cb_data: 0, pb_data: null_mut() };
    let descricao = largo_str("");
    let mut saida = DataBlob { cb_data: 0, pb_data: null_mut() };
    let ok = unsafe {
        if cifrar {
            CryptProtectData(
                &entrada,
                descricao.as_ptr(),
                &entropia,
                null_mut(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN | CRYPTPROTECT_LOCAL_MACHINE,
                &mut saida,
            )
        } else {
            CryptUnprotectData(&entrada, null_mut(), &entropia, null_mut(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut saida)
        }
    };
    if ok == 0 {
        let codigo = unsafe { GetLastError() };
        let acao = if cifrar { "CryptProtectData" } else { "CryptUnprotectData" };
        return Err(format!("{acao} falhou: {}", descrever(codigo)));
    }
    let r = unsafe { std::slice::from_raw_parts(saida.pb_data, saida.cb_data as usize).to_vec() };
    unsafe { LocalFree(saida.pb_data as *mut c_void) };
    Ok(r)
}

// ------------------------------------------------------------------
// Impressão RAW pelo spooler
// ------------------------------------------------------------------

/// Envia cada arquivo como um documento RAW, na ordem, e avisa cada um na
/// hora. Mesmas mensagens do método pelo PowerShell (raw-print-script.js).
pub fn imprimir(impressora: &OsStr, documento: &OsStr, arquivos: &[&str], avisar: &mut dyn FnMut(String)) {
    let nome = largo(impressora);
    let mut h: HANDLE = null_mut();
    if unsafe { OpenPrinterW(nome.as_ptr(), &mut h, null()) } == 0 {
        let codigo = unsafe { GetLastError() };
        for i in 0..arquivos.len() {
            avisar(format!("ERRO:{i}:Impressora nao encontrada no Windows (codigo {codigo})"));
        }
        return;
    }
    let doc = largo(documento);
    let raw = largo_str("RAW");
    for (i, arquivo) in arquivos.iter().enumerate() {
        let linha = match std::fs::read(arquivo) {
            Ok(dados) => match enviar(h, &doc, &raw, &dados) {
                Ok(n) => format!("OK:{i}:{n}"),
                Err(e) => format!("ERRO:{i}:{e}"),
            },
            Err(e) => format!("ERRO:{i}:nao foi possivel ler o arquivo da etiqueta ({e})"),
        };
        avisar(linha);
    }
    unsafe { ClosePrinter(h) };
}

fn enviar(h: HANDLE, doc: &[u16], raw: &[u16], dados: &[u8]) -> Result<u32, String> {
    let info = DocInfo1W { doc_name: doc.as_ptr(), output_file: null(), datatype: raw.as_ptr() };
    unsafe {
        if StartDocPrinterW(h, 1, &info) == 0 {
            return Err(format!("StartDocPrinter falhou (codigo {})", GetLastError()));
        }
        let r = (|| {
            if StartPagePrinter(h) == 0 {
                return Err(format!("StartPagePrinter falhou (codigo {})", GetLastError()));
            }
            let mut total: u32 = 0;
            let mut ok = true;
            let mut codigo = 0;
            while (total as usize) < dados.len() {
                let mut escritos: u32 = 0;
                let resto = &dados[total as usize..];
                if WritePrinter(h, resto.as_ptr() as *const c_void, resto.len() as u32, &mut escritos) == 0 {
                    ok = false;
                    codigo = GetLastError();
                    break;
                }
                if escritos == 0 {
                    break;
                }
                total += escritos;
            }
            EndPagePrinter(h);
            if !ok {
                return Err(format!("WritePrinter falhou (codigo {codigo})"));
            }
            if total as usize != dados.len() {
                return Err(format!("Enviados {} de {} bytes", total, dados.len()));
            }
            Ok(total)
        })();
        EndDocPrinter(h);
        r
    }
}

// ------------------------------------------------------------------
// Lista de impressoras (o que o Get-Printer + Get-PrinterPort davam)
// ------------------------------------------------------------------

pub fn listar_impressoras() -> Result<Vec<Impressora>, String> {
    let flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;
    let mut necessario: u32 = 0;
    let mut quantos: u32 = 0;
    unsafe {
        EnumPrintersW(flags, null(), 2, null_mut(), 0, &mut necessario, &mut quantos);
    }
    if necessario == 0 {
        let codigo = unsafe { GetLastError() };
        if codigo == ERROR_INSUFFICIENT_BUFFER || codigo == 0 {
            return Ok(Vec::new());
        }
        return Err(format!("EnumPrinters falhou: {}", descrever(codigo)));
    }
    // Buffer alinhado a 8 bytes (u64), porque a estrutura tem ponteiros.
    let mut buf: Vec<u64> = vec![0; (necessario as usize).div_ceil(8)];
    let ok = unsafe {
        EnumPrintersW(flags, null(), 2, buf.as_mut_ptr() as *mut u8, necessario, &mut necessario, &mut quantos)
    };
    if ok == 0 {
        let codigo = unsafe { GetLastError() };
        return Err(format!("EnumPrinters falhou: {}", descrever(codigo)));
    }
    let itens = buf.as_ptr() as *const PrinterInfo2W;
    let mut lista = Vec::with_capacity(quantos as usize);
    for i in 0..quantos as usize {
        let p = unsafe { &*itens.add(i) };
        let nome = match unsafe { ler_largo(p.printer_name) } {
            Some(n) => n,
            None => continue,
        };
        let porta = unsafe { ler_largo(p.port_name) };
        let conexao = nome.starts_with("\\\\") || p.attributes & PRINTER_ATTRIBUTE_NETWORK != 0;
        let (host, numero) = porta.as_deref().map(porta_tcp).unwrap_or((None, None));
        lista.push(Impressora {
            nome,
            driver: unsafe { ler_largo(p.driver_name) },
            porta,
            tipo: if conexao { "Connection" } else { "Local" },
            compartilhada: p.attributes & PRINTER_ATTRIBUTE_SHARED != 0,
            nome_compartilhamento: unsafe { ler_largo(p.share_name) },
            status: json::status(p.status),
            host_porta: host,
            numero_porta: numero,
        });
    }
    Ok(lista)
}

/// Endereço e porta de uma "Porta TCP/IP padrão" (onde o Get-PrinterPort lia).
fn porta_tcp(porta: &str) -> (Option<String>, Option<u32>) {
    let chave = largo_str(&format!(
        "SYSTEM\\CurrentControlSet\\Control\\Print\\Monitors\\Standard TCP/IP Port\\Ports\\{porta}"
    ));
    let host = ler_reg_sz(&chave, "HostName").or_else(|| ler_reg_sz(&chave, "IPAddress"));
    let numero = ler_reg_dword(&chave, "PortNumber");
    (host, numero.filter(|n| *n > 0 && *n < 65536))
}


fn ler_reg_sz(chave: &[u16], valor: &str) -> Option<String> {
    let nome = largo_str(valor);
    let mut tamanho: u32 = 0;
    let r = unsafe {
        RegGetValueW(hkey_local_machine(), chave.as_ptr(), nome.as_ptr(), RRF_RT_REG_SZ, null_mut(), null_mut(), &mut tamanho)
    };
    if r != 0 || tamanho < 2 {
        return None;
    }
    let mut buf = vec![0u16; (tamanho as usize).div_ceil(2) + 1];
    let r = unsafe {
        RegGetValueW(
            hkey_local_machine(),
            chave.as_ptr(),
            nome.as_ptr(),
            RRF_RT_REG_SZ,
            null_mut(),
            buf.as_mut_ptr() as *mut c_void,
            &mut tamanho,
        )
    };
    if r != 0 {
        return None;
    }
    unsafe { ler_largo(buf.as_ptr()) }.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn ler_reg_dword(chave: &[u16], valor: &str) -> Option<u32> {
    let nome = largo_str(valor);
    let mut v: u32 = 0;
    let mut tamanho: u32 = 4;
    let r = unsafe {
        RegGetValueW(
            hkey_local_machine(),
            chave.as_ptr(),
            nome.as_ptr(),
            RRF_RT_REG_DWORD,
            null_mut(),
            &mut v as *mut u32 as *mut c_void,
            &mut tamanho,
        )
    };
    if r == 0 { Some(v) } else { None }
}

// ------------------------------------------------------------------
// Elevação (UAC)
// ------------------------------------------------------------------

pub fn elevar(exe: &OsStr, parametros: &OsStr, pasta: Option<&OsStr>, esperar: bool) -> String {
    let verbo = largo_str("runas");
    let arquivo = largo(exe);
    let params = largo(parametros);
    let dir = pasta.map(largo);
    let mut info = ShellExecuteInfoW {
        cb_size: std::mem::size_of::<ShellExecuteInfoW>() as u32,
        f_mask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI,
        hwnd: null_mut(),
        lp_verb: verbo.as_ptr(),
        lp_file: arquivo.as_ptr(),
        lp_parameters: if parametros.is_empty() { null() } else { params.as_ptr() },
        lp_directory: dir.as_ref().map(|d| d.as_ptr()).unwrap_or(null()),
        n_show: if esperar { SW_HIDE } else { SW_SHOWNORMAL },
        h_inst_app: null_mut(),
        lp_id_list: null_mut(),
        lp_class: null(),
        hkey_class: null_mut(),
        dw_hot_key: 0,
        h_icon_or_monitor: null_mut(),
        h_process: null_mut(),
    };
    if unsafe { ShellExecuteExW(&mut info) } == 0 {
        let codigo = unsafe { GetLastError() };
        if codigo == ERROR_CANCELLED {
            return "CANCELADO".into();
        }
        return format!("ERRO:{}", descrever(codigo));
    }
    if info.h_process.is_null() {
        return "SAIDA:0".into();
    }
    if !esperar {
        unsafe { CloseHandle(info.h_process) };
        return "SAIDA:0".into();
    }
    let mut codigo: u32 = 0;
    unsafe {
        WaitForSingleObject(info.h_process, INFINITE);
        GetExitCodeProcess(info.h_process, &mut codigo);
        CloseHandle(info.h_process);
    }
    format!("SAIDA:{}", codigo as i32)
}
