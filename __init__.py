"""
ComfyUI AI Assistant - Sidebar chat extension to edit the active workflow via OpenAI-compatible APIs.
"""
import importlib.util
import sys
from pathlib import Path

PLUGIN_DIR = Path(__file__).parent.resolve()
WEB_DIRECTORY = "./web"


def _import_by_path(name: str, file_path: Path):
    spec = importlib.util.spec_from_file_location(name, str(file_path))
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


try:
    config_manager_mod = _import_by_path("ai_assistant_config_manager", PLUGIN_DIR / "config-manager.py")
    history_manager_mod = _import_by_path("ai_assistant_history_manager", PLUGIN_DIR / "history-manager.py")
    comfy_inspector_mod = _import_by_path("ai_assistant_comfy_inspector", PLUGIN_DIR / "comfy-inspector.py")
    api_routes_mod = _import_by_path("ai_assistant_api_routes", PLUGIN_DIR / "api-routes.py")

    config_mgr = config_manager_mod.ConfigManager(PLUGIN_DIR)
    history_mgr = history_manager_mod.HistoryManager(PLUGIN_DIR)
    register_api_routes = api_routes_mod.register_api_routes

    try:
        import server
        if hasattr(server, "PromptServer") and server.PromptServer.instance is not None:
            register_api_routes(server.PromptServer.instance.app, config_mgr, history_mgr, comfy_inspector_mod)
            print("[AIAssistant] Loaded successfully.")
    except Exception as exc:
        print(f"[AIAssistant] Failed to register routes on server: {exc}")

except Exception as exc:
    print(f"[AIAssistant] Initialization error: {exc}")

NODE_CLASS_MAPPINGS = {}
NODE_DISPLAY_NAME_MAPPINGS = {}

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
