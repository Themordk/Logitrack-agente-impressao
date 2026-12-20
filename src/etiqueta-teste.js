/**
 * LOGITRACK PRINT AGENT — Etiqueta de teste
 *
 * Gera uma etiqueta simples na linguagem da impressora (ZPL, EPL ou TSPL),
 * usada pelo botão "Imprimir teste" do aplicativo e do WMS.
 * Os textos passam por limpeza: só letras sem acento, números e
 * pontuação simples, para funcionar em qualquer página de código.
 */

function limpar(texto, max = 40) {
  return String(texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9 .:/_-]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function dataHora(quando) {
  const d = quando instanceof Date ? quando : new Date(quando || Date.now());
  const dois = (n) => String(n).padStart(2, '0');
  return `${dois(d.getDate())}/${dois(d.getMonth() + 1)}/${d.getFullYear()} ${dois(d.getHours())}:${dois(d.getMinutes())}`;
}

/**
 * @param {string} linguagem ZPL | EPL | TSPL
 * @param {{ impressora?: string, agente?: string, quando?: Date, larguraMm?: number, alturaMm?: number }} dados
 * @returns {string} comando pronto para enviar à impressora
 */
function gerarEtiquetaTeste(linguagem, dados = {}) {
  const linha1 = 'CORE LogiTrack';
  const linha2 = 'Teste de impressao';
  const linha3 = limpar(dados.impressora) || 'Impressora';
  const linha4 = `${limpar(dados.agente, 24) || 'Agente'} - ${dataHora(dados.quando)}`;

  switch (String(linguagem || 'ZPL').toUpperCase()) {
    case 'EPL':
      return [
        '', 'N',
        `A40,30,0,4,1,1,N,"${linha1}"`,
        `A40,80,0,3,1,1,N,"${linha2}"`,
        `A40,120,0,2,1,1,N,"${linha3}"`,
        `A40,150,0,2,1,1,N,"${linha4}"`,
        'P1', '',
      ].join('\r\n');

    case 'TSPL': {
      const largura = Number(dados.larguraMm) > 0 ? Number(dados.larguraMm) : 100;
      const altura = Number(dados.alturaMm) > 0 ? Number(dados.alturaMm) : 50;
      return [
        `SIZE ${largura} mm,${altura} mm`,
        'GAP 3 mm,0 mm',
        'CLS',
        `TEXT 40,30,"4",0,1,1,"${linha1}"`,
        `TEXT 40,90,"3",0,1,1,"${linha2}"`,
        `TEXT 40,140,"2",0,1,1,"${linha3}"`,
        `TEXT 40,175,"2",0,1,1,"${linha4}"`,
        'PRINT 1,1', '',
      ].join('\r\n');
    }

    case 'ZPL':
    default:
      return [
        '^XA',
        '^CI28',
        `^FO40,30^A0N,44,44^FD${linha1}^FS`,
        `^FO40,90^A0N,32,32^FD${linha2}^FS`,
        `^FO40,140^A0N,26,26^FD${linha3}^FS`,
        `^FO40,180^A0N,26,26^FD${linha4}^FS`,
        '^XZ',
      ].join('\n');
  }
}

module.exports = { gerarEtiquetaTeste, _limpar: limpar };
