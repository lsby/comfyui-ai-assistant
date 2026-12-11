"""
Conversation history manager for ComfyUI AI Assistant.
Stores conversation index and per-conversation message files under plugin_dir/conversations/.
"""
import json
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional


class HistoryManager:
    def __init__(self, plugin_dir: Path):
        self.plugin_dir = plugin_dir
        self.conv_dir = plugin_dir / "conversations"
        self.conv_dir.mkdir(parents=True, exist_ok=True)
        self.index_path = self.conv_dir / "index.json"

    def _load_index(self) -> List[Dict[str, Any]]:
        if not self.index_path.exists():
            return []
        try:
            raw = json.loads(self.index_path.read_text(encoding="utf-8"))
            return raw if isinstance(raw, list) else []
        except Exception:
            return []

    def _save_index(self, items: List[Dict[str, Any]]) -> None:
        self.index_path.write_text(
            json.dumps(items, indent=2, ensure_ascii=False),
            encoding="utf-8",
        )

    def _conv_file(self, conv_id: str) -> Path:
        safe_id = "".join(ch for ch in conv_id if ch.isalnum() or ch in ("-", "_"))
        return self.conv_dir / f"{safe_id}.json"

    def list_conversations(self) -> List[Dict[str, Any]]:
        items = self._load_index()
        items.sort(key=lambda x: x.get("updated_at", 0), reverse=True)
        return items

    def create_conversation(
        self,
        title: str = "新对话",
        workflow_name: str = "",
        messages: Optional[List[Dict[str, Any]]] = None,
        agent_history: Optional[List[Dict[str, Any]]] = None,
    ) -> Dict[str, Any]:
        now = int(time.time() * 1000)
        conv_id = f"conv-{uuid.uuid4().hex[:10]}"
        msg_list = messages if isinstance(messages, list) else []
        ah_list = agent_history if isinstance(agent_history, list) else []

        meta = {
            "id": conv_id,
            "title": (title or "新对话").strip()[:60],
            "workflow_name": workflow_name or "",
            "created_at": now,
            "updated_at": now,
            "message_count": len(msg_list),
        }

        conv_data = {**meta, "messages": msg_list, "agent_history": ah_list}
        self._conv_file(conv_id).write_text(
            json.dumps(conv_data, ensure_ascii=False),
            encoding="utf-8",
        )

        items = self._load_index()
        items.insert(0, meta)
        self._save_index(items)
        return conv_data

    def get_conversation(self, conv_id: str) -> Optional[Dict[str, Any]]:
        path = self._conv_file(conv_id)
        if not path.exists():
            return None
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
        except Exception:
            pass
        return None

    def update_conversation(
        self,
        conv_id: str,
        title: Optional[str] = None,
        workflow_name: Optional[str] = None,
        messages: Optional[List[Dict[str, Any]]] = None,
        agent_history: Optional[List[Dict[str, Any]]] = None,
    ) -> Optional[Dict[str, Any]]:
        existing = self.get_conversation(conv_id)
        now = int(time.time() * 1000)

        if existing is None:
            existing = {
                "id": conv_id,
                "title": "新对话",
                "workflow_name": "",
                "created_at": now,
                "updated_at": now,
                "message_count": 0,
                "messages": [],
                "agent_history": [],
            }

        if title is not None and str(title).strip():
            existing["title"] = str(title).strip()[:60]
        if workflow_name is not None:
            existing["workflow_name"] = str(workflow_name)
        if messages is not None and isinstance(messages, list):
            existing["messages"] = messages
            existing["message_count"] = len(messages)
        if agent_history is not None and isinstance(agent_history, list):
            existing["agent_history"] = agent_history
        existing["updated_at"] = now

        self._conv_file(conv_id).write_text(
            json.dumps(existing, ensure_ascii=False),
            encoding="utf-8",
        )

        meta = {
            "id": existing["id"],
            "title": existing["title"],
            "workflow_name": existing.get("workflow_name", ""),
            "created_at": existing.get("created_at", now),
            "updated_at": now,
            "message_count": len(existing.get("messages", [])),
        }

        items = [it for it in self._load_index() if it.get("id") != conv_id]
        items.insert(0, meta)
        self._save_index(items)
        return existing

    def delete_conversation(self, conv_id: str) -> bool:
        path = self._conv_file(conv_id)
        if path.exists():
            try:
                path.unlink()
            except Exception:
                return False
        items = [it for it in self._load_index() if it.get("id") != conv_id]
        self._save_index(items)
        return True
