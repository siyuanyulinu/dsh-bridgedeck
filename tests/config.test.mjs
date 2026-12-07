import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  ConfigError,
  RESERVED_PORTS,
  createCwdResolver,
  ensureRuntimeDirs,
  isInsidePath,
  resolveConfig,
  resolveDataDir,
  resolveRuntimeConfig,
} from '../src/config.js'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-config-'))
const home = path.join(root, 'home')
fs.mkdirSync(home, { recursive: true })

test('未指定 dataDir：落在工作区上一级的 dsh-bridgedeck/', () => {
  const workspace = path.join(root, 'work', 'proj')
  fs.mkdirSync(workspace, { recursive: true })
  const cfg = resolveConfig({}, { cwd: workspace, homeDir: home })
  assert.equal(cfg.dataDir, path.join(root, 'work', 'dsh-bridgedeck'))
  assert.equal(cfg.sandboxDir, path.join(cfg.dataDir, 'sandbox'))
  // 数据目录不在工作区里 —— 不会污染仓库
  assert.equal(isInsidePath(workspace, cfg.dataDir), false)
})

test('上一级不可写：回退 ~/.dsh-bridgedeck/', () => {
  const workspace = path.join(root, 'noread', 'proj')
  fs.mkdirSync(workspace, { recursive: true })
  const dir = resolveDataDir({ cwd: workspace, homeDir: home, isWritable: () => false })
  assert.equal(dir, path.join(home, '.dsh-bridgedeck'))
})

test('显式 dataDir 优先于默认推断', () => {
  const workspace = path.join(root, 'work2', 'proj')
  fs.mkdirSync(workspace, { recursive: true })
  const explicit = path.join(root, 'custom-data')
  const cfg = resolveConfig({ dataDir: explicit }, { cwd: workspace, homeDir: home })
  assert.equal(cfg.dataDir, explicit)
})

test('host 必须是回环地址', () => {
  assert.throws(() => resolveConfig({ host: '0.0.0.0' }, { homeDir: home }), ConfigError)
  assert.throws(() => resolveConfig({ host: '192.168.1.10' }, { homeDir: home }), ConfigError)
  assert.equal(resolveConfig({ host: '::1' }, { homeDir: home }).host, '::1')
})

test('保留端口一律拒绝启动', () => {
  for (const port of Object.keys(RESERVED_PORTS)) {
    assert.throws(() => resolveConfig({ port: Number(port) }, { homeDir: home }), ConfigError)
  }
  assert.equal(resolveConfig({ port: 51688 }, { homeDir: home }).port, 51688)
})

test('token 太短直接拒绝；空 token 表示自动生成', () => {
  assert.throws(() => resolveConfig({ token: 'short' }, { homeDir: home }), ConfigError)
  assert.equal(resolveConfig({ token: '' }, { homeDir: home }).token, '')
})

test('sandboxDir 必须位于 dataDir 之内', () => {
  const dataDir = path.join(root, 'data-inside')
  assert.throws(
    () => resolveConfig({ dataDir, sandboxDir: path.join(root, 'elsewhere') }, { homeDir: home }),
    ConfigError,
  )
})

test('targetCwdAllowlist 只收绝对路径，相对路径被拒绝', () => {
  const ok = path.join(root, 'proj')
  assert.throws(() => resolveConfig({ targetCwdAllowlist: ['relative/dir'] }, { homeDir: home }), ConfigError)
  const cfg = resolveConfig({ targetCwdAllowlist: [ok, ok] }, { homeDir: home })
  assert.deepEqual(cfg.targetCwdAllowlist, [ok])
})

test('cwd 解析：不传走沙箱；沙箱内放行；外部拒绝；白名单放行', () => {
  const dataDir = path.join(root, 'data-cwd')
  const allowDir = path.join(root, 'allow-proj')
  fs.mkdirSync(path.join(dataDir, 'sandbox', 'sub'), { recursive: true })
  fs.mkdirSync(allowDir, { recursive: true })
  const cfg = resolveConfig({ dataDir, targetCwdAllowlist: [allowDir] }, { homeDir: home })
  const resolve = createCwdResolver(cfg)

  assert.deepEqual(resolve(undefined), { cwd: cfg.sandboxDir })
  assert.deepEqual(resolve(path.join(cfg.sandboxDir, 'sub')), { cwd: path.join(cfg.sandboxDir, 'sub') })
  assert.equal(resolve(allowDir).cwd, allowDir)

  const denied = resolve(path.join(root, 'not-allowed'))
  assert.equal(denied.code, 'BRIDGEDECK_CWD_DENIED')

  const relative = resolve('some/relative')
  assert.equal(relative.code, 'BRIDGEDECK_CWD_INVALID')

  const missing = resolve(path.join(allowDir, 'nope'))
  assert.equal(missing.code, 'BRIDGEDECK_CWD_NOT_FOUND')
})

test('defaultModel：空=继承；非空必须 provider/model；settings 可覆盖', () => {
  assert.equal(resolveConfig({}, { homeDir: home }).defaultModel, '')
  assert.equal(resolveConfig({ defaultModel: 'opencode-go/deepseek-v4.1-flash' }, { homeDir: home }).defaultModel, 'opencode-go/deepseek-v4.1-flash')
  assert.throws(() => resolveConfig({ defaultModel: 'no-slash' }, { homeDir: home }), ConfigError)

  const dataDir = path.join(root, 'data-model')
  fs.mkdirSync(dataDir, { recursive: true })
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ defaultModel: 'deepseek/deepseek-chat' }), 'utf8')
  const cfg = resolveRuntimeConfig({ dataDir }, { homeDir: home })
  assert.equal(cfg.defaultModel, 'deepseek/deepseek-chat')
})

test('ensureRuntimeDirs：建目录、首次生成 token 并复用', () => {
  const dataDir = path.join(root, 'data-token')
  const cfg = resolveConfig({ dataDir }, { homeDir: home })
  const first = ensureRuntimeDirs(cfg)
  assert.equal(first.token.length, 48)
  assert.equal(first.tokenGenerated, true)
  assert.equal(fs.readFileSync(first.tokenFile, 'utf8').trim(), first.token)
  assert.ok(fs.statSync(cfg.sandboxDir).isDirectory())

  const second = ensureRuntimeDirs(cfg)
  assert.equal(second.token, first.token)
  assert.equal(second.tokenGenerated, false)
})

test('显式 token 不会被文件覆盖', () => {
  const dataDir = path.join(root, 'data-token2')
  const cfg = resolveConfig({ dataDir, token: 'x'.repeat(24) }, { homeDir: home })
  const out = ensureRuntimeDirs(cfg)
  assert.equal(out.token, 'x'.repeat(24))
  assert.equal(out.tokenGenerated, false)
})
