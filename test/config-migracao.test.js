const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const fs = require('fs');

const dados = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-dados-'));
process.env.LT_DATA_DIR = dados;

const store = require('../src/config-store');
const { migrarSeNecessario, _extrairCaminhoDoRegistro } = require('../src/migracao');

const CREDENCIAIS = {
  SUPABASE_URL: 'https://exemplo.supabase.co',
  SUPABASE_ANON_KEY: 'anon',
  AGENT_ID: '11111111-2222-3333-4444-555555555555',
  AGENT_EMAIL: 'agente@exemplo.com',
  AGENT_PASSWORD: 'senha com acentuação ç',
};

test.beforeEach(() => {
  store.removerConfig();
});

test('grava e lê a configuração na pasta de dados', () => {
  const r = store.salvarConfig({ ...CREDENCIAIS, AGENT_NOME: 'Expedição' });
  assert.strictEqual(r.success, true);
  assert.strictEqual(r.path, path.join(dados, 'config.encrypted'));
  assert.doesNotMatch(fs.readFileSync(r.path, 'utf8'), /senha/);
  const lido = store.carregarConfig();
  assert.strictEqual(lido.success, true);
  assert.strictEqual(lido.config.AGENT_PASSWORD, CREDENCIAIS.AGENT_PASSWORD);
  assert.strictEqual(lido.config.AGENT_NOME, 'Expedição');
  // Nenhum temporário sobrando
  assert.deepStrictEqual(fs.readdirSync(dados).filter((f) => f.endsWith('.tmp')), []);
});

test('migra da 1.0.0: lê o .env, grava criptografado e apaga o .env', () => {
  const antiga = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-100-'));
  const env = Object.entries({ ...CREDENCIAIS, POLLING_INTERVAL_MS: '3000', OUTRA: 'x' })
    .map(([k, v]) => `${k}="${v}"`).join('\n');
  fs.writeFileSync(path.join(antiga, '.env'), env);

  const r = migrarSeNecessario({ pastaOrigem: antiga });
  assert.strictEqual(r.migrado, true);
  assert.strictEqual(r.origem, '.env');
  assert.strictEqual(r.envApagado, true);
  assert.strictEqual(fs.existsSync(path.join(antiga, '.env')), false);

  const lido = store.carregarConfig();
  assert.strictEqual(lido.config.AGENT_ID, CREDENCIAIS.AGENT_ID);
  assert.strictEqual(lido.config.POLLING_INTERVAL_MS, '3000');
  assert.strictEqual(lido.config.OUTRA, undefined);
  assert.strictEqual(lido.config.MIGRADO_DE, path.resolve(antiga));
});

test('migra da 1.1.0: lê o config.encrypted antigo e o renomeia', () => {
  const antiga = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-110-'));
  fs.writeFileSync(path.join(antiga, 'config.encrypted'), store._ofuscar(JSON.stringify(CREDENCIAIS)));

  const r = migrarSeNecessario({ pastaOrigem: antiga });
  assert.strictEqual(r.migrado, true);
  assert.strictEqual(r.origem, 'config.encrypted');
  assert.strictEqual(r.antigoRenomeado, true);
  assert.strictEqual(fs.existsSync(path.join(antiga, 'config.encrypted.migrado-1.2.0')), true);
  assert.strictEqual(store.carregarConfig().config.AGENT_EMAIL, CREDENCIAIS.AGENT_EMAIL);

  // Depois de um reset, a configuração antiga não volta sozinha
  store.removerConfig();
  assert.strictEqual(migrarSeNecessario({ pastaOrigem: antiga }).motivo, 'nada_encontrado');
});

test('não migra .env incompleto e não mexe nele', () => {
  const antiga = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-inc-'));
  fs.writeFileSync(path.join(antiga, '.env'), 'SUPABASE_URL=x\n');
  assert.strictEqual(migrarSeNecessario({ pastaOrigem: antiga }).motivo, 'nada_encontrado');
  assert.strictEqual(fs.existsSync(path.join(antiga, '.env')), true);
});

test('não migra quando já existe configuração', () => {
  store.salvarConfig(CREDENCIAIS);
  assert.strictEqual(migrarSeNecessario({ pastaOrigem: os.tmpdir() }).motivo, 'ja_configurado');
});

test('em desenvolvimento, sem pasta indicada, não procura .env do projeto', () => {
  assert.strictEqual(migrarSeNecessario().motivo, 'nada_encontrado');
});

test('lê o caminho do executável no registro do serviço', () => {
  const saida = `
HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Services\\LogiTrackPrintAgent\\Parameters
    Application    REG_EXPAND_SZ    C:\\LogiTrack Agent\\LogiTrackPrintAgent.exe
`;
  assert.strictEqual(_extrairCaminhoDoRegistro(saida, 'Application'), 'C:\\LogiTrack Agent\\LogiTrackPrintAgent.exe');
  const comAspas = '    ImagePath    REG_EXPAND_SZ    "C:\\Program Files\\x\\agent.exe" --flag\n';
  assert.strictEqual(_extrairCaminhoDoRegistro(comAspas, 'ImagePath'), 'C:\\Program Files\\x\\agent.exe');
});
