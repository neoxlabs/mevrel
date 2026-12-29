"""Neox 跑 FrontierHarness 的公共部分 —— Harbor (neox_harbor.py) 和 Pier (neox_pier.py) 两个适配器共用。

不 import 任何跑分框架: Harbor 和 Pier 装在两个不同的 uv tool 环境里, 这个文件两边各放一份。

约定 (由 build-install-script.sh 生成的安装脚本在 golden checkpoint 里备好):
  · $NEOX_EVAL_ASSETS/neox-cli-linux-x64.tar.gz   Neox CLI 发布包 (固定版本; 题目里不联网下载)
  · $NEOX_EVAL_ASSETS/neox_relay.mjs               用量记账中转
  · NEOX_EVAL_UPSTREAM   模型网关 /v1 地址
  · NEOX_EVAL_KEY_ENV    密钥所在的环境变量名 (Runta 下是 stub, 出口代理注入真值)
  · NEOX_EVAL_PROTOCOL   Neox provider 协议, 默认 kimi

Neox 用默认配置跑: 非交互 (-p) + 允许改文件跑命令 (--yolo), 不针对题目调提示词。
"""

from __future__ import annotations

import json
import os
import shlex
import uuid
from pathlib import Path
from urllib.parse import urlparse

NEOX_DIR = "/installed-agent/neox"
NEOX_HOME = "/installed-agent/neox-home"
RELAY_PORT = 18787
RELAY_LOG = "/logs/agent/neox-relay.jsonl"
OUTPUT = "/logs/agent/neox-output.json"
# 出口代理的 CA: runta-ca-overlay 已经在题目容器里设好 NODE_EXTRA_CA_CERTS (Bun 认它);
# 没设时 (exec 没继承 compose 环境) 再按 overlay 的挂载路径找
CA_CANDIDATES = (
    "/usr/local/share/ca-certificates/runta-egress.crt",
    "/etc/ssl/certs/runta-ca-bundle.crt",
)


def assets_dir() -> Path:
    return Path(os.environ.get("NEOX_EVAL_ASSETS", "/work/neox"))


def upstream() -> str:
    url = os.environ.get("NEOX_EVAL_UPSTREAM", "")
    if not url:
        raise RuntimeError("NEOX_EVAL_UPSTREAM is empty")
    return url


def upstream_host() -> str:
    return urlparse(upstream()).hostname or ""


def api_key() -> str:
    """沙箱里拿不到真 key: Runta 出口代理对网关域名统一改写 Authorization 头 (secret rule)。
    环境变量里有 stub 就用 stub, 没有就用同一个占位 —— 发出去的值都会被代理换掉。
    不在 Runta 下 (本机自测) 时这里就是真 key。"""
    key_env = os.environ.get("NEOX_EVAL_KEY_ENV", "A6_API_KEY")
    return os.environ.get(key_env) or "runta-secret-stub"


def bare_model(model_name: str | None) -> str:
    m = model_name or "kimi-k3"
    # LiteLLM 风格前缀 (openai/kimi-k3) 只给框架认, 网关要裸模型名
    return m.split("/", 1)[1] if "/" in m else m


def asset_paths() -> tuple[Path, Path]:
    tarball = assets_dir() / "neox-cli-linux-x64.tar.gz"
    relay = assets_dir() / "neox_relay.mjs"
    if not tarball.exists() or not relay.exists():
        raise RuntimeError(f"Neox assets missing under {assets_dir()}")
    return tarball, relay


UPLOADED_TARBALL = "/tmp/neox-cli.tar.gz"
UPLOADED_RELAY = "/tmp/neox_relay.mjs"


def install_command() -> str:
    """root 执行: 解包到 NEOX_DIR, 准备 HOME 和日志目录。"""
    return (
        "set -e; "
        f"mkdir -p {NEOX_DIR} {NEOX_HOME}/.neox /logs/agent; "
        f"tar xzf {UPLOADED_TARBALL} -C {NEOX_DIR} --strip-components=1; "
        f"mv {UPLOADED_RELAY} {NEOX_DIR}/neox_relay.mjs; "
        f"chmod -R a+rwX {NEOX_DIR} {NEOX_HOME} /logs/agent; "
        f"{NEOX_DIR}/neox --version"
    )


def config_command(model_name: str | None) -> str:
    """agent 用户执行: 写 Neox 配置。apiKey 是占位, 运行时才填。"""
    model = bare_model(model_name)
    config = {
        "providers": {
            "eval": {
                "id": "eval",
                "name": "Eval",
                "protocol": os.environ.get("NEOX_EVAL_PROTOCOL", "kimi"),
                "apiKey": "__NEOX_EVAL_KEY__",
                "baseUrl": f"http://127.0.0.1:{RELAY_PORT}/v1",
                "models": [{"name": model}],
                "defaultModel": model,
            }
        },
        "defaultProviderId": "eval",
        "enableNeoxCloud": False,
        "language": "en",
    }
    return f"printf '%s' {shlex.quote(json.dumps(config))} > {NEOX_HOME}/.neox/config.json"


def run_command_and_env(instruction: str) -> tuple[str, dict[str, str]]:
    """agent 用户执行: 起中转 → 跑 Neox → 收中转。返回 (命令, 环境变量)。"""
    var = f"NEOX_TASK_{uuid.uuid4().hex.upper()}"
    ca_probe = " ".join(shlex.quote(p) for p in CA_CANDIDATES)
    cfg = f"{NEOX_HOME}/.neox/config.json"
    env = {
        "HOME": NEOX_HOME,
        "NEOX_EVAL_KEY": api_key(),
        "RELAY_PORT": str(RELAY_PORT),
        "RELAY_UPSTREAM": upstream(),
        "RELAY_LOG": RELAY_LOG,
        "NO_COLOR": "1",
        # OpenRouter 钉托管商等固定请求字段, 由中转合并进请求体 (见 neox_relay.mjs)
        "RELAY_EXTRA_BODY": os.environ.get("NEOX_EVAL_EXTRA_BODY", ""),
        # Pier 给不出网的题目容器设了 HTTPS_PROXY (只放行模型网关); Neox → 本地中转这一跳必须直连,
        # Bun 二进制走代理连 localhost 会黑洞 (以前踩过)。中转 → 网关那一跳照常走代理。
        "NO_PROXY": "127.0.0.1,localhost",
        "no_proxy": "127.0.0.1,localhost",
        var: instruction,
    }
    command = (
        "set -u; "
        f"if [ -z \"${{NODE_EXTRA_CA_CERTS:-}}\" ]; then for c in {ca_probe}; do if [ -f \"$c\" ]; then export NODE_EXTRA_CA_CERTS=\"$c\"; break; fi; done; fi; "
        # key 只在跑的这段时间写进配置, 跑完换回占位
        f"sed -i \"s|__NEOX_EVAL_KEY__|$NEOX_EVAL_KEY|\" {cfg}; "
        f"(BUN_BE_BUN=1 {NEOX_DIR}/neox {NEOX_DIR}/neox_relay.mjs > /logs/agent/neox-relay.log 2>&1 &); "
        f"for i in $(seq 1 50); do (exec 3<>/dev/tcp/127.0.0.1/{RELAY_PORT}) 2>/dev/null && break; sleep 0.2; done; "
        f"task=\"${var}\"; unset {var}; "
        # NEOX_EVAL_CLI_ARGS: 配置变体 (如 --lean = 节约模式), 一个配置一个 checkpoint, 报告里分开列
        f"{NEOX_DIR}/neox -p \"$task\" --yolo --json --no-session {os.environ.get('NEOX_EVAL_CLI_ARGS', '')} "
        f"</dev/null > {OUTPUT} 2> /logs/agent/neox-stderr.log; rc=$?; "
        "pkill -f neox_relay.mjs 2>/dev/null; "
        f"sed -i \"s|$NEOX_EVAL_KEY|__NEOX_EVAL_KEY__|\" {cfg}; "
        "exit $rc"
    )
    return command, env


def usage_totals(logs_dir: Path) -> tuple[int, int, int] | None:
    """中转记账 → (输入含缓存, 缓存命中, 输出)。按 request_id 去重。"""
    log = logs_dir / "neox-relay.jsonl"
    if not log.exists():
        return None
    rows: dict[str, dict] = {}
    for line in log.read_text().splitlines():
        try:
            r = json.loads(line)
        except json.JSONDecodeError:
            continue
        if r.get("usage") and r.get("request_id"):
            rows[r["request_id"]] = r["usage"]
    if not rows:
        return None
    inp = sum(int(u.get("input_tokens") or 0) for u in rows.values())
    cached = sum(int((u.get("input_tokens_details") or {}).get("cached_tokens") or 0) for u in rows.values())
    out = sum(int(u.get("output_tokens") or 0) for u in rows.values())
    return inp, cached, out
