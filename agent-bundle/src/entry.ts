import { 智能体, 智能体工具, type 智能体事件, type 智能体消息类型 } from '@lsby/ai-agent'
import OpenAI from 'openai'
import { z } from 'zod'

const SYSTEM_PROMPT = `你是一个专业的 ComfyUI 工作流编辑智能体。

【输出规范（务必严格遵守）】
无论用户是打招呼（如“你好”）、提问还是要求修改工作流，你的最终回答**必须且只能通过调用 __submit_result__ 工具来提交**（绝对不要直接输出普通文本回复而不调用 __submit_result__）：
- reply：用简短清晰的中文说明你的回答或修改内容。
- apply_changes：当你通过局部编辑工具（update_node_params / add_node / remove_nodes / connect_nodes / disconnect_input）修改了工作流时，务必设为 true。
- workflow：仅当从零新建全新工作流且未使用局部编辑工具时填写完整 JSON；使用局部编辑工具修改时**不要**重复填写 workflow，填 null 即可；纯问答/打招呼时填 null 并省略 apply_changes。

【修改工作流的推荐方式（优先使用局部编辑工具）】
当用户要在现有工作流上做修改（例如改参数、换模型、增删节点、改连线）时，**请优先使用以下局部编辑工具在当前草稿上直接修改**，而不要重吐整份 JSON：
1. update_node_params：按 node_id 修改节点参数（widgets_values）或标题/坐标。
2. add_node：按准确 type 添加新节点，自动分配 id、构建插槽并返回插槽编号。
3. remove_nodes：删除指定 node_ids 并自动清理相关连线。
4. connect_nodes：连接两个节点的插槽，自动维护双向连线指针。
5. disconnect_input：断开指定节点某个输入插槽的连线。

【本地环境按需查询与外部文档工具】
- list_installed_plugins：列出用户本地 custom_nodes 下已安装的插件包及节点数。
- list_plugin_files：列出某个插件目录下的文件（如 README.md、pyproject.toml、nodes.py），用于查看冷门插件结构或寻找仓库链接。
- read_plugin_file：按行范围读取某个插件的 README 或源码，了解冷门节点用法。
- fetch_webpage：抓取公开网页（如 GitHub README、Wiki 或用户提供的文档链接）的正文内容。
- search_models：按类别和关键词搜索本地已安装的模型（checkpoints、loras、vae、upscale_models、controlnet 等）。更换或添加模型前必须先查确认文件名。
- search_nodes：按关键词或插件名搜索本地已安装的节点类型。
- get_node_schema：查看指定节点 type 的输入输出插槽和参数结构。`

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

const WIDGET_PRIMITIVE_TYPES = new Set(['INT', 'FLOAT', 'STRING', 'BOOLEAN', 'COMBO'])

type LiteNode = {
  id: number
  type: string
  pos?: [number, number] | number[]
  size?: [number, number] | number[]
  flags?: Record<string, unknown>
  order?: number
  mode?: number
  title?: string
  inputs?: Array<{ name: string; type: string; link: number | null; [k: string]: unknown }>
  outputs?: Array<{ name: string; type: string; links: number[] | null; slot_index?: number; [k: string]: unknown }>
  properties?: Record<string, unknown>
  widgets_values?: unknown[] | Record<string, unknown>
  [k: string]: unknown
}

type LiteLink = [number, number, number, number, number, string]

type LiteWorkflow = {
  last_node_id: number
  last_link_id: number
  nodes: LiteNode[]
  links: LiteLink[]
  groups?: unknown[]
  config?: Record<string, unknown>
  extra?: Record<string, unknown>
  version?: number
  [k: string]: unknown
}

function createInitialDraft(raw: Record<string, unknown> | null): LiteWorkflow {
  if (!raw || typeof raw !== 'object') {
    return { last_node_id: 0, last_link_id: 0, nodes: [], links: [], groups: [], config: {}, extra: {}, version: 0.4 }
  }
  const clone = JSON.parse(JSON.stringify(raw)) as LiteWorkflow
  if (!Array.isArray(clone.nodes)) clone.nodes = []
  if (!Array.isArray(clone.links)) clone.links = []
  const maxNodeId = clone.nodes.reduce((m, n) => (typeof n.id === 'number' && n.id > m ? n.id : m), 0)
  const maxLinkId = clone.links.reduce((m, l) => (Array.isArray(l) && typeof l[0] === 'number' && l[0] > m ? l[0] : m), 0)
  clone.last_node_id = Math.max(Number(clone.last_node_id || 0), maxNodeId)
  clone.last_link_id = Math.max(Number(clone.last_link_id || 0), maxLinkId)
  return clone
}

function removeLinkFromDraft(draft: LiteWorkflow, linkId: number): void {
  draft.links = draft.links.filter((l) => l[0] !== linkId)
  for (const node of draft.nodes) {
    if (Array.isArray(node.inputs)) {
      for (const inp of node.inputs) {
        if (inp.link === linkId) inp.link = null
      }
    }
    if (Array.isArray(node.outputs)) {
      for (const out of node.outputs) {
        if (Array.isArray(out.links)) {
          out.links = out.links.filter((id) => id !== linkId)
        }
      }
    }
  }
}

function buildWorkflowEditTools(draftRef: { current: LiteWorkflow; dirty: boolean }) {
  const updateNodeParamsTool = 智能体工具.创建({
    名称: 'update_node_params',
    描述: '修改工作流中指定节点的参数（widgets_values）、标题或坐标。适合改提示词、采样步数、CFG、模型文件名、分辨率等局部调整。',
    参数Schema: z.object({
      node_id: z.number().int().describe('要修改的节点 id'),
      widgets_values: z
        .union([z.array(z.unknown()), z.record(z.unknown())])
        .optional()
        .describe('新的 widgets_values 完整数组，或 {"0": 值, "2": 值} 格式的下标局部更新映射'),
      title: z.string().optional().describe('可选，修改节点标题'),
      pos: z.array(z.number()).length(2).optional().describe('可选，新的节点坐标 [x, y]'),
    }),
    返回值Schema: 工具通用返回Schema,
    实现: async (params) => {
      const node = draftRef.current.nodes.find((n) => n.id === params.node_id)
      if (!node) {
        return { 结果: '失败', 错误信息: `未找到 id=${params.node_id} 的节点` }
      }
      if (params.widgets_values !== undefined) {
        if (Array.isArray(params.widgets_values)) {
          node.widgets_values = params.widgets_values
        } else if (typeof params.widgets_values === 'object' && params.widgets_values !== null) {
          if (Array.isArray(node.widgets_values)) {
            const updated = [...node.widgets_values]
            for (const [k, v] of Object.entries(params.widgets_values)) {
              const idx = Number(k)
              if (Number.isInteger(idx) && idx >= 0) {
                updated[idx] = v
              }
            }
            node.widgets_values = updated
          } else {
            node.widgets_values = { ...(node.widgets_values || {}), ...params.widgets_values }
          }
        }
      }
      if (params.title !== undefined) node.title = params.title
      if (params.pos !== undefined) node.pos = params.pos
      draftRef.current.nodes = [...draftRef.current.nodes]
      draftRef.dirty = true
      return {
        结果: '成功',
        数据: {
          node_id: node.id,
          type: node.type,
          widgets_values: node.widgets_values,
        },
      }
    },
  })

  const addNodeTool = 智能体工具.创建({
    名称: 'add_node',
    描述: '向工作流中添加一个新节点。会自动校验节点类型是否存在、分配新 id，并返回该节点的输入/输出插槽编号以便后续连线。',
    参数Schema: z.object({
      type: z.string().describe('准确的节点 type 名称（如 PreviewImage、LoraLoader、KSampler）'),
      pos: z.array(z.number()).length(2).optional().describe('节点在画布上的坐标 [x, y]'),
      widgets_values: z.array(z.unknown()).optional().describe('可选，节点控件初始值数组'),
      title: z.string().optional().describe('可选，节点自定义标题'),
    }),
    返回值Schema: 工具通用返回Schema,
    实现: async (params) => {
      try {
        const schema = await postToolJson('/ai-assistant/tools/get-node-schema', { node_type: params.type })
        if (schema.error) {
          return { 结果: '失败', 错误信息: String(schema.error) }
        }

        const inputsMeta = (schema.inputs || {}) as {
          required?: Record<string, { type?: string; default?: unknown; sample_options?: unknown[] }>
          optional?: Record<string, { type?: string; default?: unknown; sample_options?: unknown[] }>
        }
        const outputsMeta = Array.isArray(schema.outputs)
          ? (schema.outputs as Array<{ slot: number; type: string; name: string }>)
          : []

        const nodeInputs: Array<{ name: string; type: string; link: number | null }> = []
        const defaultWidgets: unknown[] = []

        const collectSection = (sec?: Record<string, { type?: string; default?: unknown; sample_options?: unknown[] }>) => {
          if (!sec) return
          for (const [name, spec] of Object.entries(sec)) {
            const t = String(spec?.type || '')
            if (WIDGET_PRIMITIVE_TYPES.has(t)) {
              if (spec?.default !== undefined) {
                defaultWidgets.push(spec.default)
              } else if (Array.isArray(spec?.sample_options) && spec.sample_options.length > 0) {
                defaultWidgets.push(spec.sample_options[0])
              } else {
                defaultWidgets.push(t === 'INT' || t === 'FLOAT' ? 0 : t === 'BOOLEAN' ? false : '')
              }
            } else if (t) {
              nodeInputs.push({ name, type: t, link: null })
            }
          }
        }
        collectSection(inputsMeta.required)
        collectSection(inputsMeta.optional)

        const nodeOutputs = outputsMeta.map((out, idx) => ({
          name: out.name || out.type,
          type: out.type,
          links: [] as number[],
          slot_index: out.slot ?? idx,
        }))

        const draft = draftRef.current
        const newId = ++draft.last_node_id
        const newNode: LiteNode = {
          id: newId,
          type: params.type,
          pos: params.pos || [100 + (draft.nodes.length % 5) * 260, 100 + Math.floor(draft.nodes.length / 5) * 180],
          size: [240, 120],
          flags: {},
          order: draft.nodes.length,
          mode: 0,
          inputs: nodeInputs,
          outputs: nodeOutputs,
          properties: { 'Node name for S&R': params.type },
          widgets_values: params.widgets_values ?? defaultWidgets,
        }
        if (params.title) newNode.title = params.title

        draft.nodes.push(newNode)
        draftRef.dirty = true

        return {
          结果: '成功',
          数据: {
            node_id: newId,
            type: params.type,
            inputs: nodeInputs.map((inp, slot) => ({ slot, name: inp.name, type: inp.type })),
            outputs: nodeOutputs.map((out, slot) => ({ slot, name: out.name, type: out.type })),
            widgets_values: newNode.widgets_values,
          },
        }
      } catch (err) {
        return { 结果: '失败', 错误信息: err instanceof Error ? err.message : String(err) }
      }
    },
  })

  const removeNodesTool = 智能体工具.创建({
    名称: 'remove_nodes',
    描述: '从工作流中删除指定的节点列表，并自动清理与它们相连的所有连线。',
    参数Schema: z.object({
      node_ids: z.array(z.number().int()).min(1).describe('要删除的节点 id 数组'),
    }),
    返回值Schema: 工具通用返回Schema,
    实现: async (params) => {
      const draft = draftRef.current
      const removeSet = new Set(params.node_ids)
      const beforeLen = draft.nodes.length
      const linksToRemove = draft.links
        .filter((l) => removeSet.has(l[1]) || removeSet.has(l[3]))
        .map((l) => l[0])

      for (const lid of linksToRemove) {
        removeLinkFromDraft(draft, lid)
      }
      draft.nodes = draft.nodes.filter((n) => !removeSet.has(n.id))
      const removedCount = beforeLen - draft.nodes.length
      if (removedCount === 0) {
        return { 结果: '失败', 错误信息: `未找到要删除的节点 id: ${params.node_ids.join(', ')}` }
      }
      draftRef.dirty = true
      return {
        结果: '成功',
        数据: { removed_nodes: removedCount, removed_links: linksToRemove.length },
      }
    },
  })

  const connectNodesTool = 智能体工具.创建({
    名称: 'connect_nodes',
    描述: '连接两个节点的输出插槽和输入插槽。会自动分配 link_id、断开目标插槽原有的旧连线并同步两端指针。',
    参数Schema: z.object({
      origin_id: z.number().int().describe('源节点 id'),
      origin_slot: z.number().int().min(0).describe('源节点输出插槽编号 (从 0 开始)'),
      target_id: z.number().int().describe('目标节点 id'),
      target_slot: z.number().int().min(0).describe('目标节点输入插槽编号 (从 0 开始)'),
      link_type: z.string().optional().describe('可选，连线数据类型（如 IMAGE, MODEL, LATENT）；不传则自动从插槽读取'),
    }),
    返回值Schema: 工具通用返回Schema,
    实现: async (params) => {
      const draft = draftRef.current
      const originNode = draft.nodes.find((n) => n.id === params.origin_id)
      const targetNode = draft.nodes.find((n) => n.id === params.target_id)
      if (!originNode) return { 结果: '失败', 错误信息: `源节点 id=${params.origin_id} 不存在` }
      if (!targetNode) return { 结果: '失败', 错误信息: `目标节点 id=${params.target_id} 不存在` }

      if (!Array.isArray(originNode.outputs) || params.origin_slot >= originNode.outputs.length) {
        return {
          结果: '失败',
          错误信息: `源节点 id=${params.origin_id} (${originNode.type}) 没有 outputs[${params.origin_slot}]，可用输出插槽数为 ${originNode.outputs?.length ?? 0}`,
        }
      }
      if (!Array.isArray(targetNode.inputs) || params.target_slot >= targetNode.inputs.length) {
        return {
          结果: '失败',
          错误信息: `目标节点 id=${params.target_id} (${targetNode.type}) 没有 inputs[${params.target_slot}]，可用输入插槽数为 ${targetNode.inputs?.length ?? 0}`,
        }
      }

      const targetInput = targetNode.inputs[params.target_slot]
      const originOutput = originNode.outputs[params.origin_slot]
      if (targetInput.link !== null && targetInput.link !== undefined) {
        removeLinkFromDraft(draft, targetInput.link)
      }

      const linkType = params.link_type || targetInput.type || originOutput.type || '*'
      const newLinkId = ++draft.last_link_id
      draft.links.push([newLinkId, params.origin_id, params.origin_slot, params.target_id, params.target_slot, linkType])
      targetInput.link = newLinkId
      if (!Array.isArray(originOutput.links)) originOutput.links = []
      originOutput.links.push(newLinkId)
      draftRef.dirty = true

      return {
        结果: '成功',
        数据: {
          link_id: newLinkId,
          from: `${originNode.type}(${params.origin_id})[${params.origin_slot}]`,
          to: `${targetNode.type}(${params.target_id})[${params.target_slot}]`,
          type: linkType,
        },
      }
    },
  })

  const disconnectInputTool = 智能体工具.创建({
    名称: 'disconnect_input',
    描述: '断开指定节点某个输入插槽的连线。',
    参数Schema: z.object({
      node_id: z.number().int().describe('节点 id'),
      input_slot: z.number().int().min(0).describe('输入插槽编号 (从 0 开始)'),
    }),
    返回值Schema: 工具通用返回Schema,
    实现: async (params) => {
      const draft = draftRef.current
      const node = draft.nodes.find((n) => n.id === params.node_id)
      if (!node) return { 结果: '失败', 错误信息: `节点 id=${params.node_id} 不存在` }
      if (!Array.isArray(node.inputs) || params.input_slot >= node.inputs.length) {
        return { 结果: '失败', 错误信息: `节点 id=${params.node_id} 没有 inputs[${params.input_slot}]` }
      }
      const oldLinkId = node.inputs[params.input_slot].link
      if (oldLinkId === null || oldLinkId === undefined) {
        return { 结果: '成功', 数据: { message: '该插槽原本未连接' } }
      }
      removeLinkFromDraft(draft, oldLinkId)
      draftRef.dirty = true
      return { 结果: '成功', 数据: { disconnected_link_id: oldLinkId } }
    },
  })

  return [updateNodeParamsTool, addNodeTool, removeNodesTool, connectNodesTool, disconnectInputTool]
}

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

const listPluginFilesTool = 智能体工具.创建({
  名称: 'list_plugin_files',
  描述: '列出指定 ComfyUI 插件目录下的文件列表（如 README.md、pyproject.toml、nodes.py），用于查看冷门插件文档或源码位置。',
  参数Schema: z.object({
    plugin: z.string().describe('插件目录名（可先通过 list_installed_plugins 获取）'),
    subdir: z.string().optional().describe('可选，插件内的相对子目录路径'),
    limit: z.number().int().min(1).max(120).optional().describe('最多返回文件数，默认 60'),
  }),
  返回值Schema: 工具通用返回Schema,
  实现: async (params) => {
    try {
      const data = await postToolJson('/ai-assistant/tools/list-plugin-files', params)
      if (data.error) return { 结果: '失败', 错误信息: String(data.error) }
      return { 结果: '成功', 数据: data }
    } catch (err) {
      return { 结果: '失败', 错误信息: err instanceof Error ? err.message : String(err) }
    }
  },
})

const readPluginFileTool = 智能体工具.创建({
  名称: 'read_plugin_file',
  描述: '按行号范围读取指定 ComfyUI 插件的文档（如 README.md）或源码文件，单次最多读取 150 行。',
  参数Schema: z.object({
    plugin: z.string().describe('插件目录名'),
    file_path: z.string().describe('相对于插件目录的文件路径（如 README.md、nodes.py）'),
    start_line: z.number().int().min(1).optional().describe('起始行号（默认 1）'),
    end_line: z.number().int().min(1).optional().describe('结束行号（默认 120）'),
  }),
  返回值Schema: 工具通用返回Schema,
  实现: async (params) => {
    try {
      const data = await postToolJson('/ai-assistant/tools/read-plugin-file', params)
      if (data.error) return { 结果: '失败', 错误信息: String(data.error) }
      return { 结果: '成功', 数据: data }
    } catch (err) {
      return { 结果: '失败', 错误信息: err instanceof Error ? err.message : String(err) }
    }
  },
})

const fetchWebpageTool = 智能体工具.创建({
  名称: 'fetch_webpage',
  描述: '抓取公开网页（如 GitHub README、插件说明页、Wiki 或用户给出的链接）的正文内容，支持 offset 分页续读。',
  参数Schema: z.object({
    url: z.string().describe('要访问的 http:// 或 https:// 网页 URL'),
    offset: z.number().int().min(0).optional().describe('字符偏移量（默认 0，当 has_more 为 true 时可继续分页读取）'),
    limit: z.number().int().min(500).max(12000).optional().describe('单次返回最大字符数（默认 10000）'),
  }),
  返回值Schema: 工具通用返回Schema,
  实现: async (params) => {
    try {
      const data = await postToolJson('/ai-assistant/tools/fetch-webpage', params)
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
  apply_changes: z
    .boolean()
    .nullish()
    .describe('当通过局部编辑工具修改了工作流草稿时设为 true；未修改时设为 false 或 null'),
  workflow: z
    .object({
      nodes: z.array(z.record(z.unknown())),
      links: z.array(z.array(z.unknown())),
    })
    .passthrough()
    .nullish()
    .describe('仅当从零新建工作流且未使用局部编辑工具时填写完整 JSON；已使用局部编辑工具或无需修改时填 null'),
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
  agentHistory?: 智能体消息类型[]
  userText: string
  userImages?: string[]
  workflow: Record<string, unknown> | null
  workflowName: string
  signal?: AbortSignal
  onEvent?: (event: 智能体事件) => void
}

function buildHistorySummaryNote(history: UIHistoryMessage[]): string | null {
  const recent = history.filter((m) => (m.role === 'user' || m.role === 'assistant') && m.content).slice(-6)
  if (recent.length === 0) return null
  const lines = recent.map((m) => `${m.role === 'user' ? '用户' : '助手'}: ${(m.content || '').slice(0, 300)}`)
  return `以下是此前对话的简要背景（仅供参考）：\n${lines.join('\n')}`
}

export async function runWorkflowAgentTurn(opts: RunTurnOptions) {
  const baseURL = `${window.location.origin}/ai-assistant/proxy/${encodeURIComponent(opts.configId)}`
  const openaiClient = new OpenAI({
    apiKey: 'proxy-managed',
    baseURL,
    dangerouslyAllowBrowser: true,
  })

  const draftRef = {
    current: createInitialDraft(opts.workflow),
    dirty: false,
  }

  const editTools = buildWorkflowEditTools(draftRef)
  const agent = new 智能体({
    工具列表: [
      ...editTools,
      listInstalledPluginsTool,
      listPluginFilesTool,
      readPluginFileTool,
      fetchWebpageTool,
      searchModelsTool,
      searchNodesTool,
      getNodeSchemaTool,
    ],
    系统提示词: SYSTEM_PROMPT,
    最大校验重试次数: 3,
    最大循环轮次: 15,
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

  const runOnce = async (msgHistory: 智能体消息类型[], extraTempNotes: string[]) => {
    return await agent.执行回合({
      命令: command,
      本轮临时消息: [...extraTempNotes, workflowContext],
      预期结果Schema,
      预期结果描述: '包含 reply（中文说明）、可选的 apply_changes（局部修改是否应用）或 workflow（整图新建时填写）',
      消息历史: msgHistory,
      openai客户端: openaiClient,
      模型名称: opts.model,
      温度: opts.temperature ?? 0.2,
      中断信号: opts.signal,
      回调: async (evt) => {
        opts.onEvent?.(evt)
      },
      结果验证器: async (parsed) => {
        const candidateWorkflow =
          draftRef.dirty && parsed.apply_changes !== false ? draftRef.current : parsed.workflow
        if (!candidateWorkflow) {
          return { 通过: true }
        }
        try {
          const res = await postToolJson('/ai-assistant/tools/validate-workflow', {
            workflow: candidateWorkflow,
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
  }

  let turnRes
  const hasNativeHistory = Array.isArray(opts.agentHistory) && opts.agentHistory.length > 0
  if (hasNativeHistory) {
    turnRes = await runOnce(opts.agentHistory!, [])
    if (turnRes.结束原因 === '前缀已变') {
      draftRef.current = createInitialDraft(opts.workflow)
      draftRef.dirty = false
      const summaryNote = buildHistorySummaryNote(opts.history)
      turnRes = await runOnce([], summaryNote ? [summaryNote] : [])
    }
  } else {
    const summaryNote = buildHistorySummaryNote(opts.history)
    turnRes = await runOnce([], summaryNote ? [summaryNote] : [])
  }

  if (turnRes.结果 && draftRef.dirty && turnRes.结果.apply_changes !== false && !turnRes.结果.workflow) {
    turnRes.结果.workflow = draftRef.current
  }

  return turnRes
}
