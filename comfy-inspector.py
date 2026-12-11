"""
On-demand inspector for local ComfyUI models, LoRAs, and installed node schemas.
Used by AI Assistant tool calling so large model libraries are searched rather than dumped into prompts.
"""
import inspect
import ipaddress
import json
import re
import socket
import urllib.parse
from html.parser import HTMLParser
from pathlib import Path
from typing import Any, Dict, List, Optional


COMMON_MODEL_CATEGORIES = [
    "checkpoints",
    "loras",
    "vae",
    "upscale_models",
    "controlnet",
    "diffusion_models",
    "unet",
    "clip",
    "text_encoders",
    "embeddings",
]

TOOLS_SCHEMA: List[Dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "search_models",
            "description": (
                "按类别和关键词搜索用户本地 ComfyUI 已安装的模型文件（如大模型 checkpoints、LoRA、VAE、放大模型、ControlNet 等）。"
                "当需要为用户更换或添加模型、LoRA 时，必须先调用此工具确认本地真实存在的文件名。"
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "category": {
                        "type": "string",
                        "description": (
                            "模型类别：checkpoints, loras, vae, upscale_models, controlnet, "
                            "diffusion_models, unet, clip, text_encoders, embeddings, 或 all（跨常用类别搜索）"
                        ),
                    },
                    "keyword": {
                        "type": "string",
                        "description": "搜索关键词（支持空格分隔多个词，大小写不敏感）。留空则列出该类别前若干个文件。",
                    },
                    "limit": {
                        "type": "integer",
                        "description": "最多返回条数，默认 25，最大 40。",
                    },
                },
                "required": ["category"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_installed_plugins",
            "description": (
                "列出用户本地 ComfyUI/custom_nodes 目录下已安装的插件（扩展包）及其各自提供的节点数量。"
                "当用户询问装了哪些插件、或想确认某个插件是否已安装时调用。"
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "keyword": {
                        "type": "string",
                        "description": "可选的插件名过滤关键词，留空则列出全部已安装插件。",
                    },
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search_nodes",
            "description": (
                "按关键词或所属插件名搜索用户本地 ComfyUI 已安装的节点类型（包括原生节点和第三方自定义节点）。"
                "当需要新增节点但不确定准确节点 type 名称时调用。"
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "keyword": {
                        "type": "string",
                        "description": "节点英文类名、中文/英文显示名或分类关键词（支持空格分隔）。若指定了 plugin 可留空。",
                    },
                    "plugin": {
                        "type": "string",
                        "description": "可选，按所属插件目录名过滤（如 comfyui-kjnodes、rgthree-comfy，或 builtin 表示内置节点）。",
                    },
                    "limit": {
                        "type": "integer",
                        "description": "最多返回条数，默认 20，最大 40。",
                    },
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_node_schema",
            "description": "获取指定节点 type 的输入插槽、参数控件（含默认值/部分选项）和输出插槽类型，确保新增或连线节点时参数和插槽完全准确。",
            "parameters": {
                "type": "object",
                "properties": {
                    "node_type": {
                        "type": "string",
                        "description": "准确的节点 type 名称（例如 LoraLoader、KSampler、UpscaleModelLoader 等）。",
                    },
                },
                "required": ["node_type"],
            },
        },
    },
]


def _match_keywords(text: str, keywords: List[str]) -> bool:
    if not keywords:
        return True
    lower = text.lower()
    return all(kw in lower for kw in keywords)


def search_models(category: str = "all", keyword: str = "", limit: int = 25) -> Dict[str, Any]:
    try:
        import folder_paths
    except Exception as exc:
        return {"error": f"无法读取 ComfyUI folder_paths: {exc}"}

    limit = max(1, min(40, int(limit or 25)))
    cat = (category or "all").strip()
    keywords = [k.strip().lower() for k in (keyword or "").split() if k.strip()]

    available_folders = list(getattr(folder_paths, "folder_names_and_paths", {}).keys())
    if cat == "all":
        target_cats = [c for c in COMMON_MODEL_CATEGORIES if c in available_folders]
    elif cat in available_folders:
        target_cats = [cat]
    else:
        return {
            "error": f"未知的模型类别 '{cat}'",
            "available_categories": available_folders,
        }

    results: List[Dict[str, str]] = []
    total_matched = 0
    for c in target_cats:
        try:
            files = folder_paths.get_filename_list(c)
        except Exception:
            continue
        for fname in files:
            if _match_keywords(fname, keywords):
                total_matched += 1
                if len(results) < limit:
                    results.append({"category": c, "filename": fname})

    return {
        "category": cat,
        "keyword": keyword,
        "total_matched": total_matched,
        "returned": len(results),
        "items": results,
    }


def _get_custom_nodes_dirs() -> List[Path]:
    dirs: List[Path] = []
    try:
        import folder_paths
        for p in folder_paths.get_folder_paths("custom_nodes") or []:
            path_obj = Path(p).resolve()
            if path_obj.is_dir() and path_obj not in dirs:
                dirs.append(path_obj)
    except Exception:
        pass

    fallback = Path(__file__).resolve().parent.parent
    if fallback.is_dir() and fallback not in dirs:
        dirs.append(fallback)
    return dirs


def _resolve_node_plugin(cls: Any, custom_dirs: List[Path]) -> str:
    try:
        file_path = Path(inspect.getfile(cls)).resolve()
        for cdir in custom_dirs:
            try:
                rel = file_path.relative_to(cdir)
                if rel.parts:
                    return rel.parts[0]
            except ValueError:
                continue
    except Exception:
        pass
    return "builtin"


def list_installed_plugins(keyword: str = "") -> Dict[str, Any]:
    custom_dirs = _get_custom_nodes_dirs()
    plugin_counts: Dict[str, int] = {}

    for cdir in custom_dirs:
        try:
            for entry in cdir.iterdir():
                if entry.is_dir() and not entry.name.startswith(".") and entry.name != "__pycache__":
                    plugin_counts.setdefault(entry.name, 0)
        except Exception:
            pass

    try:
        import nodes
        mappings = getattr(nodes, "NODE_CLASS_MAPPINGS", {})
        for cls in mappings.values():
            pname = _resolve_node_plugin(cls, custom_dirs)
            if pname != "builtin":
                plugin_counts[pname] = plugin_counts.get(pname, 0) + 1
    except Exception:
        pass

    keywords = [k.strip().lower() for k in (keyword or "").split() if k.strip()]
    items = [
        {"plugin": name, "node_count": count}
        for name, count in sorted(plugin_counts.items(), key=lambda x: (-x[1], x[0].lower()))
        if _match_keywords(name, keywords)
    ]

    return {
        "keyword": keyword,
        "total": len(items),
        "items": items,
    }


def search_nodes(keyword: str = "", plugin: str = "", limit: int = 20) -> Dict[str, Any]:
    try:
        import nodes
    except Exception as exc:
        return {"error": f"无法读取 ComfyUI nodes: {exc}"}

    limit = max(1, min(40, int(limit or 20)))
    keywords = [k.strip().lower() for k in (keyword or "").split() if k.strip()]
    plugin_filter = (plugin or "").strip().lower()
    custom_dirs = _get_custom_nodes_dirs()

    mappings = getattr(nodes, "NODE_CLASS_MAPPINGS", {})
    display_mappings = getattr(nodes, "NODE_DISPLAY_NAME_MAPPINGS", {})

    results: List[Dict[str, str]] = []
    total_matched = 0
    for node_type, cls in mappings.items():
        node_plugin = _resolve_node_plugin(cls, custom_dirs)
        if plugin_filter and plugin_filter not in node_plugin.lower():
            continue

        display_name = str(display_mappings.get(node_type, node_type))
        category = str(getattr(cls, "CATEGORY", ""))
        combined = f"{node_type} {display_name} {category} {node_plugin}"
        if _match_keywords(combined, keywords):
            total_matched += 1
            if len(results) < limit:
                results.append({
                    "type": node_type,
                    "display_name": display_name,
                    "category": category,
                    "plugin": node_plugin,
                })

    return {
        "keyword": keyword,
        "plugin": plugin,
        "total_matched": total_matched,
        "returned": len(results),
        "items": results,
    }


def _simplify_input_spec(spec: Any) -> Any:
    if not isinstance(spec, (tuple, list)) or len(spec) == 0:
        return str(spec)
    first = spec[0]
    meta = spec[1] if len(spec) > 1 and isinstance(spec[1], dict) else {}

    if isinstance(first, list):
        return {
            "type": "COMBO",
            "options_count": len(first),
            "sample_options": [str(x) for x in first[:10]],
        }
    info: Dict[str, Any] = {"type": str(first)}
    for key in ("default", "min", "max", "step"):
        if key in meta:
            info[key] = meta[key]
    return info


def get_node_schema(node_type: str) -> Dict[str, Any]:
    try:
        import nodes
    except Exception as exc:
        return {"error": f"无法读取 ComfyUI nodes: {exc}"}

    mappings = getattr(nodes, "NODE_CLASS_MAPPINGS", {})
    cls = mappings.get(node_type)
    if cls is None:
        return {"error": f"未找到节点 '{node_type}'，请先用 search_nodes 搜索准确的节点名。"}

    input_types_fn = getattr(cls, "INPUT_TYPES", None)
    raw_inputs: Dict[str, Any] = {}
    if callable(input_types_fn):
        try:
            raw_inputs = input_types_fn() or {}
        except Exception as exc:
            raw_inputs = {"_error": str(exc)}

    simplified_inputs: Dict[str, Any] = {}
    for section in ("required", "optional"):
        sec_dict = raw_inputs.get(section)
        if isinstance(sec_dict, dict):
            simplified_inputs[section] = {
                k: _simplify_input_spec(v) for k, v in sec_dict.items()
            }

    return_types = list(getattr(cls, "RETURN_TYPES", ()) or ())
    return_names = list(getattr(cls, "RETURN_NAMES", ()) or return_types)
    outputs = [
        {"slot": i, "type": str(t), "name": str(return_names[i]) if i < len(return_names) else str(t)}
        for i, t in enumerate(return_types)
    ]

    return {
        "type": node_type,
        "display_name": str(getattr(nodes, "NODE_DISPLAY_NAME_MAPPINGS", {}).get(node_type, node_type)),
        "category": str(getattr(cls, "CATEGORY", "")),
        "inputs": simplified_inputs,
        "outputs": outputs,
    }


def validate_workflow(workflow: Any, original_workflow: Any = None) -> Dict[str, Any]:
    """Strictly validate workflow structure, node types, slot bounds, and bidirectional link consistency."""
    if not isinstance(workflow, dict):
        return {"valid": False, "error": "workflow 必须是一个 JSON 对象"}

    wf_nodes = workflow.get("nodes")
    wf_links = workflow.get("links")
    if not isinstance(wf_nodes, list):
        return {"valid": False, "error": "workflow 缺少有效的 nodes 数组"}
    if not isinstance(wf_links, list):
        return {"valid": False, "error": "workflow 缺少有效的 links 数组"}

    original_types = set()
    if isinstance(original_workflow, dict) and isinstance(original_workflow.get("nodes"), list):
        for orig_node in original_workflow["nodes"]:
            if isinstance(orig_node, dict) and isinstance(orig_node.get("type"), str):
                original_types.add(orig_node["type"])

    try:
        import nodes as comfy_nodes
        mappings = getattr(comfy_nodes, "NODE_CLASS_MAPPINGS", {})
    except Exception:
        mappings = {}

    node_map: Dict[Any, Dict[str, Any]] = {}
    missing_types: List[str] = []

    for idx, n in enumerate(wf_nodes):
        if not isinstance(n, dict):
            return {"valid": False, "error": f"nodes[{idx}] 必须是对象"}
        nid = n.get("id")
        if nid is None:
            return {"valid": False, "error": f"nodes[{idx}] 缺少 id"}
        if nid in node_map:
            return {"valid": False, "error": f"存在重复的节点 id={nid}"}
        node_map[nid] = n

        ntype = n.get("type")
        if not ntype or not isinstance(ntype, str):
            return {"valid": False, "error": f"节点 id={nid} 缺少有效的 type"}
        if (
            mappings
            and ntype not in mappings
            and ntype not in original_types
            and ntype not in ("Reroute", "Note", "MarkdownNote", "PrimitiveNode")
        ):
            missing_types.append(ntype)

    if missing_types:
        uniq = list(dict.fromkeys(missing_types))[:8]
        return {
            "valid": False,
            "error": f"以下节点类型在本地 ComfyUI 中不存在: {', '.join(uniq)}。请先调用 search_nodes 搜索真实存在的节点名，或保持原节点类型不变。",
        }

    link_map: Dict[Any, List[Any]] = {}
    for idx, link in enumerate(wf_links):
        if not isinstance(link, list) or len(link) < 5:
            return {
                "valid": False,
                "error": f"links[{idx}] 格式错误，应为 [link_id, origin_id, origin_slot, target_id, target_slot, type]",
            }
        link_id, origin_id, origin_slot, target_id, target_slot = link[0], link[1], link[2], link[3], link[4]
        if link_id in link_map:
            return {"valid": False, "error": f"存在重复的 link_id={link_id} (links[{idx}])"}
        link_map[link_id] = link

        origin_node = node_map.get(origin_id)
        target_node = node_map.get(target_id)
        if origin_node is None or target_node is None:
            return {
                "valid": False,
                "error": f"links[{idx}] (link_id={link_id}) 引用了不存在的节点 (origin_id={origin_id}, target_id={target_id})",
            }

        origin_outputs = origin_node.get("outputs")
        if isinstance(origin_outputs, list):
            if not isinstance(origin_slot, int) or origin_slot < 0 or origin_slot >= len(origin_outputs):
                return {
                    "valid": False,
                    "error": f"links[{idx}] 的源插槽 origin_slot={origin_slot} 超出节点 id={origin_id} ({origin_node.get('type')}) 的输出插槽范围 (0..{len(origin_outputs) - 1})",
                }
            out_links = origin_outputs[origin_slot].get("links")
            if isinstance(out_links, list) and link_id not in out_links:
                return {
                    "valid": False,
                    "error": f"节点 id={origin_id} ({origin_node.get('type')}) 的 outputs[{origin_slot}].links 缺少 link_id={link_id}",
                }

        target_inputs = target_node.get("inputs")
        if isinstance(target_inputs, list):
            if not isinstance(target_slot, int) or target_slot < 0 or target_slot >= len(target_inputs):
                return {
                    "valid": False,
                    "error": f"links[{idx}] 的目标插槽 target_slot={target_slot} 超出节点 id={target_id} ({target_node.get('type')}) 的输入插槽范围 (0..{len(target_inputs) - 1})",
                }
            in_link = target_inputs[target_slot].get("link")
            if in_link != link_id:
                return {
                    "valid": False,
                    "error": f"节点 id={target_id} ({target_node.get('type')}) 的 inputs[{target_slot}].link 应为 {link_id}，实际为 {in_link}",
                }

    # Check for dangling link references inside node inputs
    for nid, n in node_map.items():
        inputs = n.get("inputs")
        if isinstance(inputs, list):
            for slot_idx, inp in enumerate(inputs):
                if isinstance(inp, dict) and inp.get("link") is not None and inp.get("link") not in link_map:
                    return {
                        "valid": False,
                        "error": f"节点 id={nid} ({n.get('type')}) 的 inputs[{slot_idx}].link={inp.get('link')} 在 links 数组中不存在",
                    }

    return {"valid": True}


_SKIP_DIRS = {".git", "__pycache__", "node_modules", ".venv", "venv", "conversations", ".pytest_cache"}
_SENSITIVE_FILENAMES = {"config.json", ".env", ".env.local"}


def _find_plugin_dir(plugin: str) -> Optional[Path]:
    name = (plugin or "").strip()
    if not name or "/" in name or "\\" in name or ".." in name:
        return None
    for cdir in _get_custom_nodes_dirs():
        candidate = (cdir / name).resolve()
        if candidate.is_dir() and candidate.parent == cdir.resolve():
            return candidate
    return None


def list_plugin_files(plugin: str, subdir: str = "", limit: int = 60) -> Dict[str, Any]:
    plugin_dir = _find_plugin_dir(plugin)
    if plugin_dir is None:
        return {"error": f"未找到插件目录 '{plugin}'，请先调用 list_installed_plugins 确认准确插件名。"}

    limit = max(1, min(120, int(limit or 60)))
    sub = (subdir or "").strip().lstrip("/\\")
    target_dir = (plugin_dir / sub).resolve() if sub else plugin_dir
    try:
        target_dir.relative_to(plugin_dir)
    except ValueError:
        return {"error": "非法路径：禁止访问插件目录之外的路径"}

    if not target_dir.is_dir():
        return {"error": f"子目录 '{subdir}' 不存在"}

    files: List[str] = []
    truncated = False

    def _walk(cur: Path, depth: int) -> None:
        nonlocal truncated
        if depth > 4 or len(files) >= limit:
            if len(files) >= limit:
                truncated = True
            return
        try:
            entries = sorted(cur.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower()))
        except Exception:
            return
        for entry in entries:
            if len(files) >= limit:
                truncated = True
                return
            if entry.name.startswith(".") and entry.name.lower() != ".gitignore":
                continue
            if entry.is_dir():
                if entry.name in _SKIP_DIRS:
                    continue
                _walk(entry, depth + 1)
            else:
                if entry.name.lower() in _SENSITIVE_FILENAMES:
                    continue
                rel = entry.relative_to(plugin_dir).as_posix()
                files.append(rel)

    _walk(target_dir, 0)
    return {
        "plugin": plugin,
        "subdir": sub,
        "returned": len(files),
        "truncated": truncated,
        "files": files,
    }


def read_plugin_file(
    plugin: str,
    file_path: str,
    start_line: int = 1,
    end_line: int = 120,
) -> Dict[str, Any]:
    plugin_dir = _find_plugin_dir(plugin)
    if plugin_dir is None:
        return {"error": f"未找到插件目录 '{plugin}'"}

    rel_raw = (file_path or "").strip().lstrip("/\\")
    if not rel_raw:
        return {"error": "file_path 不能为空"}

    target = (plugin_dir / rel_raw).resolve()
    try:
        rel_path = target.relative_to(plugin_dir)
    except ValueError:
        return {"error": "非法路径：禁止读取插件目录之外的文件"}

    if any(part in _SKIP_DIRS for part in rel_path.parts) or target.name.lower() in _SENSITIVE_FILENAMES:
        return {"error": "该文件属于受保护或忽略目录，禁止读取"}

    if not target.is_file():
        return {"error": f"文件 '{file_path}' 不存在"}

    start = max(1, int(start_line or 1))
    end = max(start, min(start + 149, int(end_line or (start + 119))))

    try:
        if target.stat().st_size > 1024 * 1024:
            return {"error": "文件超过 1MB，请改读其他源码或文档文件"}
        raw_lines = target.read_text(encoding="utf-8", errors="replace").splitlines()
    except Exception as exc:
        return {"error": f"读取文件失败: {exc}"}

    total_lines = len(raw_lines)
    sliced = raw_lines[start - 1 : end]
    numbered = [f"{start + i}: {line}" for i, line in enumerate(sliced)]
    content = "\n".join(numbered)
    if len(content) > 12000:
        content = content[:12000] + "\n... (内容过长已截断，请缩小行号范围)"

    return {
        "plugin": plugin,
        "file_path": rel_path.as_posix(),
        "start_line": start,
        "end_line": min(end, total_lines),
        "total_lines": total_lines,
        "content": content,
    }


class _HTMLTextExtractor(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self._skip_depth = 0
        self._chunks: List[str] = []

    def handle_starttag(self, tag: str, attrs: List[Any]) -> None:
        t = tag.lower()
        if t in ("script", "style", "noscript", "svg", "head"):
            self._skip_depth += 1
        elif self._skip_depth == 0 and t in ("p", "div", "br", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "pre", "blockquote"):
            self._chunks.append("\n")

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in ("script", "style", "noscript", "svg", "head") and self._skip_depth > 0:
            self._skip_depth -= 1
        elif self._skip_depth == 0 and t in ("p", "div", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "pre", "blockquote"):
            self._chunks.append("\n")

    def handle_data(self, data: str) -> None:
        if self._skip_depth == 0 and data:
            self._chunks.append(data)

    def get_text(self) -> str:
        raw = "".join(self._chunks)
        raw = re.sub(r"[ \t]+", " ", raw)
        raw = re.sub(r"\n{3,}", "\n\n", raw)
        return raw.strip()


def validate_public_url(url: str) -> Optional[str]:
    try:
        parsed = urllib.parse.urlparse((url or "").strip())
    except Exception:
        return "URL 解析失败"

    if parsed.scheme not in ("http", "https"):
        return "仅支持 http 或 https 协议"
    host = parsed.hostname
    if not host:
        return "URL 缺少主机名"
    if host.lower() in ("localhost", "localhost.localdomain"):
        return "出于安全限制，禁止访问本机或内网地址"

    try:
        infos = socket.getaddrinfo(host, None)
    except Exception as exc:
        return f"域名解析失败: {exc}"

    for info in infos:
        ip_str = info[4][0]
        try:
            ip_obj = ipaddress.ip_address(ip_str)
            if ip_obj.is_private or ip_obj.is_loopback or ip_obj.is_link_local or ip_obj.is_reserved or ip_obj.is_multicast:
                return f"出于安全限制，禁止访问内网/保留 IP ({ip_str})"
        except ValueError:
            return f"无效的 IP 地址: {ip_str}"

    return None


def html_to_clean_text(raw_text: str, content_type: str) -> str:
    if "html" in (content_type or "").lower():
        parser = _HTMLTextExtractor()
        try:
            parser.feed(raw_text)
            parser.close()
            return parser.get_text()
        except Exception:
            pass
    return raw_text


def execute_tool(name: str, raw_arguments: str) -> str:
    try:
        args = json.loads(raw_arguments) if raw_arguments else {}
        if not isinstance(args, dict):
            args = {}
    except Exception:
        args = {}

    if name == "list_installed_plugins":
        res = list_installed_plugins(keyword=str(args.get("keyword") or ""))
    elif name == "search_models":
        res = search_models(
            category=str(args.get("category") or "all"),
            keyword=str(args.get("keyword") or ""),
            limit=int(args.get("limit") or 25),
        )
    elif name == "search_nodes":
        res = search_nodes(
            keyword=str(args.get("keyword") or ""),
            plugin=str(args.get("plugin") or ""),
            limit=int(args.get("limit") or 20),
        )
    elif name == "get_node_schema":
        res = get_node_schema(node_type=str(args.get("node_type") or ""))
    else:
        res = {"error": f"Unknown tool: {name}"}

    return json.dumps(res, ensure_ascii=False)
