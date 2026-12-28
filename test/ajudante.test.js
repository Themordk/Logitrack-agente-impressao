/**
 * 1.2.2: lt-ajudante.exe primeiro, PowerShell de reserva.
 * Regressão: Windows 10 "Lite" sem powershell.exe — a ativação aceitava a
 * chave e não conseguia gravar a configuração (SAVE_ERROR).
 */
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');

process.env.LT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-ajud-'));
process.env.LOG_LEVEL = 'error';

const estado = {
  disponivel: true,
  sync: [], // chamadas executarSync do ajudante
  syncFalha: null,
  transmitir: [],
  linhasAjudante: [],
  retornoAjudante: { ok: true, stderr: '', erro: null, tempoEsgotado: false },
  executar: [],
  retornoExecutar: { ok: true, stdout: '', erro: null },
  ps: [], // chamadas ao PowerShell
  psSyncErro: null,
  psLinhas: [],
  psRetorno: { ok: true, stderr: '', erro: null, tempoEsgotado: false },
  psExecutar: { ok: true, stdout: 'OK:3', stderr: '', erro: null },
};

function mock(modulo, exports) {
  const c = require.resolve(modulo);
  require.cache[c] = { id: c, filename: c, loaded: true, exports };
}

mock('../src/ajudante', {
  NOME: 'lt-ajudante.exe',
  disponivel: () => estado.disponivel,
  executarSync: (args, op) => {
    estado.sync.push({ args, op });
    if (estado.syncFalha) throw new Error(estado.syncFalha);
    // "cifra" de faz de conta: inverte o base64
    return Buffer.from(Buffer.from(op.entrada, 'base64').reverse()).toString('base64');
  },
  executar: async (args) => { estado.executar.push(args); return estado.retornoExecutar; },
  transmitir: async (args, op) => {
    const lista = args[args.indexOf('--lista') + 1];
    estado.transmitir.push({ args, op, arquivos: fs.readFileSync(lista, 'utf8').split('\r\n').map((f) => fs.readFileSync(f, 'utf8')) });
    for (const l of estado.linhasAjudante) op.aoLinha(l);
    return estado.retornoAjudante;
  },
});

mock('../src/powershell', {
  POWERSHELL_EXE: 'powershell.exe',
  executarSync: (script, op) => {
    estado.ps.push({ tipo: 'sync', op });
    if (estado.psSyncErro) throw estado.psSyncErro;
    return Buffer.from(Buffer.from(op.env.LT_DADOS, 'base64').reverse()).toString('base64');
  },
  executar: async (script, op) => { estado.ps.push({ tipo: 'executar', op }); return estado.psExecutar; },
  transmitir: async (script, op) => {
    estado.ps.push({ tipo: 'transmitir', op });
    for (const l of estado.psLinhas) op.aoLinha(l);
    return estado.psRetorno;
  },
  descreverFalha: (err) => (err && err.code === 'ENOENT' ? 'o PowerShell não existe neste Windows' : (err && err.message) || 'erro'),
});

const plataforma = os.platform;
os.platform = () => 'win32';
const configStore = require('../src/config-store');
const { enviarParaImpressora, enviarLoteParaImpressora } = require('../src/printer');
const { mensagemAtivacao } = require('../src/activation');
test.after(() => { os.platform = plataforma; });

function limpar() {
  Object.assign(estado, {
    disponivel: true, sync: [], syncFalha: null, transmitir: [], linhasAjudante: [],
    retornoAjudante: { ok: true, stderr: '', erro: null, tempoEsgotado: false },
    executar: [], ps: [], psSyncErro: null, psLinhas: [],
    psRetorno: { ok: true, stderr: '', erro: null, tempoEsgotado: false },
    psExecutar: { ok: true, stdout: 'OK:3', stderr: '', erro: null },
  });
}

const impressora = { nome: 'ilha-rec', nome_sistema: 'ilha-rec', tipo_conexao: 'USB' };

test('configuração: cifra e decifra pelo ajudante, sem abrir o PowerShell', () => {
  limpar();
  const r = configStore.salvarConfig({ AGENT_ID: 'a1', SENHA: 'segredo' });
  assert.strictEqual(r.success, true, r.error);
  assert.deepStrictEqual(estado.sync[0].args, ['dpapi-cifrar']);
  assert.ok(!fs.readFileSync(configStore.getConfigPath(), 'utf8').includes('segredo'));
  const lido = configStore.carregarConfig();
  assert.strictEqual(lido.config.SENHA, 'segredo');
  assert.deepStrictEqual(estado.sync[1].args, ['dpapi-decifrar']);
  assert.strictEqual(estado.ps.length, 0);
  assert.ok(estado.sync.every((c) => c.op.timeout >= 30000));
});

test('configuração: ajudante falhou, PowerShell grava (reserva)', () => {
  limpar();
  estado.syncFalha = 'CryptProtectData falhou (codigo 5)';
  const r = configStore.salvarConfig({ AGENT_ID: 'a2' });
  assert.strictEqual(r.success, true);
  assert.strictEqual(estado.ps.length, 1);
});

test('configuração: sem ajudante e sem PowerShell, o erro diz os dois motivos', () => {
  limpar();
  estado.disponivel = false;
  estado.psSyncErro = Object.assign(new Error('spawnSync powershell.exe ENOENT'), { code: 'ENOENT' });
  const r = configStore.salvarConfig({ AGENT_ID: 'a3' });
  assert.strictEqual(r.success, false);
  assert.match(r.error, /lt-ajudante\.exe não encontrado/);
  assert.match(r.error, /PowerShell não existe/);
  assert.strictEqual(estado.ps.length, 1, 'sem PowerShell não adianta tentar de novo');
});

test('configuração: PowerShell existe mas falhou, tenta de novo uma vez', () => {
  limpar();
  estado.disponivel = false;
  estado.psSyncErro = new Error('tempo esgotado');
  configStore.salvarConfig({ AGENT_ID: 'a4' });
  assert.strictEqual(estado.ps.length, 2);
});

test('mensagem de SAVE_ERROR traz o detalhe e não manda abrir como administrador', () => {
  const m = mensagemAtivacao('SAVE_ERROR', 'x', 'PowerShell: o PowerShell não existe neste Windows');
  assert.match(m, /Detalhe: PowerShell/);
  assert.ok(!/administrador/i.test(m));
});

test('etiqueta: imprime pelo ajudante e não abre o PowerShell', async () => {
  limpar();
  estado.linhasAjudante = ['OK:0:17'];
  const r = await enviarParaImpressora(impressora, '^XA^FDteste^FS^XZ');
  assert.strictEqual(r.success, true, r.message);
  assert.match(r.message, /17 bytes/);
  const { args, arquivos } = estado.transmitir[0];
  assert.deepStrictEqual(args.slice(0, 3), ['imprimir', '--impressora', 'ilha-rec']);
  assert.deepStrictEqual(arquivos, ['^XA^FDteste^FS^XZ']);
  assert.strictEqual(estado.ps.length, 0);
});

test('etiqueta: erro do spooler pelo ajudante não repete pelo PowerShell', async () => {
  limpar();
  estado.linhasAjudante = ['ERRO:0:Impressora nao encontrada no Windows (codigo 1801)'];
  estado.retornoAjudante = { ok: true, stderr: '', erro: null, tempoEsgotado: false };
  const r = await enviarParaImpressora(impressora, 'N\nP1\n');
  assert.strictEqual(r.success, false);
  assert.match(r.message, /codigo 1801/);
  assert.strictEqual(estado.ps.length, 0);
});

test('etiqueta: ajudante não abriu, PowerShell imprime', async () => {
  limpar();
  estado.retornoAjudante = { ok: false, stderr: '', erro: 'spawn EPERM', tempoEsgotado: false };
  const r = await enviarParaImpressora(impressora, 'abc');
  assert.strictEqual(r.success, true);
  assert.strictEqual(estado.ps.length, 1);
});

test('etiqueta: sem ajudante e sem PowerShell, a mensagem explica', async () => {
  limpar();
  estado.disponivel = false;
  estado.psExecutar = { ok: false, stdout: '', stderr: '', erro: 'spawn powershell.exe ENOENT', codigoErro: 'ENOENT' };
  const r = await enviarParaImpressora(impressora, 'abc');
  assert.strictEqual(r.success, false);
  assert.match(r.message, /PowerShell não existe neste Windows/);
  assert.match(r.message, /reinstale o agente 1\.2\.2/);
});

test('lote: um ajudante para a leva, resposta por etiqueta', async () => {
  limpar();
  estado.linhasAjudante = ['OK:0:5', 'ERRO:1:WritePrinter falhou (codigo 5)', 'OK:2:5'];
  const respostas = [];
  await enviarLoteParaImpressora(impressora, [{ comando: 'a' }, { comando: 'b' }, { comando: 'c' }],
    (i, r) => respostas.push([i, r.success]));
  assert.strictEqual(estado.transmitir.length, 1);
  assert.deepStrictEqual(estado.transmitir[0].arquivos, ['a', 'b', 'c']);
  assert.deepStrictEqual(respostas.sort(), [[0, true], [1, false], [2, true]]);
  assert.strictEqual(estado.ps.length, 0);
});

test('lote: depois de alguma etiqueta confirmada, nunca reenvia pelo PowerShell', async () => {
  limpar();
  estado.linhasAjudante = ['OK:0:5'];
  estado.retornoAjudante = { ok: false, stderr: '', erro: 'Código de saída 3221225477', tempoEsgotado: false };
  const respostas = [];
  await enviarLoteParaImpressora(impressora, [{ comando: 'a' }, { comando: 'b' }], (i, r) => respostas.push([i, r.success]));
  assert.strictEqual(estado.ps.length, 0);
  assert.deepStrictEqual(respostas.sort(), [[0, true], [1, false]]);
});

test('lote: ajudante não respondeu nada, a leva vai pelo PowerShell', async () => {
  limpar();
  estado.retornoAjudante = { ok: false, stderr: '', erro: 'spawn EACCES', tempoEsgotado: false };
  estado.psLinhas = ['OK:0:1', 'OK:1:1'];
  const respostas = [];
  await enviarLoteParaImpressora(impressora, [{ comando: 'a' }, { comando: 'b' }], (i, r) => respostas.push([i, r.success]));
  assert.strictEqual(estado.ps.length, 1);
  assert.deepStrictEqual(respostas.sort(), [[0, true], [1, true]]);
});
