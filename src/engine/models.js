// 模型解析：把「派单要用的模型」拆成 provider/model，并在宿主上校验可用性。
//
// 依据（本机 0.2.2-rc.5 实物，见 docs/API-FINDINGS.md §9）：
//   * ctx.agentDefaultModel.currentSelection() -> { provider, model, reasoningEffort? }  （部署默认）
//   * ctx.llm.listProviders() / listModels(id) / resolveModelInfo(id, model)            （可用清单）
//   * agents.create({ agentOptions }) 的 agentOptions 里**没有**默认模型兜底 —— 空对象会
//     导致 step 无法准备（NO_ADAPTER），表现为「turn 3ms 空转、assistantMessages=0」。
//
// 优先级：单次派单 model > 插件配置 defaultModel > DSH 部署默认。
export function parseModelRef(text) {
  if (typeof text !== 'string') return null
  const raw = text.trim()
  if (!raw) return null
  const index = raw.indexOf('/')
  if (index <= 0 || index === raw.length - 1) return null
  return { provider: raw.slice(0, index).trim(), model: raw.slice(index + 1).trim() }
}

export function formatModelRef(selection) {
  if (!selection || !selection.provider || !selection.model) return ''
  return `${selection.provider}/${selection.model}`
}

export class ModelError extends Error {
  constructor(message, code) {
    super(message)
    this.name = 'BridgeDeckModelError'
    this.code = code
  }
}

/** 读部署默认模型（拿不到就返回 null，不抛）。 */
export function defaultSelectionOf(defaults) {
  try {
    const selection = defaults?.currentSelection?.()
    if (selection && selection.provider && selection.model) {
      return {
        provider: selection.provider,
        model: selection.model,
        ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}),
      }
    }
  } catch { /* 服务缺失或异常都按"没有默认"处理 */ }
  return null
}

/**
 * 列宿主可用模型（控制台下拉框与 /api/models 用）。
 * 结构：{ available, default: {provider,model} | null, defaultRef, groups: [{id,name,models:[{id,name}]}] }
 */
export async function listHostModels({ llm, defaults } = {}) {
  const defaultSelection = defaultSelectionOf(defaults)
  const result = {
    available: Boolean(llm && typeof llm.listProviders === 'function'),
    default: defaultSelection,
    defaultRef: formatModelRef(defaultSelection),
    groups: [],
  }
  if (!result.available) return result

  let providers = []
  try {
    providers = llm.listProviders() ?? []
  } catch {
    providers = []
  }
  for (const provider of providers) {
    const id = provider?.id ?? provider?.name ?? String(provider)
    const group = { id, name: provider?.name ?? id, models: [], error: null }
    try {
      const models = (await llm.listModels(id)) ?? []
      group.models = models
        .map((model) => ({ id: model?.id ?? String(model), name: model?.name ?? model?.id ?? String(model) }))
        .filter((model) => Boolean(model.id))
    } catch (error) {
      group.error = String(error?.message ?? error)
    }
    if (group.models.length || group.error) result.groups.push(group)
  }
  result.groups.sort((a, b) => a.id.localeCompare(b.id))
  return result
}

/**
 * 决定本次派单用哪个模型。
 * @param {{requested?:string, configured?:string, defaults?:object, llm?:object, validate?:boolean}} input
 * @returns {Promise<{provider:string, model:string, reasoningEffort?:string, source:string, ref:string}>}
 */
export async function resolveModelSelection({ requested, configured, defaults, llm, validate = true } = {}) {
  const fromRequest = parseModelRef(requested)
  const fromConfig = parseModelRef(configured)
  const wanted = fromRequest ?? fromConfig

  if (!wanted) {
    const inherited = defaultSelectionOf(defaults)
    if (!inherited) {
      throw new ModelError(
        '无法确定模型：派单没有指定 model，插件没有配置 defaultModel，DSH 也没有部署默认模型。'
        + '在 DSH 设置里选一个默认模型，或在派单时传 model 参数（形如 provider/model）。',
        'BRIDGEDECK_NO_MODEL',
      )
    }
    return { ...inherited, source: 'dsh-default', ref: formatModelRef(inherited) }
  }

  if (wanted.model.includes('/')) {
    throw new ModelError(`模型写法不对：${fromRequest ? 'model' : 'defaultModel'} 应为 provider/model，收到 "${wanted.provider}/${wanted.model}"`, 'BRIDGEDECK_MODEL_INVALID')
  }

  if (validate && llm && typeof llm.listModels === 'function') {
    let models = null
    try {
      models = await llm.listModels(wanted.provider)
    } catch (error) {
      throw new ModelError(
        `模型 provider 不可用：${wanted.provider}（${error?.message ?? error}）`,
        'BRIDGEDECK_MODEL_UNAVAILABLE',
      )
    }
    if (Array.isArray(models) && models.length && !models.some((model) => (model?.id ?? model) === wanted.model)) {
      const names = models.map((model) => model?.id ?? model).slice(0, 12).join(', ')
      throw new ModelError(
        `模型不存在：${wanted.provider}/${wanted.model}。该 provider 当前可用：${names}`,
        'BRIDGEDECK_MODEL_UNAVAILABLE',
      )
    }
  }

  return {
    provider: wanted.provider,
    model: wanted.model,
    source: fromRequest ? 'requested' : 'configured',
    ref: formatModelRef(wanted),
  }
}

/** 校验插件配置里的 defaultModel（空串 = 继承 DSH 默认）。 */
export function normalizeDefaultModel(value) {
  if (value === undefined || value === null) return ''
  const raw = String(value).trim()
  if (!raw) return ''
  const parsed = parseModelRef(raw)
  if (!parsed) throw new ModelError(`defaultModel 必须是 provider/model 形式（或留空继承 DSH 默认），收到 "${raw}"`, 'BRIDGEDECK_MODEL_INVALID')
  return `${parsed.provider}/${parsed.model}`
}
