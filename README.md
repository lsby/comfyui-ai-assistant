# ComfyUI AI Assistant

一个轻量级的 ComfyUI 侧边栏 AI 工作流编辑助手插件，基于 `@lsby/ai-agent` 构建。支持在侧边栏中通过自然语言对话直接查看和修改当前画布工作流。

## 主要功能

- **双栏可折叠侧边栏**：左侧按时间分组的历史对话列表（支持搜索、重命名、删除、折叠与宽屏切换），右侧主聊天区。
- **直接编辑当前工作流**：读取当前画布 JSON，结合本地环境校验后自动应用到画布，并支持一键「撤销此次修改」。
- **本地模型与节点按需搜索**：通过 Tool Calling 按需检索本地 `checkpoints`、`loras`、`vae`、`upscale_models`、`controlnet` 等模型文件及已安装节点结构。
- **多服务商配置管理**：内置 OpenAI、DeepSeek、硅基流动、智谱、月之暗面、阿里通义、小米 MiMo、Ollama 等预设，支持自动拉取模型列表与连接测试。
- **多模态图片输入**：支持上传、粘贴截图（`Ctrl+V`）与拖拽图片（需所选模型支持视觉输入）。
- **透明流式代理**：通过 ComfyUI 后端转发 OpenAI 兼容请求与 SSE 流式响应，API Key 仅保存在本地 `config.json`。

## 安装方式

将本仓库克隆到 ComfyUI 的 `custom_nodes` 目录并重启 ComfyUI 即可：

```bash
cd ComfyUI/custom_nodes
git clone https://github.com/lsby/comfyui-ai-assistant.git
```

前端已内置编译后的单文件 `web/lib/ai-agent-bundle.js`，无需额外安装 Node.js 或 Python 第三方依赖。

### 如需重新打包前端 Agent

```bash
cd agent-bundle
npm install
npm run build
```
