/**
 * Script que envia bytes RAW (ZPL, EPL, TSPL) para uma impressora do
 * Windows pela API do spooler (winspool.drv).
 *
 * Fica dentro do código, e não num arquivo .ps1: dentro do executável os
 * arquivos ficam num disco virtual que o powershell.exe não consegue abrir.
 * Vai por -EncodedCommand (src/powershell.js). Nome da impressora, arquivo
 * e nome do documento chegam por variável de ambiente, nunca no texto.
 *
 * Saída: uma linha "OK:<bytes>" ou "ERRO:<motivo>" (sem acentos, para não
 * depender da página de código do console).
 */

// Acesso ao spooler (winspool.drv), compilado uma vez por processo do PowerShell.
const TIPO_RAW = String.raw`Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public class LtRawPrinter
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct DOCINFOW
    {
        [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
        [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
        [MarshalAs(UnmanagedType.LPWStr)] public string pDatatype;
    }

    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool OpenPrinter(string pPrinterName, out IntPtr hPrinter, IntPtr pDefault);
    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern int StartDocPrinter(IntPtr hPrinter, int level, ref DOCINFOW pDocInfo);
    [DllImport("winspool.drv", SetLastError = true)]
    public static extern bool StartPagePrinter(IntPtr hPrinter);
    [DllImport("winspool.drv", SetLastError = true)]
    public static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, int dwCount, out int dwWritten);
    [DllImport("winspool.drv", SetLastError = true)]
    public static extern bool EndPagePrinter(IntPtr hPrinter);
    [DllImport("winspool.drv", SetLastError = true)]
    public static extern bool EndDocPrinter(IntPtr hPrinter);
    [DllImport("winspool.drv", SetLastError = true)]
    public static extern bool ClosePrinter(IntPtr hPrinter);

    public static string Enviar(string impressora, byte[] dados, string documento)
    {
        IntPtr h;
        if (!OpenPrinter(impressora, out h, IntPtr.Zero))
            return "ERRO:Impressora nao encontrada no Windows (codigo " + Marshal.GetLastWin32Error() + ")";
        try
        {
            DOCINFOW di = new DOCINFOW();
            di.pDocName = documento;
            di.pOutputFile = null;
            di.pDatatype = "RAW";
            if (StartDocPrinter(h, 1, ref di) == 0)
                return "ERRO:StartDocPrinter falhou (codigo " + Marshal.GetLastWin32Error() + ")";
            try
            {
                if (!StartPagePrinter(h))
                    return "ERRO:StartPagePrinter falhou (codigo " + Marshal.GetLastWin32Error() + ")";
                IntPtr p = Marshal.AllocCoTaskMem(dados.Length);
                int escritos = 0;
                bool ok;
                try
                {
                    Marshal.Copy(dados, 0, p, dados.Length);
                    ok = WritePrinter(h, p, dados.Length, out escritos);
                }
                finally { Marshal.FreeCoTaskMem(p); }
                EndPagePrinter(h);
                if (!ok)
                    return "ERRO:WritePrinter falhou (codigo " + Marshal.GetLastWin32Error() + ")";
                if (escritos != dados.Length)
                    return "ERRO:Enviados " + escritos + " de " + dados.Length + " bytes";
                return "OK:" + escritos;
            }
            finally { EndDocPrinter(h); }
        }
        finally { ClosePrinter(h); }
    }
}
'@`;

const SCRIPT_RAW = String.raw`
$ErrorActionPreference = 'Stop'
try {
` + TIPO_RAW + String.raw`
  $dados = [System.IO.File]::ReadAllBytes($env:LT_ARQUIVO)
  Write-Output ([LtRawPrinter]::Enviar($env:LT_IMPRESSORA, $dados, $env:LT_DOCUMENTO))
} catch {
  Write-Output ('ERRO:' + $_.Exception.Message)
}
`;

/**
 * Lote: um PowerShell para a leva inteira de uma impressora. Compila o acesso
 * ao spooler uma vez e envia cada arquivo como um documento separado, na
 * ordem da lista ($env:LT_LISTA, um caminho por linha). Para cada arquivo
 * escreve na hora uma linha "OK:<indice>:<bytes>" ou "ERRO:<indice>:<motivo>",
 * para o agente avisar o WMS sem esperar o fim da leva.
 */
const SCRIPT_RAW_LOTE = String.raw`
$ErrorActionPreference = 'Stop'
try {
` + TIPO_RAW + String.raw`
} catch {
  [Console]::Out.WriteLine('FALHA:' + ($_.Exception.Message -replace '[\r\n]+', ' '))
  [Console]::Out.Flush()
  exit 1
}
$arquivos = [System.IO.File]::ReadAllLines($env:LT_LISTA, [System.Text.Encoding]::UTF8)
for ($i = 0; $i -lt $arquivos.Length; $i++) {
  try {
    $dados = [System.IO.File]::ReadAllBytes($arquivos[$i])
    $r = [LtRawPrinter]::Enviar($env:LT_IMPRESSORA, $dados, $env:LT_DOCUMENTO)
  } catch {
    $r = 'ERRO:' + $_.Exception.Message
  }
  if ($r.StartsWith('OK:')) {
    [Console]::Out.WriteLine('OK:' + $i + ':' + $r.Substring(3))
  } else {
    [Console]::Out.WriteLine('ERRO:' + $i + ':' + ($r.Substring(5) -replace '[\r\n]+', ' '))
  }
  [Console]::Out.Flush()
}
`;

module.exports = { SCRIPT_RAW, SCRIPT_RAW_LOTE };
