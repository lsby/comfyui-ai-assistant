import { app } from "../../../scripts/app.js";
import { runWorkflowAgentTurn } from "../lib/ai-agent-bundle.js";

const PRESET_PROVIDERS = [
  {
    name: "OpenAI",
    url: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    models: ["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini", "gpt-4.1", "o4-mini"],
    apikeyUrl: "https://platform.openai.com/api-keys",
  },
  {
    name: "DeepSeek",
    url: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
    models: ["deepseek-chat", "deepseek-reasoner"],
    apikeyUrl: "https://platform.deepseek.com/api_keys",
  },
  {
    name: "硅基流动",
    url: "https://api.siliconflow.cn/v1",
    model: "deepseek-ai/DeepSeek-V3",
    models: [
      "deepseek-ai/DeepSeek-V3",
      "deepseek-ai/DeepSeek-R1",
      "Qwen/Qwen2.5-72B-Instruct",
    ],
    apikeyUrl: "https://cloud.siliconflow.cn/account/ak",
  },
  {
    name: "智谱",
    url: "https://open.bigmodel.cn/api/paas/v4",
    model: "glm-4-flash",
    models: ["glm-4-plus", "glm-4-flash", "glm-4-flashx"],
    apikeyUrl: "https://bigmodel.cn/apikey/platform",
  },
  {
    name: "月之暗面",
    url: "https://api.moonshot.cn/v1",
    model: "moonshot-v1-32k",
    models: ["moonshot-v1-8k", "moonshot-v1-32k", "moonshot-v1-128k"],
    apikeyUrl: "https://platform.moonshot.cn/console/api-keys",
  },
  {
    name: "阿里通义",
    url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: "qwen-plus",
    models: ["qwen-plus", "qwen-max", "qwen-turbo", "qwen-long"],
    apikeyUrl: "https://bailian.console.aliyun.com/cn-beijing?tab=model#/api-key",
  },
  {
    name: "小米 MiMo",
    url: "https://api.xiaomimimo.com/v1",
    model: "mimo-v2.5-pro",
    models: ["mimo-v2.5", "mimo-v2.5-pro"],
    apikeyUrl: "https://platform.xiaomimimo.com/console/api-keys",
  },
  {
    name: "本地 (Ollama)",
    url: "http://127.0.0.1:11434/v1",
    model: "qwen2.5",
    models: ["qwen2.5", "llama3.2", "deepseek-r1"],
    apikeyUrl: "",
  },
];

function findProviderByUrl(url) {
  const normalized = (url || "").trim().replace(/\/+$/, "");
  return PRESET_PROVIDERS.find((p) => p.url === normalized) || null;
}

function genId() {
  return "cfg-" + Math.random().toString(36).slice(2, 10);
}

function injectCSS() {
  const linkId = "ai-assistant-css-link";
  if (!document.getElementById(linkId)) {
    const link = document.createElement("link");
    link.id = linkId;
    link.rel = "stylesheet";
    link.href = new URL("../css/ai-assistant.css", import.meta.url).href;
    document.head.appendChild(link);
  }
}

function findWorkflowStore() {
  try {
    const vueEl = document.getElementById("vue-app") || document.querySelector("#vue-app") || document.querySelector(".comfy-vue-root");
    const pinia =
      vueEl?.__vue_app__?.config?.globalProperties?.$pinia ||
      vueEl?.__vueParentComponent?.appContext?.config?.globalProperties?.$pinia ||
      window.$pinia ||
      window.pinia;
    if (pinia?._s) {
      return pinia._s.get("workflow") || pinia._s.get("workspace")?.workflow || null;
    }
  } catch {}
  return null;
}

function getActiveWorkflowInfo() {
  try {
    const wfStore = findWorkflowStore();
    const activeWf = wfStore?.activeWorkflow || app.workflowManager?.activeWorkflow || null;
    const rawName = activeWf?.path || activeWf?.key || activeWf?.name || "";
    let cleanName = rawName ? rawName.replace(/\\/g, "/").replace(/^\/+/, "") : "当前画布 (未命名)";
    if (cleanName.toLowerCase().startsWith("workflows/")) {
      cleanName = cleanName.slice(10);
    }
    const nodeCount = app.graph?._nodes?.length ?? 0;
    return { activeWf, cleanName, nodeCount };
  } catch {
    return { activeWf: null, cleanName: "当前画布", nodeCount: 0 };
  }
}

function serializeCurrentGraph() {
  if (!app.graph) return null;
  const raw = app.graph.serialize();
  return raw ? JSON.parse(JSON.stringify(raw)) : null;
}

async function applyWorkflowToCanvas(newGraphData, activeWf) {
  const current = serializeCurrentGraph() || {};
  const merged = {
    ...current,
    ...newGraphData,
    version: newGraphData.version ?? current.version ?? 0.4,
    extra: {
      ...(current.extra || {}),
      ...(newGraphData.extra || {}),
    },
  };
  await app.loadGraphData(merged, true, true, activeWf || null);
}

const state = {
  store: { active_id: "", timeout: 120, configs: [] },
  conversations: [],
  currentConvId: null,
  currentConvTitle: "新对话",
  railCollapsed: localStorage.getItem("aia_rail_collapsed") === "1",
  searchOpen: false,
  historyFilter: "",
  historyBackendError: "",
  pendingImages: [],
  messages: [],
  agentHistory: [],
  isSending: false,
  abortController: null,
  userScrolledUp: false,
  lastKnownScrollTop: 0,
  isProgrammaticScroll: false,
  mountedRoot: null,
  titleEl: null,
  wfBadgeEl: null,
  railSettingsNameEl: null,
  searchWrapEl: null,
  searchInputEl: null,
  historyListEl: null,
  messagesEl: null,
  composerCardEl: null,
  pendingImagesEl: null,
  fileInputEl: null,
  modelSelectEl: null,
  textareaEl: null,
  sendBtnEl: null,
  hostPanelEl: null,
  prevHostFlexBasis: null,
  prevHostMaxWidth: null,
  resizeObserver: null,
};

function findHostSplitterPanel(el) {
  let cur = el?.parentElement;
  for (let i = 0; i < 6 && cur; i++) {
    const cls = cur.className && typeof cur.className === "string" ? cur.className : "";
    if (
      cls.includes("splitterpanel") ||
      cls.includes("splitter-panel") ||
      cls.includes("side-bar") ||
      (cur.style && cur.style.flexBasis)
    ) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

function applyHostPanelWidth() {
  const panel = state.hostPanelEl;
  if (!panel) return;
  const maxAllowed = Math.max(420, Math.floor(window.innerWidth * 0.78));
  const targetPx = state.railCollapsed ? 540 : 760;
  const finalPx = Math.min(targetPx, maxAllowed);
  panel.style.flexBasis = `${finalPx}px`;
  panel.style.maxWidth = `${maxAllowed}px`;
}

function restoreHostPanelWidth() {
  const panel = state.hostPanelEl;
  if (!panel) return;
  if (state.prevHostFlexBasis !== null) {
    panel.style.flexBasis = state.prevHostFlexBasis;
  }
  if (state.prevHostMaxWidth !== null) {
    panel.style.maxWidth = state.prevHostMaxWidth;
  }
  state.hostPanelEl = null;
  state.prevHostFlexBasis = null;
  state.prevHostMaxWidth = null;
}

function getTimeGroupLabel(ts) {
  if (!ts) return "更早";
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86400000;
  const startOf7Days = startOfToday - 6 * 86400000;

  if (ts >= startOfToday) return "今天";
  if (ts >= startOfYesterday) return "昨天";
  if (ts >= startOf7Days) return "7天内";
  return "更早";
}

function syncLayoutClasses() {
  if (state.mountedRoot) {
    state.mountedRoot.classList.toggle("rail-collapsed", state.railCollapsed);
  }
}

function toggleRail(collapsed) {
  state.railCollapsed = typeof collapsed === "boolean" ? collapsed : !state.railCollapsed;
  localStorage.setItem("aia_rail_collapsed", state.railCollapsed ? "1" : "0");
  syncLayoutClasses();
  applyHostPanelWidth();
}

async function fetchConversationsList() {
  try {
    const resp = await fetch("/ai-assistant/conversations");
    if (!resp.ok) {
      state.historyBackendError = resp.status === 404
        ? "后端历史接口未就绪，请重启 ComfyUI"
        : `加载历史失败 (HTTP ${resp.status})`;
      renderHistoryList();
      return;
    }
    const data = await resp.json();
    if (data.success && Array.isArray(data.conversations)) {
      state.historyBackendError = "";
      state.conversations = data.conversations;
      renderHistoryList();
    }
  } catch (err) {
    state.historyBackendError = `加载历史异常: ${err.message || err}`;
    renderHistoryList();
  }
}

async function loadConversation(convId) {
  try {
    const resp = await fetch(`/ai-assistant/conversations/${encodeURIComponent(convId)}`);
    const data = await resp.json();
    if (data.success && data.conversation) {
      state.currentConvId = data.conversation.id;
      state.currentConvTitle = data.conversation.title || "新对话";
      state.messages = Array.isArray(data.conversation.messages) ? data.conversation.messages : [];
      state.agentHistory = Array.isArray(data.conversation.agent_history) ? data.conversation.agent_history : [];
      state.userScrolledUp = false;
      state.lastKnownScrollTop = 0;
      updateHeaderTitle();
      renderHistoryList();
      renderMessages();
      return true;
    }
  } catch {}
  return false;
}

async function saveCurrentConversation() {
  const { cleanName } = getActiveWorkflowInfo();
  const cleanMessages = state.messages.map((m) => {
    const copy = {};
    for (const [k, v] of Object.entries(m)) {
      if (!k.startsWith("_")) copy[k] = v;
    }
    return copy;
  });
  const now = Date.now();
  const localId = state.currentConvId || `local-${now}`;
  const localMeta = {
    id: localId,
    title: state.currentConvTitle || "新对话",
    workflow_name: cleanName,
    updated_at: now,
    message_count: cleanMessages.length,
  };

  if (!state.currentConvId) {
    try {
      const resp = await fetch("/ai-assistant/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: state.currentConvTitle,
          workflow_name: cleanName,
          messages: cleanMessages,
          agent_history: state.agentHistory,
        }),
      });
      if (!resp.ok) {
        state.historyBackendError = resp.status === 404
          ? "后端历史接口未就绪，请重启 ComfyUI 后才能永久保存"
          : `保存失败 (HTTP ${resp.status})`;
        state.currentConvId = localId;
        state.conversations = [localMeta, ...state.conversations.filter((c) => c.id !== localId)];
        renderHistoryList();
        return;
      }
      const data = await resp.json();
      if (data.success && data.conversation) {
        state.historyBackendError = "";
        state.currentConvId = data.conversation.id;
      }
    } catch {
      state.currentConvId = localId;
      state.conversations = [localMeta, ...state.conversations.filter((c) => c.id !== localId)];
      renderHistoryList();
      return;
    }
  } else {
    try {
      const resp = await fetch(`/ai-assistant/conversations/${encodeURIComponent(state.currentConvId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: state.currentConvTitle,
          workflow_name: cleanName,
          messages: cleanMessages,
          agent_history: state.agentHistory,
        }),
      });
      if (!resp.ok) {
        state.historyBackendError = resp.status === 404
          ? "后端历史接口未就绪，请重启 ComfyUI 后才能永久保存"
          : `保存失败 (HTTP ${resp.status})`;
        state.conversations = [localMeta, ...state.conversations.filter((c) => c.id !== state.currentConvId)];
        renderHistoryList();
        return;
      }
      state.historyBackendError = "";
    } catch {
      state.conversations = [localMeta, ...state.conversations.filter((c) => c.id !== state.currentConvId)];
      renderHistoryList();
      return;
    }
  }
  await fetchConversationsList();
}

function startNewConversation() {
  if (state.isSending) return;
  state.currentConvId = null;
  state.currentConvTitle = "新对话";
  state.messages = [];
  state.agentHistory = [];
  state.userScrolledUp = false;
  state.lastKnownScrollTop = 0;
  updateHeaderTitle();
  renderHistoryList();
  renderMessages();
  if (state.textareaEl) state.textareaEl.focus();
}

function updateHeaderTitle() {
  if (state.titleEl) {
    state.titleEl.textContent = state.currentConvTitle || "新对话";
    state.titleEl.title = state.currentConvTitle || "新对话";
  }
}

function renderHistoryList() {
  const listEl = state.historyListEl;
  if (!listEl) return;

  listEl.innerHTML = "";
  if (state.historyBackendError) {
    const warn = document.createElement("div");
    warn.style.cssText = "margin:4px 2px 8px;padding:6px 8px;border-radius:6px;background:rgba(245,158,11,0.14);border:1px solid rgba(245,158,11,0.35);color:#fcd34d;font-size:11.5px;line-height:1.4;";
    warn.textContent = `⚠ ${state.historyBackendError}`;
    listEl.appendChild(warn);
  }

  const kw = (state.historyFilter || "").trim().toLowerCase();
  const filtered = state.conversations.filter((c) => {
    if (!kw) return true;
    return (c.title || "").toLowerCase().includes(kw) || (c.workflow_name || "").toLowerCase().includes(kw);
  });

  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.style.cssText = "padding:24px 8px;text-align:center;color:#71717a;font-size:12px;line-height:1.5;";
    empty.innerHTML = kw ? "没有匹配的对话" : "暂无历史对话<br/>发送消息后自动保存";
    listEl.appendChild(empty);
    return;
  }

  let lastGroup = "";
  filtered.forEach((conv) => {
    const group = getTimeGroupLabel(conv.updated_at);
    if (group !== lastGroup) {
      lastGroup = group;
      const groupEl = document.createElement("div");
      groupEl.className = "aia-history-group-label";
      groupEl.textContent = group;
      listEl.appendChild(groupEl);
    }

    const item = document.createElement("div");
    item.className = `aia-history-item ${conv.id === state.currentConvId ? "active" : ""}`;
    item.title = conv.workflow_name ? `${conv.title}\n工作流: ${conv.workflow_name}` : conv.title;

    const title = document.createElement("div");
    title.className = "aia-history-title";
    title.textContent = conv.title || "未命名对话";

    const ops = document.createElement("div");
    ops.className = "aia-history-ops";

    const renameBtn = document.createElement("button");
    renameBtn.className = "aia-mini-btn";
    renameBtn.title = "重命名";
    renameBtn.textContent = "✎";
    renameBtn.onclick = async (e) => {
      e.stopPropagation();
      const nextTitle = prompt("重命名对话标题：", conv.title || "");
      if (nextTitle === null || !nextTitle.trim()) return;
      await fetch(`/ai-assistant/conversations/${encodeURIComponent(conv.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: nextTitle.trim() }),
      });
      if (conv.id === state.currentConvId) {
        state.currentConvTitle = nextTitle.trim();
        updateHeaderTitle();
      }
      await fetchConversationsList();
    };

    const delBtn = document.createElement("button");
    delBtn.className = "aia-mini-btn danger";
    delBtn.title = "删除对话";
    delBtn.textContent = "🗑";
    delBtn.onclick = async (e) => {
      e.stopPropagation();
      const label = conv.title || "未命名对话";
      if (!confirm(`确定要删除对话「${label}」吗？删除后无法恢复。`)) return;
      await fetch(`/ai-assistant/conversations/${encodeURIComponent(conv.id)}`, {
        method: "DELETE",
      });
      if (conv.id === state.currentConvId) {
        state.currentConvId = null;
        state.currentConvTitle = "新对话";
        state.messages = [];
        state.agentHistory = [];
        updateHeaderTitle();
        renderMessages();
      }
      await fetchConversationsList();
    };

    ops.appendChild(renameBtn);
    ops.appendChild(delBtn);

    item.appendChild(title);
    item.appendChild(ops);

    item.onclick = () => {
      if (state.isSending) return;
      loadConversation(conv.id);
    };

    listEl.appendChild(item);
  });
}

async function fetchStore() {
  try {
    const resp = await fetch("/ai-assistant/config");
    const data = await resp.json();
    if (data.success && data.store) {
      state.store = data.store;
      renderModelSelect();
    }
  } catch {}
}

function renderModelSelect() {
  const sel = state.modelSelectEl;
  if (!sel) return;
  const configs = state.store?.configs || [];
  const enabled = configs.filter((c) => c.is_enabled !== false);
  const list = enabled.length > 0 ? enabled : configs;

  sel.innerHTML = "";
  if (list.length === 0) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "未配置模型（点右上角 ⚙ 设置）";
    sel.appendChild(opt);
    return;
  }

  list.forEach((cfg) => {
    const opt = document.createElement("option");
    opt.value = cfg.id;
    opt.textContent = `${cfg.name} · ${cfg.model || "未填模型"}`;
    if (cfg.id === state.store.active_id) {
      opt.selected = true;
    }
    sel.appendChild(opt);
  });

  if (state.railSettingsNameEl) {
    state.railSettingsNameEl.textContent = "配置";
  }
}

function readImageFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.onload = () => {
      const rawUrl = String(reader.result || "");
      const img = new Image();
      img.onerror = () => resolve(rawUrl);
      img.onload = () => {
        const maxSide = 1536;
        let { width, height } = img;
        if (width <= maxSide && height <= maxSide && file.size <= 600 * 1024) {
          resolve(rawUrl);
          return;
        }
        if (width > maxSide || height > maxSide) {
          const ratio = Math.min(maxSide / width, maxSide / height);
          width = Math.max(1, Math.round(width * ratio));
          height = Math.max(1, Math.round(height * ratio));
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL("image/jpeg", 0.85));
      };
      img.src = rawUrl;
    };
    reader.readAsDataURL(file);
  });
}

async function addPendingImageFiles(files) {
  const imageFiles = Array.from(files || []).filter((f) => f.type && f.type.startsWith("image/"));
  if (imageFiles.length === 0) return;

  for (const file of imageFiles) {
    if (state.pendingImages.length >= 6) break;
    try {
      const dataUrl = await readImageFileAsDataUrl(file);
      state.pendingImages.push(dataUrl);
    } catch {}
  }
  renderPendingImages();
}

function renderPendingImages() {
  const wrap = state.pendingImagesEl;
  if (!wrap) return;
  wrap.innerHTML = "";
  wrap.classList.toggle("has-items", state.pendingImages.length > 0);

  state.pendingImages.forEach((url, idx) => {
    const thumb = document.createElement("div");
    thumb.className = "aia-pending-thumb";

    const img = document.createElement("img");
    img.src = url;
    img.alt = "待发送图片";

    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "aia-pending-remove";
    rm.title = "移除";
    rm.textContent = "×";
    rm.onclick = () => {
      state.pendingImages.splice(idx, 1);
      renderPendingImages();
    };

    thumb.appendChild(img);
    thumb.appendChild(rm);
    wrap.appendChild(thumb);
  });
}

function updateWorkflowBadge() {
  if (!state.wfBadgeEl) return;
  const { cleanName, nodeCount } = getActiveWorkflowInfo();
  state.wfBadgeEl.textContent = `${cleanName} · ${nodeCount} 个节点`;
  state.wfBadgeEl.title = cleanName;
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function normalizeDisplayText(raw) {
  let text = String(raw || "");
  // Convert literal escaped \n when the model double-escaped newlines inside JSON tool args
  if (text.includes("\\n")) {
    text = text.replace(/\\n/g, "\n").replace(/\\t/g, "  ");
  }
  return text;
}

function renderInlineMarkdown(escapedLine) {
  const codeSpans = [];
  let s = escapedLine.replace(/`([^`]+)`/g, (_, code) => {
    const idx = codeSpans.length;
    codeSpans.push(`<code>${code}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/\*([^*]+)\*/g, "<em>$1</em>");

  return s.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeSpans[Number(idx)] || "");
}

function renderMarkdownHtml(rawText) {
  const text = normalizeDisplayText(rawText);
  if (!text.trim()) return "";

  const codeBlocks = [];
  const withPlaceholders = text.replace(/```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g, (_, _lang, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push(`<pre><code>${escapeHtml(code.replace(/\n$/, ""))}</code></pre>`);
    return `\n\u0000BLOCK${idx}\u0000\n`;
  });

  const lines = withPlaceholders.split(/\r?\n/);
  const out = [];
  let listType = null; // "ul" | "ol"
  let paraLines = [];

  const flushPara = () => {
    if (paraLines.length > 0) {
      out.push(`<p>${paraLines.map((l) => renderInlineMarkdown(escapeHtml(l))).join("<br/>")}</p>`);
      paraLines = [];
    }
  };
  const closeList = () => {
    if (listType) {
      out.push(`</${listType}>`);
      listType = null;
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();

    const blockMatch = trimmed.match(/^\u0000BLOCK(\d+)\u0000$/);
    if (blockMatch) {
      flushPara();
      closeList();
      out.push(codeBlocks[Number(blockMatch[1])] || "");
      continue;
    }

    if (!trimmed) {
      flushPara();
      closeList();
      continue;
    }

    if (/^---+$/.test(trimmed)) {
      flushPara();
      closeList();
      out.push("<hr/>");
      continue;
    }

    const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      flushPara();
      closeList();
      const lvl = hMatch[1].length;
      out.push(`<h${lvl}>${renderInlineMarkdown(escapeHtml(hMatch[2]))}</h${lvl}>`);
      continue;
    }

    const bqMatch = trimmed.match(/^>\s?(.*)$/);
    if (bqMatch) {
      flushPara();
      closeList();
      out.push(`<blockquote>${renderInlineMarkdown(escapeHtml(bqMatch[1]))}</blockquote>`);
      continue;
    }

    const ulMatch = trimmed.match(/^[-*]\s+(.+)$/);
    if (ulMatch) {
      flushPara();
      if (listType !== "ul") {
        closeList();
        listType = "ul";
        out.push("<ul>");
      }
      out.push(`<li>${renderInlineMarkdown(escapeHtml(ulMatch[1]))}</li>`);
      continue;
    }

    const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
    if (olMatch) {
      flushPara();
      if (listType !== "ol") {
        closeList();
        listType = "ol";
        out.push("<ol>");
      }
      out.push(`<li>${renderInlineMarkdown(escapeHtml(olMatch[1]))}</li>`);
      continue;
    }

    closeList();
    paraLines.push(line);
  }

  flushPara();
  closeList();
  return out.join("");
}

function setMessageTextContent(msg, el) {
  if (!el) return;
  const fallback = msg.isStreaming ? "正在生成最终回复..." : "";
  const raw = msg.content || fallback;
  if (msg.role === "assistant") {
    el.classList.add("aia-md");
    el.innerHTML = renderMarkdownHtml(raw);
  } else {
    el.textContent = raw;
  }
}

function extractPartialReplyFromJsonArgs(rawArgs) {
  if (!rawArgs) return "";
  const match = rawArgs.match(/"reply"\s*:\s*"((?:\\.|[^"\\])*)/);
  if (!match) return "";
  try {
    return JSON.parse(`"${match[1]}"`);
  } catch {
    return match[1]
      .replace(/\\n/g, "\n")
      .replace(/\\r/g, "")
      .replace(/\\t/g, "\t")
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, "\\");
  }
}

function createActivityElement(msg) {
  const steps = Array.isArray(msg.steps) ? msg.steps : [];
  const act = document.createElement("div");
  const isOpen = msg.activityOpen !== undefined ? msg.activityOpen : !!msg.isStreaming;
  act.className = `aia-activity ${isOpen ? "open" : ""}`;

  const head = document.createElement("button");
  head.type = "button";
  head.className = "aia-act-head";

  const ico = document.createElement("span");
  ico.className = `aia-act-ico ${msg.isStreaming ? "" : "done"}`;
  ico.textContent = msg.isStreaming ? "◌" : "✓";

  const label = document.createElement("span");
  label.className = "aia-act-label";
  label.textContent = msg.isStreaming ? "执行中" : `执行过程 (${steps.length} 步)`;

  const current = document.createElement("span");
  current.className = "aia-act-current";
  current.textContent = msg.statusText || (steps.length > 0 ? steps[steps.length - 1].title : "");

  const chev = document.createElement("span");
  chev.className = "aia-act-chev";
  chev.textContent = "▾";

  head.append(ico, label, current, chev);
  head.onclick = () => {
    msg.activityOpen = !act.classList.contains("open");
    act.classList.toggle("open", msg.activityOpen);
  };

  const body = document.createElement("div");
  body.className = "aia-act-body";

  steps.forEach((st) => {
    const stepEl = document.createElement("div");
    stepEl.className = `aia-step ${st.status || ""} ${st.open ? "open" : ""}`;

    const sHead = document.createElement("button");
    sHead.type = "button";
    sHead.className = "aia-step-head";

    const sIco = document.createElement("span");
    sIco.className = "aia-step-ico";
    sIco.textContent = st.status === "done" ? "✓" : st.status === "warn" ? "⚠" : st.status === "fail" ? "✕" : "⏳";

    const sTitle = document.createElement("span");
    sTitle.className = "aia-step-title";
    sTitle.textContent = st.title || "";

    const sMeta = document.createElement("span");
    sMeta.className = "aia-step-meta";
    sMeta.textContent = st.meta || "";

    sHead.append(sIco, sTitle, sMeta);

    const sBody = document.createElement("div");
    sBody.className = "aia-step-body";
    sBody.textContent = st.detail || "";

    sHead.onclick = () => {
      if (!st.detail) return;
      st.open = !stepEl.classList.contains("open");
      stepEl.classList.toggle("open", st.open);
    };

    stepEl.append(sHead, sBody);
    body.appendChild(stepEl);
  });

  act.append(head, body);
  return act;
}

function shouldAutoScroll(el) {
  if (!el || state.userScrolledUp) return false;
  const distFromBottom = el.scrollHeight - el.clientHeight - el.scrollTop;
  return distFromBottom <= 80;
}

function scrollToBottomProgrammatically(el) {
  if (!el) return;
  state.isProgrammaticScroll = true;
  el.scrollTop = el.scrollHeight;
  state.lastKnownScrollTop = el.scrollTop;
  requestAnimationFrame(() => {
    state.isProgrammaticScroll = false;
  });
}

function renderMessages(forceScrollBottom = false) {
  const container = state.messagesEl;
  if (!container) return;

  const prevScrollTop = container.scrollTop;
  const autoScroll = forceScrollBottom || shouldAutoScroll(container);

  container.innerHTML = "";
  if (state.messages.length === 0) {
    const empty = document.createElement("div");
    empty.className = "aia-empty-state";
    empty.innerHTML = `
      <div class="aia-empty-hero">✨ 你好，想怎么改这个工作流？</div>
      <div style="font-size:12px;color:#9ca3af;">我会读取当前画布的节点和连线，直接帮你修改并可随时撤销</div>
      <div class="aia-quick-prompts">
        <button class="aia-quick-chip" type="button">把采样步数改成 25，CFG 改成 6</button>
        <button class="aia-quick-chip" type="button">解释一下当前工作流的结构</button>
        <button class="aia-quick-chip" type="button">在最后接一个图像放大节点</button>
      </div>
    `;
    empty.querySelectorAll(".aia-quick-chip").forEach((chip) => {
      chip.onclick = () => {
        if (state.textareaEl) {
          state.textareaEl.value = chip.textContent;
          state.textareaEl.focus();
        }
      };
    });
    container.appendChild(empty);
    return;
  }

  state.messages.forEach((msg) => {
    const item = document.createElement("div");
    item.className = `aia-msg ${msg.role}`;

    if (msg.role === "assistant" && ((Array.isArray(msg.steps) && msg.steps.length > 0) || msg.isStreaming)) {
      const actEl = createActivityElement(msg);
      msg._actContainer = actEl;
      item.appendChild(actEl);
    }

    const bubble = document.createElement("div");
    bubble.className = "aia-msg-bubble";

    if (Array.isArray(msg.images) && msg.images.length > 0) {
      const imgsWrap = document.createElement("div");
      imgsWrap.className = "aia-msg-images";
      msg.images.forEach((src) => {
        const img = document.createElement("img");
        img.className = "aia-msg-img";
        img.src = src;
        img.title = "点击在新标签页查看大图";
        img.onclick = () => {
          const win = window.open();
          if (win) {
            win.document.write(`<img src="${src}" style="max-width:100%;height:auto;background:#111;" />`);
          }
        };
        imgsWrap.appendChild(img);
      });
      bubble.appendChild(imgsWrap);
    }

    const textNode = document.createElement("div");
    textNode.className = "aia-msg-text";
    setMessageTextContent(msg, textNode);
    msg._textEl = textNode;
    bubble.appendChild(textNode);

    item.appendChild(bubble);

    if (Array.isArray(msg.toolLogs) && msg.toolLogs.length > 0) {
      const toolsRow = document.createElement("div");
      toolsRow.className = "aia-msg-meta";
      msg.toolLogs.forEach((t) => {
        const tag = document.createElement("span");
        tag.className = "aia-tool-tag";
        tag.textContent = `🔍 ${t}`;
        toolsRow.appendChild(tag);
      });
      item.appendChild(toolsRow);
    }

    if (msg.applied) {
      const meta = document.createElement("div");
      meta.className = "aia-msg-meta";

      const tag = document.createElement("span");
      tag.className = "aia-applied-tag";
      tag.textContent = msg.undone ? "已撤销修改" : "✓ 已应用到当前画布";
      meta.appendChild(tag);

      if (msg.beforeSnapshot && !msg.undone) {
        const undoBtn = document.createElement("button");
        undoBtn.className = "aia-undo-btn";
        undoBtn.textContent = "撤销此次修改";
        undoBtn.onclick = async () => {
          undoBtn.disabled = true;
          try {
            const { activeWf } = getActiveWorkflowInfo();
            await app.loadGraphData(msg.beforeSnapshot, true, true, activeWf || null);
            msg.undone = true;
            renderMessages();
            updateWorkflowBadge();
            await saveCurrentConversation();
          } catch (err) {
            undoBtn.disabled = false;
            alert(`撤销失败: ${err.message || err}`);
          }
        };
        meta.appendChild(undoBtn);
      }

      item.appendChild(meta);
    }

    container.appendChild(item);
  });

  if (autoScroll) {
    scrollToBottomProgrammatically(container);
  } else {
    state.isProgrammaticScroll = true;
    container.scrollTop = prevScrollTop;
    state.lastKnownScrollTop = container.scrollTop;
    requestAnimationFrame(() => {
      state.isProgrammaticScroll = false;
    });
  }
}

function updateStreamingMessageDOM(msg) {
  const el = state.messagesEl;
  const autoScroll = shouldAutoScroll(el);

  if (msg._textEl) {
    setMessageTextContent(msg, msg._textEl);
  }
  if (msg._actContainer && msg._actContainer.parentElement) {
    const nextAct = createActivityElement(msg);
    msg._actContainer.replaceWith(nextAct);
    msg._actContainer = nextAct;
  }
  if (autoScroll && el) {
    scrollToBottomProgrammatically(el);
  }
}

function updateComposerState() {
  if (state.sendBtnEl) {
    state.sendBtnEl.disabled = false;
    state.sendBtnEl.textContent = state.isSending ? "■" : "↑";
    state.sendBtnEl.title = state.isSending ? "停止生成" : "发送 (Enter)";
  }
  if (state.textareaEl) {
    state.textareaEl.disabled = state.isSending;
  }
}

function formatToolCallTag(name, params) {
  const args = params || {};
  if (name === "update_node_params") {
    return `修改节点参数 (#${args.node_id ?? ""})`;
  }
  if (name === "add_node") {
    return `添加节点 (${args.type || ""})`;
  }
  if (name === "remove_nodes") {
    const ids = Array.isArray(args.node_ids) ? args.node_ids.join(",") : "";
    return `删除节点 (#${ids})`;
  }
  if (name === "connect_nodes") {
    return `连接节点 (${args.origin_id}->${args.target_id})`;
  }
  if (name === "disconnect_input") {
    return `断开连线 (#${args.node_id}[${args.input_slot}])`;
  }
  if (name === "list_installed_plugins") {
    return `查看已装插件${args.keyword ? ` (${args.keyword})` : ""}`;
  }
  if (name === "list_plugin_files") {
    return `浏览插件目录 (${args.plugin || ""})`;
  }
  if (name === "read_plugin_file") {
    return `读取插件文件 (${args.plugin || ""}/${args.file_path || ""})`;
  }
  if (name === "fetch_webpage") {
    return `访问网页 (${args.url || ""})`;
  }
  if (name === "search_models") {
    return `搜索模型 (${args.category || "all"}${args.keyword ? `: ${args.keyword}` : ""})`;
  }
  if (name === "search_nodes") {
    const scope = [args.plugin, args.keyword].filter(Boolean).join(" · ");
    return `搜索节点 (${scope || "全部"})`;
  }
  if (name === "get_node_schema") {
    return `查看节点 (${args.node_type || ""})`;
  }
  return name;
}

async function handleSend() {
  if (state.isSending) {
    state.abortController?.abort();
    return;
  }
  if (!state.textareaEl) return;
  const text = state.textareaEl.value.trim();
  const images = [...state.pendingImages];
  if (!text && images.length === 0) return;

  const selectedConfigId = state.modelSelectEl?.value || state.store.active_id;
  const activeCfg = (state.store?.configs || []).find((c) => c.id === selectedConfigId) || state.store?.configs?.[0];
  if (!activeCfg || !activeCfg.base_url || !activeCfg.model) {
    state.messages.push({
      role: "error",
      content: "请先点击左下角「⚙ 配置」填写 Base URL、API Key 和模型名称。",
    });
    renderMessages();
    return;
  }

  state.textareaEl.value = "";
  state.pendingImages = [];
  renderPendingImages();

  if (state.messages.length === 0 && (!state.currentConvId || state.currentConvTitle === "新对话")) {
    const fallbackTitle = text || "[图片对话]";
    state.currentConvTitle = fallbackTitle.replace(/\s+/g, " ").slice(0, 22);
    updateHeaderTitle();
  }

  const priorHistory = [...state.messages];
  state.messages.push({ role: "user", content: text, images });

  const streamingMsg = {
    role: "assistant",
    content: "",
    isStreaming: true,
    activityOpen: true,
    statusText: "正在思考...",
    steps: [
      { id: "init", title: "分析当前工作流与需求", status: "running", meta: "" },
    ],
    toolLogs: [],
    applied: false,
    beforeSnapshot: null,
    undone: false,
  };
  state.messages.push(streamingMsg);
  state.isSending = true;
  state.userScrolledUp = false;
  state.abortController = new AbortController();
  renderMessages(true);
  updateComposerState();

  let streamedText = "";
  let lastStatusText = "";
  let submitStepCreated = false;
  let thoughtStepCreated = false;
  let lastThrottleTime = 0;

  try {
    const beforeSnapshot = serializeCurrentGraph();
    const { activeWf, cleanName } = getActiveWorkflowInfo();

    const turnResult = await runWorkflowAgentTurn({
      configId: activeCfg.id,
      model: activeCfg.model,
      temperature: activeCfg.temperature ?? 0.2,
      history: priorHistory,
      agentHistory: state.agentHistory,
      userText: text,
      userImages: images,
      workflow: beforeSnapshot,
      workflowName: cleanName,
      signal: state.abortController.signal,
      onEvent: (evt) => {
        if (!evt) return;
        const initStep = streamingMsg.steps.find((s) => s.id === "init");
        if (initStep && initStep.status === "running") {
          initStep.status = "done";
        }

        if (evt.类型 === "AI文本片段") {
          streamedText += evt.内容 || "";
          const trimmedThought = streamedText.trim();
          if (!trimmedThought) return;
          if (!thoughtStepCreated) {
            thoughtStepCreated = true;
            streamingMsg.steps.push({
              id: `thought-${streamingMsg.steps.length}`,
              title: "模型思考与中间输出",
              status: "running",
              meta: "",
              detail: "",
            });
          }
          const curThought = streamingMsg.steps.findLast((s) => s.id.startsWith("thought-"));
          if (curThought) {
            curThought.detail = trimmedThought;
            curThought.meta = `${trimmedThought.length} 字符`;
          }
          streamingMsg.statusText = "正在思考...";
          const now = Date.now();
          if (now - lastThrottleTime > 100) {
            lastThrottleTime = now;
            updateStreamingMessageDOM(streamingMsg);
          }
        } else if (evt.类型 === "工具调用参数片段") {
          if (evt.工具名称 === "__submit_result__") {
            const curThought = streamingMsg.steps.findLast((s) => s.id.startsWith("thought-"));
            if (curThought && curThought.status === "running") curThought.status = "done";

            if (!submitStepCreated) {
              submitStepCreated = true;
              streamingMsg.steps.push({
                id: `submit-${evt.模型请求序号}`,
                title: "生成回复与工作流方案",
                status: "running",
                meta: "",
              });
            }
            const curSubmit = streamingMsg.steps[streamingMsg.steps.length - 1];
            const charLen = (evt.已累积参数 || "").length;
            curSubmit.meta = `${charLen} 字符`;
            streamingMsg.statusText = `正在生成回复与工作流 (${charLen} 字符)...`;

            const partialReply = extractPartialReplyFromJsonArgs(evt.已累积参数);
            if (partialReply) {
              streamingMsg.content = partialReply;
            }
            const now = Date.now();
            if (now - lastThrottleTime > 80) {
              lastThrottleTime = now;
              updateStreamingMessageDOM(streamingMsg);
            }
          } else {
            const now = Date.now();
            if (now - lastThrottleTime > 120) {
              lastThrottleTime = now;
              streamingMsg.statusText = `正在准备调用 ${evt.工具名称}...`;
              updateStreamingMessageDOM(streamingMsg);
            }
          }
        } else if (evt.类型 === "工具调用开始") {
          const curThought = streamingMsg.steps.findLast((s) => s.id.startsWith("thought-"));
          if (curThought && curThought.status === "running") curThought.status = "done";

          if (evt.工具名称 === "__submit_result__") {
            const curSubmit = streamingMsg.steps.find((s) => s.id === `submit-${evt.模型请求序号}`);
            if (curSubmit) {
              curSubmit.status = "done";
            }
            streamingMsg.statusText = "正在校验工作流结果...";
          } else {
            const tag = formatToolCallTag(evt.工具名称, evt.参数);
            if (!streamingMsg.toolLogs.includes(tag)) {
              streamingMsg.toolLogs.push(tag);
            }
            streamingMsg.steps.push({
              id: evt.id || `tool-${streamingMsg.steps.length}`,
              title: tag,
              status: "running",
              meta: "执行中",
              detail: JSON.stringify(evt.参数 || {}, null, 2),
            });
            streamingMsg.statusText = `正在执行：${tag}`;
          }
          updateStreamingMessageDOM(streamingMsg);
        } else if (evt.类型 === "工具调用结果") {
          if (evt.工具名称 !== "__submit_result__") {
            const step = streamingMsg.steps.find((s) => s.id === evt.id);
            if (step) {
              step.status = evt.结果?.结果 === "失败" ? "fail" : "done";
              step.meta = `${evt.耗时ms ?? 0} ms`;
              step.detail = `${step.detail ? `参数:\n${step.detail}\n\n` : ""}结果:\n${JSON.stringify(evt.结果, null, 2)}`;
            }
            updateStreamingMessageDOM(streamingMsg);
          }
        } else if (evt.类型 === "工具调用失败") {
          const step = streamingMsg.steps.find((s) => s.id === evt.id);
          if (step) {
            step.status = "fail";
            step.meta = "失败";
            step.detail = evt.错误信息 || "";
          }
          updateStreamingMessageDOM(streamingMsg);
        } else if (evt.类型 === "校验失败") {
          submitStepCreated = false;
          thoughtStepCreated = false;
          streamingMsg.steps.push({
            id: `val-${evt.当前次数}`,
            title: `工作流校验未通过，自动修正 (${evt.当前次数}/${evt.最大次数})`,
            status: "warn",
            meta: "重试中",
            detail: evt.错误信息 || "",
            open: true,
          });
          streamingMsg.statusText = `校验未通过，正在自动修正 (${evt.当前次数}/${evt.最大次数})...`;
          streamedText = "";
          updateStreamingMessageDOM(streamingMsg);
        } else if (evt.类型 === "错误") {
          lastStatusText = evt.错误信息 || "执行出错";
        }
      },
    });

    streamingMsg.isStreaming = false;
    streamingMsg.activityOpen = false;
    streamingMsg.steps.forEach((s) => {
      if (s.status === "running") s.status = "done";
    });

    if (Array.isArray(turnResult?.消息列表) && turnResult.消息列表.length > 0) {
      state.agentHistory = turnResult.消息列表;
    }

    if (turnResult?.结果) {
      const { reply, workflow } = turnResult.结果;
      streamingMsg.content = reply || (workflow ? "已完成工作流修改。" : "完成。");
      streamingMsg.statusText = workflow ? "已完成工作流修改" : "已完成回复";

      const isWorkflowActuallyChanged = Boolean(
        workflow &&
        beforeSnapshot &&
        (JSON.stringify(workflow.nodes) !== JSON.stringify(beforeSnapshot.nodes) ||
          JSON.stringify(workflow.links) !== JSON.stringify(beforeSnapshot.links)),
      );

      if (workflow && isWorkflowActuallyChanged) {
        try {
          await applyWorkflowToCanvas(workflow, activeWf);
          streamingMsg.applied = true;
          streamingMsg.beforeSnapshot = beforeSnapshot;
        } catch (applyErr) {
          if (beforeSnapshot) {
            try {
              await app.loadGraphData(beforeSnapshot, true, true, activeWf || null);
            } catch {}
          }
          streamingMsg.role = "error";
          streamingMsg.content = `AI 生成了修改结果，但应用到画布失败（已自动回退）：${applyErr.message || applyErr}`;
        }
      }
    } else if (turnResult?.结束原因 === "中断") {
      streamingMsg.content = streamedText.trim() || "已停止生成。";
      streamingMsg.statusText = "已停止";
    } else {
      streamingMsg.role = "error";
      streamingMsg.statusText = "执行失败";
      streamingMsg.content = streamedText.trim()
        ? `${streamedText.trim()}\n\n[结束原因] ${turnResult?.结束原因 || "未能提取结构化结果"}`
        : `智能体未能完成任务（${turnResult?.结束原因 || lastStatusText || "未知原因"}）`;
    }
  } catch (err) {
    streamingMsg.isStreaming = false;
    streamingMsg.activityOpen = false;
    if (err?.name === "AbortError" || state.abortController?.signal?.aborted) {
      streamingMsg.content = streamedText.trim() || "已停止生成。";
      streamingMsg.statusText = "已停止";
    } else {
      streamingMsg.role = "error";
      streamingMsg.statusText = "执行异常";
      streamingMsg.content = `执行异常: ${err?.message || err}`;
    }
  } finally {
    delete streamingMsg._actContainer;
    delete streamingMsg._textEl;
    state.isSending = false;
    state.abortController = null;
    renderMessages();
    updateComposerState();
    updateWorkflowBadge();
    await saveCurrentConversation();
    if (state.textareaEl) state.textareaEl.focus();
  }
}

function openProviderPickerModal(title, subtitle) {
  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "aia-modal-backdrop";

    const modal = document.createElement("div");
    modal.className = "aia-modal picker";
    modal.innerHTML = `
      <div class="aia-modal-header">
        <div>
          <div class="aia-modal-title">${title}</div>
          <div class="aia-modal-subtitle">${subtitle}</div>
        </div>
        <button class="aia-modal-close" title="关闭">&times;</button>
      </div>
      <div class="aia-provider-grid" id="aia-provider-grid"></div>
    `;
    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);

    const finish = (res) => {
      backdrop.remove();
      resolve(res);
    };

    modal.querySelector(".aia-modal-close").onclick = () => finish(null);
    backdrop.onclick = (e) => {
      if (e.target === backdrop) finish(null);
    };

    const grid = modal.querySelector("#aia-provider-grid");
    PRESET_PROVIDERS.forEach((p) => {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "aia-provider-card";
      card.innerHTML = `
        <div class="aia-provider-card-head">
          <span>${p.name}</span>
          <span class="aia-provider-card-tag">${p.model}</span>
        </div>
        <div class="aia-provider-card-desc">${p.url}</div>
      `;
      card.onclick = () => finish({ type: "preset", provider: p });
      grid.appendChild(card);
    });

    const customCard = document.createElement("button");
    customCard.type = "button";
    customCard.className = "aia-provider-card";
    customCard.innerHTML = `
      <div class="aia-provider-card-head">
        <span>自定义接口</span>
        <span class="aia-provider-card-tag">手动填写</span>
      </div>
      <div class="aia-provider-card-desc">自行填写任意 OpenAI 兼容 Base URL 与模型</div>
    `;
    customCard.onclick = () => finish({ type: "custom" });
    grid.appendChild(customCard);
  });
}

function openModelDropdown(anchorEl, models, currentModel, onSelect) {
  document.querySelectorAll(".aia-dropdown-menu").forEach((el) => el.remove());

  const menu = document.createElement("div");
  menu.className = "aia-dropdown-menu";

  models.forEach((m) => {
    const item = document.createElement("button");
    item.type = "button";
    item.className = `aia-dropdown-item ${m === currentModel ? "active" : ""}`;
    item.innerHTML = `<span>${m}</span>${m === currentModel ? "<span>✓</span>" : ""}`;
    item.onclick = () => {
      menu.remove();
      onSelect(m);
    };
    menu.appendChild(item);
  });

  document.body.appendChild(menu);
  const rect = anchorEl.getBoundingClientRect();
  const width = Math.max(220, Math.min(340, rect.width + 120));
  menu.style.width = `${width}px`;
  menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`;
  menu.style.top = `${Math.min(window.innerHeight - 250, rect.bottom + 4)}px`;

  const closeHandler = (e) => {
    if (!menu.contains(e.target) && e.target !== anchorEl) {
      menu.remove();
      document.removeEventListener("pointerdown", closeHandler);
    }
  };
  setTimeout(() => document.addEventListener("pointerdown", closeHandler), 10);
}

async function openSettingsModal() {
  document.querySelectorAll(".aia-modal-backdrop").forEach((el) => el.remove());
  await fetchStore();

  let draftStore = JSON.parse(JSON.stringify(state.store));
  if (!Array.isArray(draftStore.configs) || draftStore.configs.length === 0) {
    draftStore.configs = [
      {
        id: genId(),
        name: "OpenAI",
        base_url: "https://api.openai.com/v1",
        api_key: "",
        model: "gpt-4o-mini",
        models: ["gpt-4o-mini", "gpt-4o"],
        temperature: 0.2,
        is_enabled: true,
        has_api_key: false,
        api_key_masked: "",
      },
    ];
    draftStore.active_id = draftStore.configs[0].id;
  }

  let selectedId = draftStore.active_id || draftStore.configs[0].id;
  let showKey = false;
  let testStatus = null; // { ok: boolean, text: string }

  const backdrop = document.createElement("div");
  backdrop.className = "aia-modal-backdrop";

  const modal = document.createElement("div");
  modal.className = "aia-modal";
  modal.innerHTML = `
    <div class="aia-modal-header">
      <div>
        <div class="aia-modal-title">AI 模型服务配置</div>
        <div class="aia-modal-subtitle">支持多服务商切换、预设模板与自动拉取模型列表</div>
      </div>
      <button class="aia-modal-close" title="关闭">&times;</button>
    </div>
    <div class="aia-modal-grid">
      <div class="aia-cfg-sidebar">
        <button class="aia-btn primary" id="aia-add-cfg-btn" style="width:100%;">+ 新增配置</button>
        <div class="aia-cfg-list" id="aia-cfg-list"></div>
      </div>
      <div class="aia-cfg-editor" id="aia-cfg-editor"></div>
    </div>
    <div class="aia-modal-footer">
      <div id="aia-save-error" class="aia-field-hint" style="color:#f87171;"></div>
      <div class="aia-modal-footer-right">
        <button class="aia-btn" id="aia-cfg-cancel">取消</button>
        <button class="aia-btn primary" id="aia-cfg-save">保存配置</button>
      </div>
    </div>
  `;
  backdrop.appendChild(modal);
  document.body.appendChild(backdrop);

  const listEl = modal.querySelector("#aia-cfg-list");
  const editorEl = modal.querySelector("#aia-cfg-editor");
  const saveErrEl = modal.querySelector("#aia-save-error");

  const close = () => {
    document.querySelectorAll(".aia-dropdown-menu").forEach((el) => el.remove());
    backdrop.remove();
  };

  modal.querySelector(".aia-modal-close").onclick = close;
  modal.querySelector("#aia-cfg-cancel").onclick = close;
  backdrop.onclick = (e) => {
    if (e.target === backdrop) close();
  };

  function getSelectedItem() {
    return draftStore.configs.find((c) => c.id === selectedId) || draftStore.configs[0];
  }

  function renderSidebarList() {
    listEl.innerHTML = "";
    draftStore.configs.forEach((cfg, idx) => {
      const item = document.createElement("div");
      item.className = `aia-cfg-item ${cfg.id === selectedId ? "selected" : ""}`;
      const isDefault = cfg.id === draftStore.active_id;

      item.innerHTML = `
        <div class="aia-cfg-item-top">
          <div class="aia-cfg-item-name">
            <span class="aia-dot ${cfg.is_enabled !== false ? "on" : ""}"></span>
            <span>${cfg.name || "未命名配置"}</span>
          </div>
        </div>
        <div class="aia-cfg-item-sub">${cfg.model || "未填模型"}</div>
        <div class="aia-cfg-item-ops">
          <div style="display:flex;gap:3px;">
            <button class="aia-mini-btn ${isDefault ? "active-tag" : ""}" data-act="default">${isDefault ? "默认" : "设为默认"}</button>
            <button class="aia-mini-btn" data-act="up" ${idx === 0 ? "disabled" : ""}>↑</button>
            <button class="aia-mini-btn" data-act="down" ${idx === draftStore.configs.length - 1 ? "disabled" : ""}>↓</button>
          </div>
          <button class="aia-mini-btn danger" data-act="del" ${draftStore.configs.length <= 1 ? "disabled" : ""}>删除</button>
        </div>
      `;

      item.onclick = (e) => {
        const act = e.target?.dataset?.act;
        if (act === "default") {
          e.stopPropagation();
          draftStore.active_id = cfg.id;
          renderSidebarList();
          return;
        }
        if (act === "up" && idx > 0) {
          e.stopPropagation();
          [draftStore.configs[idx - 1], draftStore.configs[idx]] = [draftStore.configs[idx], draftStore.configs[idx - 1]];
          renderSidebarList();
          return;
        }
        if (act === "down" && idx < draftStore.configs.length - 1) {
          e.stopPropagation();
          [draftStore.configs[idx + 1], draftStore.configs[idx]] = [draftStore.configs[idx], draftStore.configs[idx + 1]];
          renderSidebarList();
          return;
        }
        if (act === "del" && draftStore.configs.length > 1) {
          e.stopPropagation();
          draftStore.configs.splice(idx, 1);
          if (draftStore.active_id === cfg.id) {
            draftStore.active_id = draftStore.configs[0].id;
          }
          if (selectedId === cfg.id) {
            selectedId = draftStore.configs[0].id;
            showKey = false;
            testStatus = null;
          }
          renderAll();
          return;
        }
        selectedId = cfg.id;
        showKey = false;
        testStatus = null;
        renderAll();
      };

      listEl.appendChild(item);
    });
  }

  function renderEditor() {
    const cfg = getSelectedItem();
    if (!cfg) {
      editorEl.innerHTML = `<div class="aia-field-hint">请在左侧新增一个 AI 配置</div>`;
      return;
    }

    const matchedProvider = findProviderByUrl(cfg.base_url);
    const candidateModels = Array.isArray(cfg.models) && cfg.models.length > 0
      ? cfg.models
      : (matchedProvider?.models || []);

    const badgeHtml = testStatus
      ? `<span class="aia-badge ${testStatus.ok ? "ok" : "err"}">${testStatus.text}</span>`
      : "";

    const keyLinkHtml = matchedProvider?.apikeyUrl
      ? `<a class="aia-link" href="${matchedProvider.apikeyUrl}" target="_blank" rel="noopener">获取 API Key ↗</a>`
      : "";

    editorEl.innerHTML = `
      <div class="aia-editor-head">
        <div class="aia-editor-title-row">
          <strong style="font-size:15px;">${cfg.name || "未命名配置"}</strong>
          ${badgeHtml}
        </div>
        <div style="display:flex;gap:6px;align-items:center;">
          <button class="aia-btn" id="aia-apply-preset-btn">套用预设</button>
          <button class="aia-btn" id="aia-test-btn">测试连接</button>
        </div>
      </div>

      <div class="aia-form-grid">
        <div class="aia-field">
          <label>配置名称</label>
          <input type="text" id="aia-ed-name" placeholder="例如：DeepSeek 主力" />
        </div>

        <div class="aia-field">
          <label>启用状态</label>
          <label class="aia-checkbox-wrap">
            <input type="checkbox" id="aia-ed-enabled" />
            <span style="font-size:12.5px;color:#d4d4d8;">在聊天栏下拉中显示</span>
          </label>
        </div>

        <div class="aia-field aia-form-full">
          <label>Base URL</label>
          <input type="text" id="aia-ed-url" placeholder="https://api.openai.com/v1" />
        </div>

        <div class="aia-field aia-form-full">
          <div class="aia-field-label-row">
            <label>API Key</label>
            ${keyLinkHtml}
          </div>
          <div class="aia-input-row">
            <input type="${showKey ? "text" : "password"}" id="aia-ed-key" placeholder="${cfg.has_api_key ? `已保存：${cfg.api_key_masked}（留空则保持不变）` : "sk-..."}" autocomplete="off" />
            <button class="aia-btn" type="button" id="aia-toggle-key-btn">${showKey ? "隐藏" : "显示"}</button>
          </div>
          <span class="aia-field-hint">${cfg.has_api_key ? `当前已保存密钥 ${cfg.api_key_masked}；只有输入新密钥时才会覆盖` : "本地 Ollama 可留空"}</span>
        </div>

        <div class="aia-field aia-form-full">
          <label>模型名称 (Model)</label>
          <div class="aia-input-row">
            <input type="text" id="aia-ed-model" placeholder="例如：gpt-4o-mini / deepseek-chat" />
            ${candidateModels.length > 0 ? `<button class="aia-btn" type="button" id="aia-pick-model-btn">选择 (${candidateModels.length}) ▾</button>` : ""}
            <button class="aia-btn" type="button" id="aia-fetch-models-btn">拉取模型</button>
          </div>
          <span class="aia-field-hint" id="aia-model-fetch-hint">可直接填写模型名，或点击「拉取模型」自动获取可用列表</span>
        </div>

        <div class="aia-field">
          <label>Temperature (温度)</label>
          <input type="number" id="aia-ed-temp" step="0.1" min="0" max="2" />
          <span class="aia-field-hint">修改工作流建议 0.1 ~ 0.3，越低越稳定</span>
        </div>
      </div>
    `;

    const nameIn = editorEl.querySelector("#aia-ed-name");
    const enabledIn = editorEl.querySelector("#aia-ed-enabled");
    const urlIn = editorEl.querySelector("#aia-ed-url");
    const keyIn = editorEl.querySelector("#aia-ed-key");
    const modelIn = editorEl.querySelector("#aia-ed-model");
    const tempIn = editorEl.querySelector("#aia-ed-temp");

    nameIn.value = cfg.name || "";
    enabledIn.checked = cfg.is_enabled !== false;
    urlIn.value = cfg.base_url || "";
    keyIn.value = cfg.api_key || "";
    modelIn.value = cfg.model || "";
    tempIn.value = cfg.temperature ?? 0.2;

    nameIn.oninput = () => {
      cfg.name = nameIn.value;
      renderSidebarList();
    };
    enabledIn.onchange = () => {
      cfg.is_enabled = enabledIn.checked;
      renderSidebarList();
    };
    urlIn.oninput = () => {
      cfg.base_url = urlIn.value.trim();
    };
    keyIn.oninput = () => {
      cfg.api_key = keyIn.value;
    };
    modelIn.oninput = () => {
      cfg.model = modelIn.value.trim();
      renderSidebarList();
    };
    tempIn.oninput = () => {
      cfg.temperature = parseFloat(tempIn.value || "0.2");
    };

    editorEl.querySelector("#aia-toggle-key-btn").onclick = () => {
      showKey = !showKey;
      renderEditor();
    };

    const pickBtn = editorEl.querySelector("#aia-pick-model-btn");
    if (pickBtn) {
      pickBtn.onclick = () => {
        openModelDropdown(pickBtn, candidateModels, cfg.model, (picked) => {
          cfg.model = picked;
          renderAll();
        });
      };
    }

    editorEl.querySelector("#aia-fetch-models-btn").onclick = async (e) => {
      const btn = e.currentTarget;
      const hint = editorEl.querySelector("#aia-model-fetch-hint");
      btn.disabled = true;
      btn.textContent = "拉取中...";
      try {
        const resp = await fetch("/ai-assistant/models", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: cfg.id,
            base_url: cfg.base_url,
            api_key: cfg.api_key,
          }),
        });
        const data = await resp.json();
        if (data.success && Array.isArray(data.models) && data.models.length > 0) {
          cfg.models = data.models;
          if (!cfg.model) cfg.model = data.models[0];
          renderAll();
          const newHint = editorEl.querySelector("#aia-model-fetch-hint");
          if (newHint) newHint.textContent = data.message;
        } else {
          hint.textContent = data.message || "未获取到模型";
        }
      } catch (err) {
        hint.textContent = `拉取异常: ${err.message || err}`;
      } finally {
        btn.disabled = false;
        btn.textContent = "拉取模型";
      }
    };

    editorEl.querySelector("#aia-apply-preset-btn").onclick = async () => {
      const res = await openProviderPickerModal("选择服务商预设", "套用后将更新当前配置的接口地址与候选模型");
      if (!res) return;
      if (res.type === "preset") {
        cfg.name = res.provider.name;
        cfg.base_url = res.provider.url;
        cfg.model = res.provider.model;
        cfg.models = [...res.provider.models];
      } else {
        cfg.base_url = "";
        cfg.model = "";
        cfg.models = [];
      }
      testStatus = null;
      renderAll();
    };

    editorEl.querySelector("#aia-test-btn").onclick = async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = "测试中...";
      try {
        const resp = await fetch("/ai-assistant/test", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: cfg.id,
            base_url: cfg.base_url,
            api_key: cfg.api_key,
            model: cfg.model,
          }),
        });
        const data = await resp.json();
        testStatus = { ok: !!data.success, text: data.message || (data.success ? "连接正常" : "连接失败") };
        renderEditor();
      } catch (err) {
        testStatus = { ok: false, text: `测试异常: ${err.message || err}` };
        renderEditor();
      }
    };
  }

  function renderAll() {
    renderSidebarList();
    renderEditor();
  }

  modal.querySelector("#aia-add-cfg-btn").onclick = async () => {
    const res = await openProviderPickerModal("新增 AI 模型配置", "选择一个常用服务商预设，或手动自定义接口");
    if (!res) return;
    const newItem = res.type === "preset"
      ? {
          id: genId(),
          name: res.provider.name,
          base_url: res.provider.url,
          api_key: "",
          model: res.provider.model,
          models: [...res.provider.models],
          temperature: 0.2,
          is_enabled: true,
          has_api_key: false,
          api_key_masked: "",
        }
      : {
          id: genId(),
          name: "自定义模型",
          base_url: "",
          api_key: "",
          model: "",
          models: [],
          temperature: 0.2,
          is_enabled: true,
          has_api_key: false,
          api_key_masked: "",
        };
    draftStore.configs.push(newItem);
    selectedId = newItem.id;
    showKey = false;
    testStatus = null;
    renderAll();
  };

  modal.querySelector("#aia-cfg-save").onclick = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    saveErrEl.textContent = "";
    try {
      const resp = await fetch("/ai-assistant/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draftStore),
      });
      const data = await resp.json();
      if (data.success && data.store) {
        state.store = data.store;
        renderModelSelect();
        close();
      } else {
        saveErrEl.textContent = data.error || "保存失败";
      }
    } catch (err) {
      saveErrEl.textContent = `保存异常: ${err.message || err}`;
    } finally {
      btn.disabled = false;
    }
  };

  renderAll();
}

function mountPanel(container) {
  container.innerHTML = "";
  const root = document.createElement("div");
  root.className = "aia-sidebar-root";

  root.innerHTML = `
    <aside class="aia-left-rail">
      <div class="aia-rail-top">
        <div class="aia-rail-brand-row">
          <div class="aia-brand">
            <span class="aia-brand-icon">✨</span>
            <span>AI 工作流</span>
          </div>
          <div class="aia-rail-tools">
            <button class="aia-icon-btn" id="aia-search-toggle-btn" title="搜索历史对话">🔍</button>
            <button class="aia-icon-btn" id="aia-collapse-rail-btn" title="折叠历史栏">◧</button>
          </div>
        </div>
        <button class="aia-new-chat-pill" id="aia-rail-new-btn">＋ 开启新对话</button>
      </div>
      <div class="aia-rail-search-wrap" id="aia-rail-search-wrap">
        <input type="text" class="aia-history-search" id="aia-history-search" placeholder="搜索对话或工作流..." />
      </div>
      <div class="aia-history-list" id="aia-history-list"></div>
      <div class="aia-rail-footer">
        <button class="aia-rail-settings-btn" id="aia-rail-settings-btn" title="配置 AI 模型服务">
          <span class="aia-rail-settings-left">
            <span>⚙</span>
            <span class="aia-rail-settings-name" id="aia-rail-settings-name">配置</span>
          </span>
        </button>
      </div>
    </aside>

    <main class="aia-main-chat">
      <div class="aia-header">
        <div class="aia-header-left">
          <div class="aia-collapsed-controls">
            <button class="aia-icon-btn" id="aia-expand-rail-btn" title="展开历史栏">◧</button>
            <button class="aia-icon-btn" id="aia-header-new-btn" title="开启新对话">＋</button>
          </div>
          <div class="aia-header-titles">
            <div class="aia-title" id="aia-header-title">新对话</div>
            <div class="aia-wf-badge" id="aia-wf-badge">读取画布中...</div>
          </div>
        </div>
        <div class="aia-header-actions">
          <button class="aia-icon-btn" id="aia-settings-btn" title="设置">⚙</button>
        </div>
      </div>

      <div class="aia-messages" id="aia-messages"></div>

      <div class="aia-composer">
        <div class="aia-composer-card" id="aia-composer-card">
          <div class="aia-pending-images" id="aia-pending-images"></div>
          <textarea class="aia-textarea" id="aia-textarea" placeholder="描述你想怎么修改当前工作流...（支持 Ctrl+V 粘贴或拖拽图片）"></textarea>
          <div class="aia-composer-footer">
            <select class="aia-model-select" id="aia-model-select" title="切换当前使用的 AI 配置"></select>
            <div class="aia-composer-right">
              <input type="file" id="aia-file-input" accept="image/*" multiple style="display:none;" />
              <button class="aia-icon-btn" id="aia-attach-btn" type="button" title="上传图片（需视觉模型支持）">📎</button>
              <button class="aia-send-btn" id="aia-send-btn" title="发送">↑</button>
            </div>
          </div>
        </div>
      </div>
    </main>
  `;

  container.appendChild(root);

  state.hostPanelEl = findHostSplitterPanel(container);
  if (state.hostPanelEl) {
    state.prevHostFlexBasis = state.hostPanelEl.style.flexBasis || "";
    state.prevHostMaxWidth = state.hostPanelEl.style.maxWidth || "";
    applyHostPanelWidth();
  }

  state.resizeObserver = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const w = entry.contentRect?.width || 0;
      if (w > 0 && w < 460 && !state.railCollapsed) {
        root.classList.add("rail-collapsed");
      } else if (w >= 460 && !state.railCollapsed) {
        root.classList.remove("rail-collapsed");
      }
    }
  });
  state.resizeObserver.observe(root);

  state.mountedRoot = root;
  state.titleEl = root.querySelector("#aia-header-title");
  state.wfBadgeEl = root.querySelector("#aia-wf-badge");
  state.railSettingsNameEl = root.querySelector("#aia-rail-settings-name");
  state.searchWrapEl = root.querySelector("#aia-rail-search-wrap");
  state.searchInputEl = root.querySelector("#aia-history-search");
  state.historyListEl = root.querySelector("#aia-history-list");
  state.messagesEl = root.querySelector("#aia-messages");
  state.messagesEl.addEventListener("scroll", () => {
    if (state.isProgrammaticScroll) return;
    const curTop = state.messagesEl.scrollTop;
    if (curTop < state.lastKnownScrollTop - 1) {
      state.userScrolledUp = true;
    } else if (curTop > state.lastKnownScrollTop + 1) {
      state.userScrolledUp = false;
    }
    state.lastKnownScrollTop = curTop;
  });
  state.composerCardEl = root.querySelector("#aia-composer-card");
  state.pendingImagesEl = root.querySelector("#aia-pending-images");
  state.fileInputEl = root.querySelector("#aia-file-input");
  state.modelSelectEl = root.querySelector("#aia-model-select");
  state.textareaEl = root.querySelector("#aia-textarea");
  state.sendBtnEl = root.querySelector("#aia-send-btn");

  root.querySelector("#aia-attach-btn").onclick = () => {
    if (!state.isSending && state.fileInputEl) {
      state.fileInputEl.value = "";
      state.fileInputEl.click();
    }
  };

  state.fileInputEl.onchange = (e) => {
    if (e.target.files?.length) {
      addPendingImageFiles(e.target.files);
    }
  };

  state.textareaEl.addEventListener("paste", (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files = [];
    for (const item of items) {
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      addPendingImageFiles(files);
    }
  });

  state.composerCardEl.addEventListener("dragover", (e) => {
    e.preventDefault();
    state.composerCardEl.classList.add("drag-over");
  });
  state.composerCardEl.addEventListener("dragleave", () => {
    state.composerCardEl.classList.remove("drag-over");
  });
  state.composerCardEl.addEventListener("drop", (e) => {
    e.preventDefault();
    state.composerCardEl.classList.remove("drag-over");
    if (e.dataTransfer?.files?.length) {
      addPendingImageFiles(e.dataTransfer.files);
    }
  });

  root.querySelector("#aia-collapse-rail-btn").onclick = () => toggleRail(true);
  root.querySelector("#aia-expand-rail-btn").onclick = () => toggleRail(false);

  root.querySelector("#aia-search-toggle-btn").onclick = () => {
    state.searchOpen = !state.searchOpen;
    state.searchWrapEl.classList.toggle("open", state.searchOpen);
    if (state.searchOpen) {
      state.searchInputEl.focus();
    } else {
      state.historyFilter = "";
      state.searchInputEl.value = "";
      renderHistoryList();
    }
  };

  state.searchInputEl.oninput = (e) => {
    state.historyFilter = e.target.value;
    renderHistoryList();
  };

  root.querySelector("#aia-rail-new-btn").onclick = startNewConversation;
  root.querySelector("#aia-header-new-btn").onclick = startNewConversation;

  root.querySelector("#aia-settings-btn").onclick = openSettingsModal;
  root.querySelector("#aia-rail-settings-btn").onclick = openSettingsModal;

  state.modelSelectEl.onchange = () => {
    state.store.active_id = state.modelSelectEl.value;
    renderModelSelect();
  };

  state.sendBtnEl.onclick = handleSend;
  state.textareaEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  });

  syncLayoutClasses();
  updateHeaderTitle();
  updateWorkflowBadge();
  renderHistoryList();
  renderMessages();
  renderModelSelect();
  updateComposerState();
  fetchStore();
  fetchConversationsList().then(() => {
    if (!state.currentConvId && state.messages.length === 0 && state.conversations.length > 0) {
      loadConversation(state.conversations[0].id);
    }
  });
}

function unmountPanel() {
  if (state.resizeObserver) {
    state.resizeObserver.disconnect();
    state.resizeObserver = null;
  }
  restoreHostPanelWidth();
  state.mountedRoot = null;
  state.titleEl = null;
  state.wfBadgeEl = null;
  state.railSettingsNameEl = null;
  state.searchWrapEl = null;
  state.searchInputEl = null;
  state.historyListEl = null;
  state.messagesEl = null;
  state.composerCardEl = null;
  state.pendingImagesEl = null;
  state.fileInputEl = null;
  state.modelSelectEl = null;
  state.textareaEl = null;
  state.sendBtnEl = null;
}

app.registerExtension({
  name: "comfyui.ai.assistant",
  async setup(comfyApp) {
    injectCSS();
    await fetchStore();

    if (comfyApp.extensionManager && typeof comfyApp.extensionManager.registerSidebarTab === "function") {
      comfyApp.extensionManager.registerSidebarTab({
        id: "ai-assistant-tab",
        icon: "aia-tab-icon",
        title: "AI 助手",
        tooltip: "AI 对话编辑当前工作流",
        type: "custom",
        render(el) {
          mountPanel(el);
        },
        destroy() {
          unmountPanel();
        },
      });
    }

    setInterval(() => {
      updateWorkflowBadge();
    }, 1500);
  },
});
