"""Neox CLI 作为 Harbor 自定义 agent (Terminal-Bench 那 21 题)。

    harbor run -d terminal-bench@2.0 -i <task> -a neox_harbor:NeoxAgent -m openai/kimi-k3 ...

公共逻辑见 neox_eval_common.py。
"""

from __future__ import annotations

from typing import override

from harbor.agents.installed.base import BaseInstalledAgent, with_prompt_template
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext

import neox_eval_common as nx


class NeoxAgent(BaseInstalledAgent):
    SUPPORTS_ATIF: bool = False
    SUPPORTS_RESUME: bool = False

    @staticmethod
    @override
    def name() -> str:
        return "neox"

    @override
    def get_version_command(self) -> str | None:
        return f"{nx.NEOX_DIR}/neox --version"

    @override
    def parse_version(self, stdout: str) -> str:
        lines = [l.strip() for l in stdout.splitlines() if l.strip()]
        return lines[-1].split()[-1] if lines else ""

    @override
    async def install(self, environment: BaseEnvironment) -> None:
        tarball, relay = nx.asset_paths()
        await environment.upload_file(tarball, nx.UPLOADED_TARBALL)
        await environment.upload_file(relay, nx.UPLOADED_RELAY)
        await self.exec_as_root(environment, command=nx.install_command())
        await self.exec_as_agent(environment, command=nx.config_command(self.model_name))

    @override
    @with_prompt_template
    async def run(self, instruction: str, environment: BaseEnvironment, context: AgentContext) -> None:
        command, env = nx.run_command_and_env(instruction)
        await self.exec_as_agent(environment, command=command, env=env)

    @override
    def populate_context_post_run(self, context: AgentContext) -> None:
        totals = nx.usage_totals(self.logs_dir)
        if totals:
            context.n_input_tokens, context.n_cache_tokens, context.n_output_tokens = totals
