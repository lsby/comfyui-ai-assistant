"""
On-demand inspector for local ComfyUI models, LoRAs, and installed node schemas.
Used by AI Assistant tool calling so large model libraries are searched rather than dumped into prompts.
"""
import inspect
import json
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
    """Validate workflow structure and verify newly added node types exist in local ComfyUI."""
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

    node_ids = set()
    missing_types: List[str] = []

    try:
        import nodes as comfy_nodes
        mappings = getattr(comfy_nodes, "NODE_CLASS_MAPPINGS", {})
    except Exception:
        mappings = {}

    for idx, n in enumerate(wf_nodes):
        if not isinstance(n, dict):
            return {"valid": False, "error": f"nodes[{idx}] 必须是对象"}
        nid = n.get("id")
        if nid is None:
            return {"valid": False, "error": f"nodes[{idx}] 缺少 id"}
        node_ids.add(nid)
        ntype = n.get("type")
        if not ntype or not isinstance(ntype, str):
            return {"valid": False, "error": f"节点 id={nid} 缺少有效的 type"}
        # Allow frontend-only nodes and any node types already present in the original workflow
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

    for idx, link in enumerate(wf_links):
        if not isinstance(link, list) or len(link) < 5:
            return {"valid": False, "error": f"links[{idx}] 格式错误，应为 [link_id, origin_id, origin_slot, target_id, target_slot, type]"}
        origin_id, target_id = link[1], link[3]
        if origin_id not in node_ids or target_id not in node_ids:
            return {"valid": False, "error": f"links[{idx}] 引用了不存在的节点 id (origin={origin_id}, target={target_id})"}

    return {"valid": True}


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
