"""
Configuration manager for ComfyUI AI Assistant.
Supports multiple OpenAI-compatible provider profiles stored in config.json.
"""
import json
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional


DEFAULT_PROFILE: Dict[str, Any] = {
    "id": "default-openai",
    "name": "OpenAI",
    "base_url": "https://api.openai.com/v1",
    "api_key": "",
    "model": "gpt-4o-mini",
    "models": ["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini", "gpt-4.1", "o4-mini"],
    "temperature": 0.2,
    "is_enabled": True,
}


def _mask_key(api_key: str) -> str:
    if len(api_key) > 8:
        return f"{api_key[:4]}...{api_key[-4:]}"
    if api_key:
        return "****"
    return ""


def _is_masked_or_empty(val: Optional[str]) -> bool:
    if not val:
        return True
    s = str(val).strip()
    return not s or "..." in s or s == "****"


class ConfigManager:
    def __init__(self, plugin_dir: Path):
        self.plugin_dir = plugin_dir
        self.config_path = plugin_dir / "config.json"

    def load_store(self) -> Dict[str, Any]:
        default_store = {
            "active_id": DEFAULT_PROFILE["id"],
            "timeout": 120,
            "configs": [dict(DEFAULT_PROFILE)],
        }
        if not self.config_path.exists():
            return default_store

        try:
            raw = json.loads(self.config_path.read_text(encoding="utf-8"))
        except Exception:
            return default_store

        if not isinstance(raw, dict):
            return default_store

        # Migrate legacy single-profile config.json seamlessly
        if "configs" not in raw:
            migrated_profile = {
                "id": "default-migrated",
                "name": "默认配置",
                "base_url": str(raw.get("base_url") or DEFAULT_PROFILE["base_url"]),
                "api_key": str(raw.get("api_key") or ""),
                "model": str(raw.get("model") or DEFAULT_PROFILE["model"]),
                "models": [str(raw.get("model") or DEFAULT_PROFILE["model"])],
                "temperature": float(raw.get("temperature", 0.2)),
                "is_enabled": True,
            }
            return {
                "active_id": migrated_profile["id"],
                "timeout": int(raw.get("timeout", 120)),
                "configs": [migrated_profile],
            }

        configs = raw.get("configs")
        if not isinstance(configs, list) or len(configs) == 0:
            configs = [dict(DEFAULT_PROFILE)]

        normalized: List[Dict[str, Any]] = []
        for item in configs:
            if not isinstance(item, dict):
                continue
            model_name = str(item.get("model") or "").strip()
            models_list = item.get("models")
            if not isinstance(models_list, list):
                models_list = [model_name] if model_name else []
            normalized.append({
                "id": str(item.get("id") or uuid.uuid4().hex[:10]),
                "name": str(item.get("name") or "未命名配置"),
                "base_url": str(item.get("base_url") or "").strip().rstrip("/"),
                "api_key": str(item.get("api_key") or ""),
                "model": model_name,
                "models": [str(m).strip() for m in models_list if str(m).strip()],
                "temperature": float(item.get("temperature", 0.2)),
                "is_enabled": bool(item.get("is_enabled", True)),
            })

        if not normalized:
            normalized = [dict(DEFAULT_PROFILE)]

        active_id = str(raw.get("active_id") or normalized[0]["id"])
        if not any(c["id"] == active_id for c in normalized):
            active_id = normalized[0]["id"]

        return {
            "active_id": active_id,
            "timeout": max(10, min(600, int(raw.get("timeout", 120)))),
            "configs": normalized,
        }

    def get_safe_store(self) -> Dict[str, Any]:
        store = self.load_store()
        safe_configs = []
        for c in store["configs"]:
            api_key = str(c.get("api_key") or "")
            safe_configs.append({
                "id": c["id"],
                "name": c["name"],
                "base_url": c["base_url"],
                "model": c["model"],
                "models": c["models"],
                "temperature": c["temperature"],
                "is_enabled": c["is_enabled"],
                "has_api_key": bool(api_key),
                "api_key_masked": _mask_key(api_key),
            })
        return {
            "active_id": store["active_id"],
            "timeout": store["timeout"],
            "configs": safe_configs,
        }

    def save_store(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        existing = self.load_store()
        existing_by_id = {c["id"]: c for c in existing["configs"]}

        incoming_configs = payload.get("configs")
        if not isinstance(incoming_configs, list) or len(incoming_configs) == 0:
            raise ValueError("至少需要保留一个 AI 配置")

        new_configs: List[Dict[str, Any]] = []
        for item in incoming_configs:
            if not isinstance(item, dict):
                continue
            cid = str(item.get("id") or uuid.uuid4().hex[:10]).strip()
            prev = existing_by_id.get(cid, {})

            incoming_key = item.get("api_key")
            if item.get("clear_api_key"):
                final_key = ""
            elif incoming_key is not None and not _is_masked_or_empty(str(incoming_key)):
                final_key = str(incoming_key).strip()
            else:
                final_key = str(prev.get("api_key") or "")

            model_name = str(item.get("model") or "").strip()
            models_raw = item.get("models")
            models_list = (
                [str(m).strip() for m in models_raw if str(m).strip()]
                if isinstance(models_raw, list)
                else ([model_name] if model_name else [])
            )

            try:
                temp = max(0.0, min(2.0, float(item.get("temperature", 0.2))))
            except (TypeError, ValueError):
                temp = 0.2

            new_configs.append({
                "id": cid,
                "name": str(item.get("name") or "未命名配置").strip() or "未命名配置",
                "base_url": str(item.get("base_url") or "").strip().rstrip("/"),
                "api_key": final_key,
                "model": model_name,
                "models": models_list,
                "temperature": temp,
                "is_enabled": bool(item.get("is_enabled", True)),
            })

        if not new_configs:
            raise ValueError("配置列表不能为空")

        active_id = str(payload.get("active_id") or existing["active_id"])
        if not any(c["id"] == active_id for c in new_configs):
            enabled_first = next((c["id"] for c in new_configs if c["is_enabled"]), None)
            active_id = enabled_first or new_configs[0]["id"]

        timeout = existing["timeout"]
        if payload.get("timeout") is not None:
            try:
                timeout = max(10, min(600, int(payload["timeout"])))
            except (TypeError, ValueError):
                pass

        store_to_save = {
            "active_id": active_id,
            "timeout": timeout,
            "configs": new_configs,
        }
        self.config_path.write_text(
            json.dumps(store_to_save, indent=2, ensure_ascii=False),
            encoding="utf-8",
        )
        return self.get_safe_store()

    def get_profile_by_id(self, profile_id: Optional[str] = None) -> Dict[str, Any]:
        store = self.load_store()
        target_id = profile_id or store["active_id"]
        for c in store["configs"]:
            if c["id"] == target_id:
                return {**c, "timeout": store["timeout"]}
        return {**store["configs"][0], "timeout": store["timeout"]}

    def resolve_api_key(self, profile_id: Optional[str], incoming_key: Optional[str]) -> str:
        if incoming_key and not _is_masked_or_empty(incoming_key):
            return str(incoming_key).strip()
        if profile_id:
            store = self.load_store()
            for c in store["configs"]:
                if c["id"] == profile_id:
                    return str(c.get("api_key") or "")
        return ""
