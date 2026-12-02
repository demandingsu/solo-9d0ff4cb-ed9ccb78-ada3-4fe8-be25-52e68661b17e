"""当环境装有 Node.js 时，运行浏览器端重排核心的 node:test 套件。

Docker 镜像（python:3.11-slim）不含 Node，此测试自动 skip；
开发/CI 环境有 node 时会真正执行 app/static/rerank.js 的同一份代码。
"""

import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
NODE_TEST = ROOT / "tests" / "js" / "rerank.test.js"

node = shutil.which("node")


@pytest.mark.skipif(node is None, reason="环境中没有 Node.js，跳过浏览器核心测试")
def test_rerank_core_node_suite():
    result = subprocess.run(
        [node, "--test", str(NODE_TEST)],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert "# pass" in result.stdout or "pass" in result.stdout
