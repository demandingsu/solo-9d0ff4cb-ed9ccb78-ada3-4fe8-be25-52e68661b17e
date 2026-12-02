# 浏览器端到端实测

`browser_check.mjs` 用 Playwright + Chromium 从真实联排页验证：

1. 填入 **16 个挂点、两档各 4 幅画** 并提交联排，页面内嵌候选目录；
2. 连续 11 次勾选/取消「已有孔」，每一步都用脚本内独立 oracle 核对
   `window.__planPage` 选中方案、汇总标签、SVG 画框/打孔点、两张挂画表、
   合并打孔单与表单孔况一致；
3. 全程孔况操作 **零网络请求**（不请求服务端、不重算排法、不重做配对）；
4. 专门构造的平局步骤验证：`(新增孔数, 使用点数)` 平局时选回**原始完整联排**
   的挂画位置（无锚点的稳定掩码会选另一个方案）；
5. 结果区「孔况核对」清单与上方挂点表勾选框双向同步；「恢复提交时孔况」可用；
6. 修改画宽等结构输入后联排结果立即收起并出现提示条，收起状态下勾孔不会
   带回结果；点「立即重新联排」提交且排得下后恢复孔况重排；
7. 把首展 4 幅画都改成宽 500（无解）后，页面提示排不下原因并撤掉旧结果，
   无结果区块、无候选目录、无打孔单；此后勾孔与重新 GET 首页都不能带回旧单。

## 运行

先启动服务（任选其一）：

```bash
# Docker Compose（交付方式）
docker compose up --build
# 或本地等价命令（与 Dockerfile 的 CMD 一致）
pip install -r requirements.txt
gunicorn --bind 0.0.0.0:8000 --workers 2 --timeout 60 "app.app:create_app()"
```

再安装 Playwright 并运行：

```bash
cd tests/e2e
npm init -y
npm install playwright@1.55.0
npx playwright install chromium
node browser_check.mjs            # 默认 http://127.0.0.1:8000
BASE_URL=http://localhost:8000 node browser_check.mjs
```

脚本结束时打印 `E2E_RESULT {...}`，全部断言通过时退出码为 0。
