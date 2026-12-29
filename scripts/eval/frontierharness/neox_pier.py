"""Neox CLI 作为 Pier 自定义 agent (DeepSWE 那 9 题)。

    pier run -p /work/deep-swe/tasks/<task> --agent-import-path neox_pier:NeoxPierAgent --model openai/kimi-k3 --jobs-dir ...

Pier 的 -a 只认内置名字, 自定义 agent 走 --agent-import-path (run-trials.sh 要配 --cmd)。
DeepSWE 题目容器默认不出网, network_allowlist 只放模型网关一个域名。公共逻辑见 neox_eval_common.py。
"""

from __future__ import annotations

from pier.agents.installed.base import BaseInstalledAgent, with_prompt_template
from pier.environments.base import BaseEnvironment
from pier.models.agent.context import AgentContext
from pier.models.agent.install import AgentInstallSpec, InstallStep
from pier.models.agent.network import NetworkAllowlist

import neox_eval_common as nx


class NeoxPierAgent(BaseInstalledAgent):
    SUPPORTS_ATIF: bool = False

    @staticmethod
    def name() -> str:
        return "neox"

    def get_version_command(self) -> str | None:
        return f"{nx.NEOX_DIR}/neox --version"

    def parse_version(self, stdout: str) -> str:
        lines = [l.strip() for l in stdout.splitlines() if l.strip()]
        return lines[-1].split()[-1] if lines else ""

    def network_allowlist(self) -> NetworkAllowlist:
        return NetworkAllowlist(domains=[nx.upstream_host()])

    def install_spec(self) -> AgentInstallSpec:
        # Pier 会把这里的步骤写进 Dockerfile 预装, agent_name 等于 name() 时就跳过 install()。
        # Neox 的包要从 runtime 上传进容器 (声明式 RUN 拿不到), 所以这里只放一个无害步骤 (Pier 要求至少一步),
        # 名字故意跟 name() 不同 —— Pier 认为没预装, setup 时照常走下面的 install() 上传。
        return AgentInstallSpec(
            agent_name="neox-upload",
            version=self._version,
            steps=[InstallStep(user="root", run="mkdir -p /installed-agent")],
        )

    async def install(self, environment: BaseEnvironment) -> None:
        tarball, relay = nx.asset_paths()
        await environment.upload_file(tarball, nx.UPLOADED_TARBALL)
        await environment.upload_file(relay, nx.UPLOADED_RELAY)
        await self.exec_as_root(environment, command=nx.install_command())
        await self.exec_as_agent(environment, command=nx.config_command(self.model_name))

    @with_prompt_template
    async def run(self, instruction: str, environment: BaseEnvironment, context: AgentContext) -> None:
        command, env = nx.run_command_and_env(instruction)
        await self.exec_as_agent(environment, command=command, env=env)

    def populate_context_post_run(self, context: AgentContext) -> None:
        totals = nx.usage_totals(self.logs_dir)
        if totals:
            context.n_input_tokens, context.n_cache_tokens, context.n_output_tokens = totals
