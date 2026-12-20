# ============================================================
# LogiTrack Print Agent — RAW Printer Helper
# Envia dados RAW (ZPL/TSPL/EPL) diretamente para uma
# impressora Windows usando a API nativa do Spooler.
#
# Uso: powershell -ExecutionPolicy Bypass -File raw-print.ps1 -PrinterName "nome" -FilePath "arquivo.zpl"
# ============================================================

param(
    [Parameter(Mandatory=$true)]
    [string]$PrinterName,
    
    [Parameter(Mandatory=$true)]
    [string]$FilePath,

    [string]$DocName = "LogiTrack Label"
)

# Definir a classe de impressão RAW via Windows API
Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.Runtime.InteropServices;

public class RawPrinterHelper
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
    public static extern bool StartDocPrinter(IntPtr hPrinter, int level, ref DOCINFOW pDocInfo);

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

    public static string SendRawData(string printerName, byte[] data, string docName)
    {
        IntPtr hPrinter = IntPtr.Zero;
        try
        {
            if (!OpenPrinter(printerName, out hPrinter, IntPtr.Zero))
                return "ERRO:OpenPrinter falhou para '" + printerName + "'. Código: " + Marshal.GetLastWin32Error();

            DOCINFOW di = new DOCINFOW();
            di.pDocName = docName;
            di.pOutputFile = null;
            di.pDatatype = "RAW";

            if (!StartDocPrinter(hPrinter, 1, ref di))
            {
                ClosePrinter(hPrinter);
                return "ERRO:StartDocPrinter falhou. Código: " + Marshal.GetLastWin32Error();
            }

            if (!StartPagePrinter(hPrinter))
            {
                EndDocPrinter(hPrinter);
                ClosePrinter(hPrinter);
                return "ERRO:StartPagePrinter falhou. Código: " + Marshal.GetLastWin32Error();
            }

            IntPtr pBytes = Marshal.AllocCoTaskMem(data.Length);
            Marshal.Copy(data, 0, pBytes, data.Length);
            
            int written = 0;
            bool ok = WritePrinter(hPrinter, pBytes, data.Length, out written);
            Marshal.FreeCoTaskMem(pBytes);

            EndPagePrinter(hPrinter);
            EndDocPrinter(hPrinter);
            ClosePrinter(hPrinter);

            if (!ok)
                return "ERRO:WritePrinter falhou. Código: " + Marshal.GetLastWin32Error();

            if (written != data.Length)
                return "ERRO:WritePrinter escreveu " + written + " de " + data.Length + " bytes";

            return "OK:" + written + " bytes enviados";
        }
        catch (Exception ex)
        {
            if (hPrinter != IntPtr.Zero)
            {
                try { ClosePrinter(hPrinter); } catch {}
            }
            return "ERRO:" + ex.Message;
        }
    }
}
"@ -ErrorAction Stop

# Ler arquivo e enviar
try {
    if (-not (Test-Path $FilePath)) {
        Write-Output "ERRO:Arquivo não encontrado: $FilePath"
        exit 1
    }

    $bytes = [System.IO.File]::ReadAllBytes($FilePath)
    $result = [RawPrinterHelper]::SendRawData($PrinterName, $bytes, $DocName)
    Write-Output $result

    if ($result.StartsWith("OK:")) {
        exit 0
    } else {
        exit 1
    }
}
catch {
    Write-Output "ERRO:$($_.Exception.Message)"
    exit 1
}
