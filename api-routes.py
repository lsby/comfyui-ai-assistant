"""
HTTP API routes for ComfyUI AI Assistant.
Supports multi-provider configs, model list discovery, connection testing, and workflow chat.
"""
import json
import re
import time
from typing import Any, Dict, List, Optional, Tuple
from aiohttp import ClientSession, ClientTimeout, web


SYSTEM_PROMPT = """你是一个专业的 ComfyUI 工作流编辑助手。
用户会给你当前的 ComfyUI 工作流 JSON（LiteGraph 格式，包含 nodes、links、groups 等字段）以及他的修改要求。

你可以使用工具按需查询用户本地 ComfyUI 环境：
- `search_models`：按类别和关键词搜索本地已安装的模型（checkpoints、loras、vae、upscale_models、controlnet 等）。当用户要求更换底模、添加 LoRA、更换放大模型时，请先调用此工具确认本地真实存在的文件名，绝对不要凭空猜测文件名。
- `search_nodes`：搜索本地已安装的节点类型（含自定义节点）。
- `get_node_schema`：查看指定节点的输入输出插槽和参数结构，新增节点或连线前请先确认。

你的任务：
1. 仔细阅读当前工作流的 nodes、links、widgets_values 和连线关系。
2. 严格按照用户的要求修改工作流（例如：修改提示词/参数、增删节点、修改连线、调整采样器或分辨率等）。
3. 保持原有未改动节点的 id、type、pos、widgets_values 和 links ID 尽量稳定，避免破坏现有结构。
4. 当你新增节点或新增连线时，必须确保：
   - 新节点的 `id` 不与已有节点重复，并同步更新 `last_node_id`。
   - 新连线的 link id 不与已有 `links` 重复，并同步更新 `last_link_id`。
   - `links` 数组每一项格式为 `[link_id, origin_id, origin_slot, target_id, target_slot, type]`，且对应节点 `outputs[origin_slot].links` 和 `inputs[target_slot].link` 必须保持一致。
5. 用简短清晰的中文说明你做了哪些修改。
6. 如果需要修改工作流，必须在回复末尾附带一个完整的 ```json ... ``` 代码块，里面放修改后的完整工作流 JSON 对象（至少包含 `nodes` 和 `links` 数组）。如果用户只是提问而不需要修改工作流，则不要输出工作流 JSON 代码块。
"""


def _build_endpoint(base_url: str, suffix: str) -> str:
    url = (base_url or "https://api.openai.com/v1").strip().rstrip("/")
    if url.endswith(suffix):
        return url
    return f"{url}{suffix}"


def _extract_workflow_json(text: str) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    if not text:
        return None, None

    matches = re.findall(r"```(?:json)?\s*([\s\S]*?)```", text, flags=re.IGNORECASE)
    if not matches:
        return None, None

    for candidate in reversed(matches):
        candidate = candidate.strip()
        if not candidate.startswith("{"):
            continue
        try:
            parsed = json.loads(candidate)
        except json.JSONDecodeError as exc:
            return None, f"AI 返回的 JSON 格式解析失败: {exc}"

        if isinstance(parsed, dict) and isinstance(parsed.get("nodes"), list) and isinstance(parsed.get("links"), list):
            return parsed, None

    return None, "AI 返回了 JSON 代码块，但缺少有效的 nodes / links 数组"


def _strip_workflow_json_block(text: str) -> str:
    cleaned = re.sub(r"```(?:json)?\s*\{[\s\S]*?\}\s*```", "", text, flags=re.IGNORECASE).strip()
    return cleaned or "已完成工作流修改。"


def _format_tool_log(name: str, raw_args: str) -> str:
    try:
        args = json.loads(raw_args) if raw_args else {}
    except Exception:
        args = {}
    if name == "search_models":
        cat = args.get("category", "all")
        kw = args.get("keyword", "")
        return f"搜索模型 ({cat}{f': {kw}' if kw else ''})"
    if name == "search_nodes":
        return f"搜索节点 ({args.get('keyword', '')})"
    if name == "get_node_schema":
        return f"查看节点 ({args.get('node_type', '')})"
    return name


def register_api_routes(app: web.Application, config_manager, history_manager, comfy_inspector=None) -> None:
    routes = web.RouteTableDef()

    @routes.get("/ai-assistant/conversations")
    async def list_conversations(request: web.Request) -> web.Response:
        return web.json_response({"success": True, "conversations": history_manager.list_conversations()})

    @routes.post("/ai-assistant/conversations")
    async def create_conversation(request: web.Request) -> web.Response:
        try:
            body = await request.json()
        except Exception:
            body = {}
        conv = history_manager.create_conversation(
            title=body.get("title", "新对话"),
            workflow_name=body.get("workflow_name", ""),
            messages=body.get("messages"),
            agent_history=body.get("agent_history"),
        )
        return web.json_response({"success": True, "conversation": conv})

    @routes.get("/ai-assistant/conversations/{conv_id}")
    async def get_conversation(request: web.Request) -> web.Response:
        conv_id = request.match_info["conv_id"]
        conv = history_manager.get_conversation(conv_id)
        if conv is None:
            return web.json_response({"success": False, "error": "对话不存在"}, status=404)
        return web.json_response({"success": True, "conversation": conv})

    @routes.post("/ai-assistant/conversations/{conv_id}")
    async def update_conversation(request: web.Request) -> web.Response:
        conv_id = request.match_info["conv_id"]
        try:
            body = await request.json()
        except Exception as exc:
            return web.json_response({"success": False, "error": str(exc)}, status=400)
        conv = history_manager.update_conversation(
            conv_id,
            title=body.get("title"),
            workflow_name=body.get("workflow_name"),
            messages=body.get("messages"),
            agent_history=body.get("agent_history"),
        )
        return web.json_response({"success": True, "conversation": conv})

    @routes.delete("/ai-assistant/conversations/{conv_id}")
    async def delete_conversation(request: web.Request) -> web.Response:
        conv_id = request.match_info["conv_id"]
        ok = history_manager.delete_conversation(conv_id)
        return web.json_response({"success": ok})

    @routes.get("/ai-assistant/config")
    async def get_config(request: web.Request) -> web.Response:
        return web.json_response({"success": True, "store": config_manager.get_safe_store()})

    @routes.post("/ai-assistant/config")
    async def save_config(request: web.Request) -> web.Response:
        try:
            data = await request.json()
            if not isinstance(data, dict):
                return web.json_response({"success": False, "error": "Invalid JSON body"}, status=400)
            saved = config_manager.save_store(data)
            return web.json_response({"success": True, "store": saved})
        except ValueError as exc:
            return web.json_response({"success": False, "error": str(exc)}, status=400)
        except Exception as exc:
            return web.json_response({"success": False, "error": str(exc)}, status=500)

    @routes.post("/ai-assistant/models")
    async def list_models(request: web.Request) -> web.Response:
        try:
            body = await request.json()
        except Exception:
            body = {}

        profile_id = body.get("id")
        base_url = str(body.get("base_url") or "").strip()
        api_key = config_manager.resolve_api_key(profile_id, body.get("api_key"))

        if not base_url:
            return web.json_response({"success": False, "models": [], "message": "请先填写 Base URL"})

        models_url = _build_endpoint(base_url, "/models")
        headers = {"Content-Type": "application/json"}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"

        try:
            async with ClientSession(timeout=ClientTimeout(total=20)) as session:
                async with session.get(models_url, headers=headers) as resp:
                    raw_text = await resp.text()
                    if resp.status >= 400:
                        return web.json_response({
                            "success": False,
                            "models": [],
                            "message": f"拉取失败 (HTTP {resp.status}): {raw_text[:240]}",
                        })
                    parsed = json.loads(raw_text)
                    data_list = parsed.get("data") if isinstance(parsed, dict) else parsed
                    models: List[str] = []
                    if isinstance(data_list, list):
                        for item in data_list:
                            if isinstance(item, dict) and item.get("id"):
                                models.append(str(item["id"]))
                            elif isinstance(item, str) and item:
                                models.append(item)
                    models = sorted(set(models), key=lambda x: x.lower())
                    return web.json_response({
                        "success": True,
                        "models": models,
                        "message": f"共获取到 {len(models)} 个模型",
                    })
        except Exception as exc:
            return web.json_response({
                "success": False,
                "models": [],
                "message": f"拉取失败: {exc}",
            })

    @routes.post("/ai-assistant/test")
    async def test_connection(request: web.Request) -> web.Response:
        try:
            body = await request.json()
        except Exception:
            body = {}

        profile_id = body.get("id")
        base_url = str(body.get("base_url") or "").strip()
        model = str(body.get("model") or "").strip()
        api_key = config_manager.resolve_api_key(profile_id, body.get("api_key"))

        if not base_url or not model:
            return web.json_response({"success": False, "message": "请先填写 Base URL 和 Model"})

        chat_url = _build_endpoint(base_url, "/chat/completions")
        headers = {"Content-Type": "application/json"}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"

        payload = {
            "model": model,
            "messages": [{"role": "user", "content": "Reply with OK"}],
            "max_tokens": 16,
            "temperature": 0,
        }

        start = time.monotonic()
        try:
            async with ClientSession(timeout=ClientTimeout(total=30)) as session:
                async with session.post(chat_url, headers=headers, json=payload) as resp:
                    raw_text = await resp.text()
                    elapsed_ms = int((time.monotonic() - start) * 1000)
                    if resp.status >= 400:
                        return web.json_response({
                            "success": False,
                            "message": f"HTTP {resp.status}: {raw_text[:280]}",
                        })
                    return web.json_response({
                        "success": True,
                        "elapsed_ms": elapsed_ms,
                        "message": f"连接正常 ({elapsed_ms} ms)",
                    })
        except Exception as exc:
            return web.json_response({"success": False, "message": f"连接失败: {exc}"})

    @routes.post("/ai-assistant/tools/search-models")
    async def api_search_models(request: web.Request) -> web.Response:
        if not comfy_inspector:
            return web.json_response({"error": "comfy_inspector not available"}, status=500)
        body = await request.json()
        res = comfy_inspector.search_models(
            category=str(body.get("category") or "all"),
            keyword=str(body.get("keyword") or ""),
            limit=int(body.get("limit") or 25),
        )
        return web.json_response(res)

    @routes.post("/ai-assistant/tools/list-plugins")
    async def api_list_plugins(request: web.Request) -> web.Response:
        if not comfy_inspector:
            return web.json_response({"error": "comfy_inspector not available"}, status=500)
        try:
            body = await request.json()
        except Exception:
            body = {}
        res = comfy_inspector.list_installed_plugins(keyword=str(body.get("keyword") or ""))
        return web.json_response(res)

    @routes.post("/ai-assistant/tools/search-nodes")
    async def api_search_nodes(request: web.Request) -> web.Response:
        if not comfy_inspector:
            return web.json_response({"error": "comfy_inspector not available"}, status=500)
        body = await request.json()
        res = comfy_inspector.search_nodes(
            keyword=str(body.get("keyword") or ""),
            plugin=str(body.get("plugin") or ""),
            limit=int(body.get("limit") or 20),
        )
        return web.json_response(res)

    @routes.post("/ai-assistant/tools/get-node-schema")
    async def api_get_node_schema(request: web.Request) -> web.Response:
        if not comfy_inspector:
            return web.json_response({"error": "comfy_inspector not available"}, status=500)
        body = await request.json()
        res = comfy_inspector.get_node_schema(node_type=str(body.get("node_type") or ""))
        return web.json_response(res)

    @routes.post("/ai-assistant/tools/validate-workflow")
    async def api_validate_workflow(request: web.Request) -> web.Response:
        if not comfy_inspector:
            return web.json_response({"valid": True})
        body = await request.json()
        res = comfy_inspector.validate_workflow(body.get("workflow"), body.get("original_workflow"))
        return web.json_response(res)

    @routes.post("/ai-assistant/tools/list-plugin-files")
    async def api_list_plugin_files(request: web.Request) -> web.Response:
        if not comfy_inspector:
            return web.json_response({"error": "comfy_inspector not available"}, status=500)
        body = await request.json()
        res = comfy_inspector.list_plugin_files(
            plugin=str(body.get("plugin") or ""),
            subdir=str(body.get("subdir") or ""),
            limit=int(body.get("limit") or 60),
        )
        return web.json_response(res)

    @routes.post("/ai-assistant/tools/read-plugin-file")
    async def api_read_plugin_file(request: web.Request) -> web.Response:
        if not comfy_inspector:
            return web.json_response({"error": "comfy_inspector not available"}, status=500)
        body = await request.json()
        res = comfy_inspector.read_plugin_file(
            plugin=str(body.get("plugin") or ""),
            file_path=str(body.get("file_path") or ""),
            start_line=int(body.get("start_line") or 1),
            end_line=int(body.get("end_line") or 120),
        )
        return web.json_response(res)

    @routes.post("/ai-assistant/tools/fetch-webpage")
    async def api_fetch_webpage(request: web.Request) -> web.Response:
        if not comfy_inspector:
            return web.json_response({"error": "comfy_inspector not available"}, status=500)
        body = await request.json()
        url = str(body.get("url") or "").strip()
        offset = max(0, int(body.get("offset") or 0))
        limit = max(500, min(12000, int(body.get("limit") or 10000)))

        err = comfy_inspector.validate_public_url(url)
        if err:
            return web.json_response({"error": err})

        try:
            headers = {"User-Agent": "ComfyUI-AI-Assistant/1.0"}
            async with ClientSession(timeout=ClientTimeout(total=20)) as session:
                async with session.get(url, headers=headers, allow_redirects=True) as resp:
                    if resp.status >= 400:
                        return web.json_response({"error": f"网页返回 HTTP {resp.status}"})
                    final_err = comfy_inspector.validate_public_url(str(resp.url))
                    if final_err:
                        return web.json_response({"error": final_err})
                    raw_bytes = await resp.content.read(512 * 1024)
                    raw_text = raw_bytes.decode("utf-8", errors="replace")
                    cleaned = comfy_inspector.html_to_clean_text(raw_text, resp.content_type)
                    total_len = len(cleaned)
                    chunk = cleaned[offset : offset + limit]
                    return web.json_response({
                        "url": str(resp.url),
                        "total_length": total_len,
                        "offset": offset,
                        "returned_length": len(chunk),
                        "has_more": (offset + len(chunk)) < total_len,
                        "content": chunk,
                    })
        except Exception as exc:
            return web.json_response({"error": f"抓取网页失败: {exc}"})

    @routes.route("*", "/ai-assistant/proxy/{config_id}/{tail:.*}")
    async def proxy_openai(request: web.Request) -> web.StreamResponse:
        config_id = request.match_info["config_id"]
        tail = request.match_info["tail"].lstrip("/")
        profile = config_manager.get_profile_by_id(config_id)
        base_url = str(profile.get("base_url") or "").strip().rstrip("/")
        api_key = str(profile.get("api_key") or "").strip()

        if not base_url:
            return web.json_response({"error": {"message": "当前配置缺少 Base URL"}}, status=400)

        target_url = f"{base_url}/{tail}"
        if request.query_string:
            target_url = f"{target_url}?{request.query_string}"

        headers = {}
        for k, v in request.headers.items():
            lk = k.lower()
            if lk in ("host", "content-length", "authorization", "accept-encoding", "connection"):
                continue
            headers[k] = v
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"

        raw_body = await request.read()
        timeout_sec = int(profile.get("timeout", 180))

        try:
            async with ClientSession(timeout=ClientTimeout(total=timeout_sec)) as session:
                async with session.request(
                    request.method,
                    target_url,
                    headers=headers,
                    data=raw_body if raw_body else None,
                ) as upstream:
                    content_type = upstream.headers.get("Content-Type", "")
                    if "text/event-stream" in content_type.lower():
                        stream_resp = web.StreamResponse(
                            status=upstream.status,
                            headers={
                                "Content-Type": "text/event-stream; charset=utf-8",
                                "Cache-Control": "no-cache",
                                "X-Accel-Buffering": "no",
                            },
                        )
                        await stream_resp.prepare(request)
                        async for chunk in upstream.content.iter_any():
                            if chunk:
                                await stream_resp.write(chunk)
                        await stream_resp.write_eof()
                        return stream_resp

                    resp_bytes = await upstream.read()
                    return web.Response(
                        status=upstream.status,
                        body=resp_bytes,
                        content_type=upstream.content_type,
                    )
        except Exception as exc:
            return web.json_response({"error": {"message": f"代理请求失败: {exc}"}}, status=502)

    @routes.post("/ai-assistant/chat")
    async def chat(request: web.Request) -> web.Response:
        try:
            body = await request.json()
        except Exception as exc:
            return web.json_response({"success": False, "error": f"请求体解析失败: {exc}"}, status=400)

        profile = config_manager.get_profile_by_id(body.get("config_id"))
        base_url = str(profile.get("base_url") or "").strip()
        api_key = str(profile.get("api_key") or "").strip()
        model = str(profile.get("model") or "").strip()

        if not base_url or not model:
            return web.json_response(
                {"success": False, "error": "当前选中的 AI 配置缺少 Base URL 或 Model，请先点击右上角设置"},
                status=400,
            )

        user_messages: List[Dict[str, str]] = body.get("messages") or []
        workflow_data = body.get("workflow")
        workflow_name = body.get("workflow_name") or "未命名工作流"

        if not user_messages:
            return web.json_response({"success": False, "error": "消息不能为空"}, status=400)

        workflow_context = (
            f"当前打开的工作流文件名：{workflow_name}\n"
            f"当前工作流 JSON：\n```json\n{json.dumps(workflow_data, ensure_ascii=False)}\n```"
            if workflow_data
            else "当前画布为空（没有获取到工作流 JSON）。"
        )

        llm_messages: List[Dict[str, Any]] = [{"role": "system", "content": SYSTEM_PROMPT}]
        history = user_messages[-12:]
        for idx, msg in enumerate(history):
            role = msg.get("role", "user")
            text_content = str(msg.get("content", ""))
            images = msg.get("images") if isinstance(msg.get("images"), list) else []

            if idx == len(history) - 1 and role == "user":
                text_content = (
                    f"{workflow_context}\n\n用户要求：{text_content}"
                    if text_content.strip()
                    else f"{workflow_context}\n\n用户发送了图片，请结合图片和当前工作流进行处理。"
                )

            if images and role == "user":
                parts: List[Dict[str, Any]] = []
                if text_content:
                    parts.append({"type": "text", "text": text_content})
                for img_url in images[:6]:
                    if isinstance(img_url, str) and img_url.startswith("data:image/"):
                        parts.append({"type": "image_url", "image_url": {"url": img_url}})
                llm_messages.append({"role": role, "content": parts if len(parts) > 1 or not text_content else text_content})
            else:
                llm_messages.append({"role": role, "content": text_content})

        chat_url = _build_endpoint(base_url, "/chat/completions")
        headers = {"Content-Type": "application/json"}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"

        tools_schema = getattr(comfy_inspector, "TOOLS_SCHEMA", None) if comfy_inspector else None
        use_tools = bool(tools_schema)
        tool_logs: List[str] = []
        assistant_text = ""

        timeout_sec = int(profile.get("timeout", 120))
        try:
            async with ClientSession(timeout=ClientTimeout(total=timeout_sec)) as session:
                for step in range(6):
                    payload: Dict[str, Any] = {
                        "model": model,
                        "messages": llm_messages,
                        "temperature": float(profile.get("temperature", 0.2)),
                    }
                    if use_tools and tools_schema:
                        payload["tools"] = tools_schema
                        payload["tool_choice"] = "auto"

                    async with session.post(chat_url, headers=headers, json=payload) as resp:
                        raw_text = await resp.text()
                        # Fallback seamlessly if the provider/model does not support function calling
                        if resp.status in (400, 422) and use_tools and step == 0:
                            use_tools = False
                            continue
                        if resp.status >= 400:
                            return web.json_response(
                                {"success": False, "error": f"LLM 接口返回 HTTP {resp.status}: {raw_text[:400]}"},
                                status=502,
                            )
                        resp_json = json.loads(raw_text)

                    choices = resp_json.get("choices") or []
                    if not choices:
                        return web.json_response(
                            {"success": False, "error": f"模型返回格式异常: {str(resp_json)[:300]}"},
                            status=502,
                        )

                    message_obj = choices[0].get("message") or {}
                    tool_calls = message_obj.get("tool_calls") or []

                    if tool_calls and comfy_inspector:
                        llm_messages.append({
                            "role": "assistant",
                            "content": message_obj.get("content") or "",
                            "tool_calls": tool_calls,
                        })
                        for tc in tool_calls:
                            fn = tc.get("function") or {}
                            fn_name = str(fn.get("name") or "")
                            fn_args = str(fn.get("arguments") or "{}")
                            tool_logs.append(_format_tool_log(fn_name, fn_args))
                            tool_result = comfy_inspector.execute_tool(fn_name, fn_args)
                            llm_messages.append({
                                "role": "tool",
                                "tool_call_id": tc.get("id") or fn_name,
                                "content": tool_result,
                            })
                        continue

                    assistant_text = str(message_obj.get("content") or "")
                    break
        except Exception as exc:
            return web.json_response({"success": False, "error": f"调用模型接口失败: {exc}"}, status=502)

        updated_workflow, parse_error = _extract_workflow_json(assistant_text)
        display_reply = _strip_workflow_json_block(assistant_text) if updated_workflow else assistant_text

        return web.json_response({
            "success": True,
            "reply": display_reply,
            "updated_workflow": updated_workflow,
            "parse_error": parse_error,
            "tool_logs": tool_logs,
        })

    app.add_routes(routes)
