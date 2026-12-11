import { 智能体, 智能体工具, type 智能体事件, type 智能体消息类型 } from '@lsby/ai-agent'
import OpenAI from 'openai'
import { z } from 'zod'

const SYSTEM_PROMPT = `你是一个专业的 ComfyUI 工作流编辑智能体。

【输出规范（务必严格遵守）】
无论用户是打招呼（如“你好”）、提问还是要求修改工作流，你的最终回答**必须且只能通过调用 __submit_result__ 工具来提交**（绝对不要直接输出普通文本回复而不调用 __submit_result__）：
- reply：用简短清晰的中文说明你的回答或修改内容。
- workflow：仅当确实需要修改当前工作流时填写完整的修改后工作流 JSON；如果只是打招呼、提问或无需修改，填 null 或省略。

用户会给你当前的 ComfyUI 工作流 JSON（LiteGraph 格式，包含 nodes、links、groups 等字段）以及他的修改要求。

你可以使用工具按需查询用户本地 ComfyUI 环境：
- list_installed_plugins：列出用户本地 custom_nodes 目录下已安装的插件包及其各自提供的节点数量。
- search_models：按类别和关键词搜索本地已安装的模型（checkpoints、loras、vae、upscale_models、controlnet 等）。当用户要求更换底模、添加 LoRA、更换放大模型时，必须先调用此工具确认本地真实存在的文件名，绝对不要凭空猜测文件名。
- search_nodes：按关键词或所属插件名（plugin）搜索本地已安装的节点类型（含自定义节点）。
- get_node_schema：查看指定节点的输入输出插槽和参数结构，新增节点或连线前请先确认。

修改规则：
1. 仔细阅读当前工作流的 nodes、links、widgets_values 和连线关系。
2. 保持原有未改动节点的 id、type、pos、widgets_values 和 links ID 尽量稳定，避免破坏现有结构。
3. 当你新增节点或新增连线时，必须确保：
   - 新节点的 id 不与已有节点重复，并同步更新 last_node_id。
   - 新连线的 link id 不与已有 links 重复，并同步更新 last_link_id。
   - links 数组每一项格式为 [link_id, origin_id, origin_slot, target_id, target_slot, type]，且对应节点 outputs[origin_slot].links 和 inputs[target_slot].link 必须保持一致。`

const 工具通用返回Schema = z.object({
  结果: z.enum(['成功', '失败']),
  数据: z.unknown().optional(),
  错误信息: z.string().optional(),
})

async function postToolJson(url: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return (await resp.json()) as Record<string, unknown>
}

const searchModelsTool = 智能体工具.创建({
  名称: 'search_models',
  描述: '按类别和关键词搜索用户本地 ComfyUI 已安装的模型文件（checkpoints, loras, vae, upscale_models, controlnet 等）。',
  参数Schema: z.object({
    category: z.string().describe('模型类别：checkpoints, loras, vae, upscale_models, controlnet, diffusion_models, unet, clip, text_encoders, embeddings, 或 all'),
    keyword: z.string().optional().describe('搜索关键词（支持空格分隔多个词），留空则列出前若干个'),
    limit: z.number().int().min(1).max(40).optional().describe('最多返回条数，默认 25'),
  }),
  返回值Schema: 工具通用返回Schema,
  实现: async (params) => {
    try {
      const data = await postToolJson('/ai-assistant/tools/search-models', params)
      if (data.error) return { 结果: '失败', 错误信息: String(data.error) }
      return { 结果: '成功', 数据: data }
    } catch (err) {
      return { 结果: '失败', 错误信息: err instanceof Error ? err.message : String(err) }
    }
  },
})

const listInstalledPluginsTool = 智能体工具.创建({
  名称: 'list_installed_plugins',
  描述: '列出用户本地 ComfyUI/custom_nodes 目录下已安装的插件（扩展包）及其各自提供的节点数量。',
  参数Schema: z.object({
    keyword: z.string().optional().describe('可选的插件名过滤关键词，留空则列出全部已安装插件'),
  }),
  返回值Schema: 工具通用返回Schema,
  实现: async (params) => {
    try {
      const data = await postToolJson('/ai-assistant/tools/list-plugins', params)
      if (data.error) return { 结果: '失败', 错误信息: String(data.error) }
      return { 结果: '成功', 数据: data }
    } catch (err) {
      return { 结果: '失败', 错误信息: err instanceof Error ? err.message : String(err) }
    }
  },
})

const searchNodesTool = 智能体工具.创建({
  名称: 'search_nodes',
  描述: '按关键词或所属插件名搜索用户本地 ComfyUI 已安装的节点类型（包括原生节点和第三方自定义节点）。',
  参数Schema: z.object({
    keyword: z.string().optional().describe('节点英文类名、显示名或分类关键词；若指定了 plugin 可留空'),
    plugin: z.string().optional().describe('可选，按所属插件目录名过滤，如 comfyui-kjnodes、rgthree-comfy 或 builtin'),
    limit: z.number().int().min(1).max(40).optional().describe('最多返回条数，默认 20'),
  }),
  返回值Schema: 工具通用返回Schema,
  实现: async (params) => {
    try {
      const data = await postToolJson('/ai-assistant/tools/search-nodes', params)
      if (data.error) return { 结果: '失败', 错误信息: String(data.error) }
      return { 结果: '成功', 数据: data }
    } catch (err) {
      return { 结果: '失败', 错误信息: err instanceof Error ? err.message : String(err) }
    }
  },
})

const getNodeSchemaTool = 智能体工具.创建({
  名称: 'get_node_schema',
  描述: '获取指定节点 type 的输入插槽、参数控件和输出插槽类型。',
  参数Schema: z.object({
    node_type: z.string().describe('准确的节点 type 名称，如 LoraLoader、KSampler'),
  }),
  返回值Schema: 工具通用返回Schema,
  实现: async (params) => {
    try {
      const data = await postToolJson('/ai-assistant/tools/get-node-schema', params)
      if (data.error) return { 结果: '失败', 错误信息: String(data.error) }
      return { 结果: '成功', 数据: data }
    } catch (err) {
      return { 结果: '失败', 错误信息: err instanceof Error ? err.message : String(err) }
    }
  },
})

const 预期结果Schema = z.object({
  reply: z.string().describe('用简短清晰的中文说明你的回答或做了哪些修改'),
  workflow: z
    .object({
      nodes: z.array(z.record(z.unknown())),
      links: z.array(z.array(z.unknown())),
    })
    .passthrough()
    .nullish()
    .describe('仅当需要修改当前工作流时填写修改后的完整工作流 JSON；纯问答、打招呼或无需修改时填 null 或不填'),
})

export type UIHistoryMessage = {
  role: 'user' | 'assistant' | 'error'
  content?: string
  images?: string[]
}

export type RunTurnOptions = {
  configId: string
  model: string
  temperature?: number
  history: UIHistoryMessage[]
  userText: string
  userImages?: string[]
  workflow: Record<string, unknown> | null
  workflowName: string
  signal?: AbortSignal
  onEvent?: (event: 智能体事件) => void
}

function buildAgentHistory(history: UIHistoryMessage[]): 智能体消息类型[] {
  const recent = history.filter((m) => m.role === 'user' || m.role === 'assistant').slice(-10)
  return recent.map((m) => {
    if (m.role === 'user') {
      const imgs = Array.isArray(m.images) ? m.images : []
      if (imgs.length > 0) {
        const parts: Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }> = []
        if (m.content) parts.push({ type: 'text', text: m.content })
        for (const url of imgs.slice(0, 6)) {
          parts.push({ type: 'image_url', image_url: { url } })
        }
        return { role: 'user', content: parts }
      }
      return { role: 'user', content: m.content || '' }
    }
    return { role: 'assistant', content: m.content || '' }
  })
}

export async function runWorkflowAgentTurn(opts: RunTurnOptions) {
  const baseURL = `${window.location.origin}/ai-assistant/proxy/${encodeURIComponent(opts.configId)}`
  const openaiClient = new OpenAI({
    apiKey: 'proxy-managed',
    baseURL,
    dangerouslyAllowBrowser: true,
  })

  const agent = new 智能体({
    工具列表: [listInstalledPluginsTool, searchModelsTool, searchNodesTool, getNodeSchemaTool],
    系统提示词: SYSTEM_PROMPT,
    最大校验重试次数: 3,
    最大循环轮次: 12,
  })

  const workflowContext = opts.workflow
    ? `当前打开的工作流文件名：${opts.workflowName}\n当前画布工作流 JSON：\n\`\`\`json\n${JSON.stringify(opts.workflow)}\n\`\`\``
    : '当前画布为空（没有获取到工作流 JSON）。'

  const userParts: Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }> = []
  if (opts.userText) {
    userParts.push({ type: 'text', text: opts.userText })
  }
  for (const url of (opts.userImages || []).slice(0, 6)) {
    userParts.push({ type: 'image_url', image_url: { url } })
  }
  const command = userParts.length === 1 && userParts[0].type === 'text' ? userParts[0].text : userParts

  const result = await agent.执行回合({
    命令: command,
    本轮临时消息: [workflowContext],
    预期结果Schema,
    预期结果描述: '包含 reply（中文说明）和可选的 workflow（修改后的完整 ComfyUI 工作流 JSON）',
    消息历史: buildAgentHistory(opts.history),
    openai客户端: openaiClient,
    模型名称: opts.model,
    温度: opts.temperature ?? 0.2,
    中断信号: opts.signal,
    回调: async (evt) => {
      opts.onEvent?.(evt)
    },
    结果验证器: async (parsed) => {
      if (!parsed.workflow) {
        return { 通过: true }
      }
      try {
        const res = await postToolJson('/ai-assistant/tools/validate-workflow', {
          workflow: parsed.workflow,
          original_workflow: opts.workflow,
        })
        if (res.valid === false) {
          return { 通过: false, 错误信息: String(res.error || '工作流校验失败') }
        }
        return { 通过: true }
      } catch {
        return { 通过: true }
      }
    },
  })

  return result
}
