#!/usr/bin/env bash
# 生成给 provision-golden-checkpoint.sh --install-script 用的安装脚本 (单文件, 把适配器内嵌进去)。
#
#   bash build-install-script.sh <neox-cli 版本 | 本地 linux-x64.tar.gz 路径> > /tmp/install-neox.sh
#
#   给版本号 = 从发布 CDN 下载; 给本地包路径 = 把包 base64 嵌进脚本 (没发布的测试构建, 不往公开 CDN 放)。
#
# 生成的脚本在 Runta 的构建 runtime 里跑 (此时还没收紧出网):
#   1. Neox CLI linux-x64 包放到 /work/neox (题目运行时从这里上传进容器, 不再联网)
#   2. 放好用量中转 neox_relay.mjs
#   3. 把 neox_harbor.py 装进 Harbor 的 uv tool 环境, 让 `-a neox_harbor:NeoxAgent` 能 import
set -euo pipefail
VERSION=${1:?usage: build-install-script.sh <neox-cli-version> [upstream-v1-url] [key-env-name]}
UPSTREAM=${2:-https://a6api.vip/v1}
KEY_ENV=${3:-A6_API_KEY}
EXTRA_BODY=${4:-}
CLI_ARGS=${5:-}
PROTOCOL=${6:-kimi}
HERE=$(cd "$(dirname "$0")" && pwd)
b64() { base64 < "$1" | tr -d '\n'; }

cat <<EOF
#!/usr/bin/env bash
set -euo pipefail
export PATH="\$HOME/.local/bin:\$PATH"
mkdir -p /work/neox
$(if [ -f "$VERSION" ]; then
  echo "base64 -d > /work/neox/neox-cli-linux-x64.tar.gz <<'TARBALL'"
  base64 < "$VERSION" | fold -w 76
  echo "TARBALL"
else
  echo "curl -sSfL -o /work/neox/neox-cli-linux-x64.tar.gz \"https://dl.mevrel.com/cli/${VERSION}/linux-x64.tar.gz\""
fi)
echo '$(b64 "$HERE/neox_relay.mjs")' | base64 -d > /work/neox/neox_relay.mjs
echo '$(b64 "$HERE/neox_eval_common.py")' | base64 -d > /work/neox/neox_eval_common.py
echo '$(b64 "$HERE/neox_harbor.py")' | base64 -d > /work/neox/neox_harbor.py
echo '$(b64 "$HERE/neox_pier.py")' | base64 -d > /work/neox/neox_pier.py
# Harbor 和 Pier 各是一个 uv tool 环境: 公共模块 + 对应适配器放进各自的 site-packages
install_into() {  # <tool 命令> <适配器模块>
  local py site
  py=\$(dirname "\$(readlink -f "\$(command -v "\$1")")")/python
  site=\$("\$py" -c 'import site;print(site.getsitepackages()[0])')
  cp /work/neox/neox_eval_common.py /work/neox/\$2.py "\$site/"
  "\$py" -c "import \$2; print('\$2 importable in \$1')"
}
install_into harbor neox_harbor
install_into pier neox_pier
# Pier 给声明了模型域名的 agent 起一个 squid 出网代理, 每题现场 build (FROM ubuntu:24.04)。
# 题目跑的时候出网白名单里没有 Docker Hub, 拉不到基础镜像 → DeepSWE 题全部 infra_invalid (2026-11-12 实测)。
# 收紧出网前先拉好; 本地有镜像时 build 不再去 Docker Hub, apt 走白名单里的 *.ubuntu.com。
docker pull -q ubuntu:24.04
mkdir -p /tmp/neox-check && tar xzf /work/neox/neox-cli-linux-x64.tar.gz -C /tmp/neox-check --strip-components=1
/tmp/neox-check/neox --version
# run-trials 用 sh -lc 进 runtime, 从 profile 带上这两项给 harbor 进程 (key 本身是 Runta 的 stub, 不在这里)
cat > /etc/profile.d/neox-eval.sh <<'PROFILE'
export NEOX_EVAL_UPSTREAM=${UPSTREAM}
export NEOX_EVAL_KEY_ENV=${KEY_ENV}
export NEOX_EVAL_ASSETS=/work/neox
export NEOX_EVAL_EXTRA_BODY='${EXTRA_BODY}'
export NEOX_EVAL_CLI_ARGS='${CLI_ARGS}'
export NEOX_EVAL_PROTOCOL=${PROTOCOL}
PROFILE
echo "neox $(basename "$VERSION") assets ready in /work/neox"
EOF
