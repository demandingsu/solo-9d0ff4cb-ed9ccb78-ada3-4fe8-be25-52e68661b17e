// 联排页孔况重排 —— 真实浏览器端到端实测脚本（Playwright）。
//
// 运行方式（在已启动服务的前提下，例如 docker compose up --build 或
// gunicorn --bind 0.0.0.0:8000 "app.app:create_app()"）：
//   cd tests/e2e
//   npm init -y && npm install playwright@1.55.0 && npx playwright install chromium
//   node browser_check.mjs
// 可选：BASE_URL=http://localhost:8000 node browser_check.mjs
//
// 脚本会：填入 16 个挂点、两档各 4 幅画 -> 提交联排 ->
// 连续 11 次勾选/取消孔况并逐步用独立 oracle 核对 DOM 与零请求 ->
// 验证平局锚定原始位置 -> 结果区清单双向同步 -> 重置 ->
// 改结构输入验证收起/重新提交恢复 -> 改成无解验证报错且勾孔不能带回旧单。

import { chromium } from "playwright";

const BASE_URL = process.env.BASE_URL || "http://127.0.0.1:8000";

// ---- 实测数据（与 tests/test_client_catalog_web.py 同一组） ----
const WALL = 1600;
const XS = [60, 160, 260, 360, 480, 580, 680, 780, 900, 1000, 1100, 1200, 1320, 1420, 1500, 1560];
const INITIAL_HOLE_ROWS = [0, 4, 9, 13]; // 第 1、5、10、14 号点
const WIDTHS_A = [140, 100, 160, 120];
const WIDTHS_B = [90, 130, 110, 150];

// 连续改孔况的操作序列：[点序号(1-based), 目标勾选状态]
const TOGGLE_OPS = [
  [5, false], // 取消第 5 号（下标4）：制造 (新增2, 使用4) 平局，锚点应保住原始联排
  [5, true],  // 勾回 -> 回到初始原始联排（新增1）
  [3, true],  // 勾选第 3 号 -> 切到新增 0 的方案
  [7, true],
  [12, true],
  [10, false],
  [8, true],
  [14, false],
  [16, true],
  [1, false],
  [2, true],
];

const log = [];
function record(step, detail) {
  const line = { step, ...detail };
  log.push(line);
  console.log(`[${step}] ${JSON.stringify(detail)}`);
}

// ---- 独立 oracle：与 app/static/rerank.js 同规则但独立书写 ----
function popcount(m) { let n = 0; while (m) { m &= m - 1; n++; } return n; }
function oracleChoose(plans, existing, originalId) {
  let best = null;
  plans.forEach((p, i) => {
    const u = p[0] | p[1];
    const key = [popcount(u & ~existing), popcount(u), i === originalId ? 0 : 1, u, i];
    if (!best) { best = { id: i, key, u }; return; }
    for (let k = 0; k < key.length; k++) {
      if (key[k] !== best.key[k]) {
        if (key[k] < best.key[k]) best = { id: i, key, u };
        break;
      }
    }
  });
  return { id: best.id, newCount: best.key[0], usedCount: best.key[1], usedMask: best.u };
}
function noAnchorChoose(plans, existing) {
  let best = null;
  plans.forEach((p, i) => {
    const u = p[0] | p[1];
    const key = [popcount(u & ~existing), popcount(u), u, i];
    if (!best) { best = { id: i, key }; return; }
    for (let k = 0; k < key.length; k++) {
      if (key[k] !== best.key[k]) {
        if (key[k] < best.key[k]) best = { id: i, key };
        break;
      }
    }
  });
  return best.id;
}

let failures = 0;
function check(cond, msg, extra) {
  if (!cond) {
    failures += 1;
    console.error(`  ✗ ASSERT FAILED: ${msg}`, extra ?? "");
  } else {
    console.log(`  ✓ ${msg}`);
  }
}

const browser = await chromium.launch({
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
});
const context = await browser.newContext({ viewport: { width: 1280, height: 1400 } });
const page = await context.newPage();
const consoleErrors = [];
page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
page.on("pageerror", (e) => consoleErrors.push(String(e)));

const requests = [];
page.on("request", (r) => requests.push({ method: r.method(), url: r.url() }));

try {
  // ---------- 1. 填写 16 挂点 / 两档各 4 幅 ----------
  await page.goto(BASE_URL + "/", { waitUntil: "networkidle" });
  await page.fill("#wall_width", String(WALL));
  for (let i = 0; i < XS.length; i++) {
    await page.fill(`.point-row[data-row="${i}"] .point-x`, String(XS[i]));
  }
  for (const i of INITIAL_HOLE_ROWS) {
    await page.check(`.point-row[data-row="${i}"] .point-hole`);
  }
  await page.fill('input[name="show_name_0"]', "首展·山海");
  await page.fill('input[name="show_name_1"]', "次展·花鸟");
  for (let pi = 0; pi < 4; pi++) {
    await page.fill(`input[name="paint_width_0_${pi}"]`, String(WIDTHS_A[pi]));
    await page.fill(`input[name="paint_width_1_${pi}"]`, String(WIDTHS_B[pi]));
  }
  record("fill", { points: XS.length, paintingsPerShow: 4, initialHoles: INITIAL_HOLE_ROWS.map((i) => i + 1) });

  // ---------- 2. 提交联排 ----------
  await Promise.all([
    page.waitForLoadState("networkidle").catch(() => {}),
    page.click('#plan-form button.primary[type="submit"]'),
  ]);
  await page.waitForSelector("#result-section:not([hidden])", { timeout: 15000 });
  await page.waitForFunction(() => window.__planPage && window.__planPage.active === true, null, { timeout: 10000 });

  const catalogRaw = await page.evaluate(() => document.getElementById("plan-data").textContent);
  const catalog = JSON.parse(catalogRaw);
  record("submit", {
    pairCount: catalog.pairCount,
    reducedPlans: catalog.plans.length,
    originalId: catalog.originalId,
    originalPair: catalog.plans[catalog.originalId],
    payloadBytes: Buffer.byteLength(catalogRaw, "utf8"),
  });

  let state = await page.evaluate(() => window.__planPage);
  check(state.selectedId === catalog.originalId, "首联排选中服务端原始方案", {
    selected: state.selectedId, original: catalog.originalId,
  });
  check((await page.locator("#sum-new").textContent()).includes("新增孔 1 个"), "初始汇总：新增孔 1", await page.locator("#sum-new").textContent());
  check(await page.locator("#punch-body tr").count() === 4, "打孔单 4 行（使用 4 挂点）");
  check(await page.locator("#schematic rect.frame").count() === 8, "SVG 8 个画框（两档各 4）");
  check(await page.locator("#show-table-body-0 tr").count() === 4, "首展挂画表 4 行");
  check(await page.locator("#show-table-body-1 tr").count() === 4, "次展挂画表 4 行");
  check(consoleErrors.length === 0, "页面无 JS 控制台错误", consoleErrors);

  const reqMarker = requests.length;

  // ---------- 3. 连续改孔况，逐步独立核对 ----------
  let anchorStepVerified = false;
  for (let step = 0; step < TOGGLE_OPS.length; step++) {
    const [p1, wantChecked] = TOGGLE_OPS[step];
    const row = p1 - 1;
    const cb = page.locator(`.point-row[data-row="${row}"] .point-hole`);
    if (wantChecked) await cb.check(); else await cb.uncheck();

    await page.waitForFunction(() => window.__planPage, null, { timeout: 5000 });
    state = await page.evaluate(() => window.__planPage);
    const E = await page.evaluate(() => {
      let mask = 0;
      document.querySelectorAll(".point-row").forEach((rowEl, i) => {
        const x = rowEl.querySelector(".point-x").value.trim();
        if (x !== "" && rowEl.querySelector(".point-hole").checked) mask |= 1 << i;
      });
      return mask;
    });
    const expected = oracleChoose(catalog.plans, E, catalog.originalId);
    const noAnchor = noAnchorChoose(catalog.plans, E);

    check(state.selectedId === expected.id,
      `步骤${step + 1} 第${p1}号->${wantChecked ? "勾选" : "取消"}：DOM 选中 id=${state.selectedId} == oracle ${expected.id}（E=${E.toString(2)}）`);
    check(state.existingMask === E, "__planPage 孔况掩码与表单一致");

    // 三处视图与打分一致
    const sumNew = await page.locator("#sum-new").textContent();
    const sumUsed = await page.locator("#sum-used").textContent();
    const punchRows = await page.locator("#punch-body tr").count();
    const circles = await page.locator("#schematic circle").count();
    const frames = await page.locator("#schematic rect.frame").count();
    const rowsA = await page.locator("#show-table-body-0 tr").count();
    const rowsB = await page.locator("#show-table-body-1 tr").count();
    const dsId = await page.locator("#result-section").getAttribute("data-selected-id");
    check(sumNew.includes(`新增孔 ${expected.newCount} 个`), `汇总新增孔=${expected.newCount}（${sumNew.trim()}）`);
    check(sumUsed.includes(`合计使用挂点 ${expected.usedCount} 个`), `汇总使用点=${expected.usedCount}（${sumUsed.trim()}）`);
    check(punchRows === expected.usedCount && circles === expected.usedCount,
      `打孔单/SVG 打孔点行数=${punchRows}/${circles} == 使用点 ${expected.usedCount}`);
    check(frames === 8 && rowsA === 4 && rowsB === 4, "挂画表/SVG 画框数量始终为 8 幅");
    check(Number(dsId) === expected.id, "result-section data-selected-id 同步");

    // 打孔单动作标签与当前孔况一致（注意：用当前孔况掩码 E，而非方案并集 U）
    const punchConsistent = await page.evaluate((existingMask) => {
      const rows = Array.from(document.querySelectorAll("#punch-body tr"));
      return rows.every((tr) => {
        const idx = Number(tr.querySelector("td").textContent.trim().replace("号", "")) - 1;
        const isHole = (existingMask & (1 << idx)) !== 0;
        const action = tr.querySelectorAll("td")[2].textContent;
        return isHole ? action.includes("免打") : action.includes("新增打孔");
      });
    }, E);
    check(punchConsistent, "打孔单每行施工动作与孔况一致");

    const anchorDecisive = expected.id === catalog.originalId && noAnchor !== catalog.originalId;
    if (step === 0) {
      check(anchorDecisive, "首步正是平局锚定场景：带规则选中原方案，无锚点会选别的方案", {
        anchored: expected.id, original: catalog.originalId, noAnchor,
      });
      const badge = await page.locator("#anchor-badge").textContent();
      check(badge.includes("与提交时原始联排一致"), `平局时徽章保持原始联排：${badge.trim()}`);
      check((await page.locator("#sum-new").textContent()).includes("新增孔 2 个"), "取消第5号后原始方案新增孔变为 2");
      anchorStepVerified = true;
    }
    record(`toggle-${step + 1}`, { point: p1, checked: wantChecked, mask: E.toString(2),
      selectedId: state.selectedId, isOriginal: state.isOriginal, newCount: expected.newCount,
      usedCount: expected.usedCount, anchorDecisive, noAnchorId: noAnchor });
  }
  check(anchorStepVerified, "平局锚定步骤已执行");

  // 全程勾孔零网络请求
  const newRequests = requests.slice(reqMarker);
  check(newRequests.length === 0, "连续改孔况期间没有任何网络请求", newRequests.map((r) => r.url));
  record("network", { requestsDuringToggles: newRequests.length });

  // ---------- 4. 结果区孔况清单与表单双向同步 ----------
  const chipIdx = 1; // 第 2 号（序列末尾为勾选态），点 chip 取消
  await page.locator(`.hole-chip[data-point-index="${chipIdx}"]`).click();
  await page.waitForFunction(() => window.__planPage, null, { timeout: 5000 });
  let formChecked = await page.locator(`.point-row[data-row="${chipIdx}"] .point-hole`).isChecked();
  check(formChecked === false, "结果区清单取消第2号 -> 上方表单勾选同步取消");
  state = await page.evaluate(() => window.__planPage);
  const Echip = await page.evaluate(() => {
    let mask = 0;
    document.querySelectorAll(".point-row").forEach((rowEl, i) => {
      if (rowEl.querySelector(".point-x").value.trim() !== "" && rowEl.querySelector(".point-hole").checked) mask |= 1 << i;
    });
    return mask;
  });
  const expChip = oracleChoose(catalog.plans, Echip, catalog.originalId);
  check(state.selectedId === expChip.id, "清单操作后重排结果与 oracle 一致");
  await page.locator(`.hole-chip[data-point-index="${chipIdx}"]`).click(); // 勾回
  formChecked = await page.locator(`.point-row[data-row="${chipIdx}"] .point-hole`).isChecked();
  check(formChecked === true, "再次点击清单 -> 表单同步勾选");

  // ---------- 5. 恢复提交时孔况 ----------
  await page.click("#reset-holes");
  await page.waitForFunction(() => window.__planPage && window.__planPage.isOriginal === true, null, { timeout: 5000 });
  state = await page.evaluate(() => window.__planPage);
  check(state.selectedId === catalog.originalId, "「恢复提交时孔况」选回原始方案");
  for (const i of INITIAL_HOLE_ROWS) {
    check(await page.locator(`.point-row[data-row="${i}"] .point-hole`).isChecked(), `重置后第 ${i + 1} 号恢复勾选`);
  }
  for (const i of [1, 2, 3, 5, 6, 7, 8, 10, 11, 12, 14, 15]) {
    check(await page.locator(`.point-row[data-row="${i}"] .point-hole`).isChecked() === false, `重置后第 ${i + 1} 号恢复未勾选`);
  }
  record("reset", { selectedId: state.selectedId });

  // ---------- 6. 结构输入改动 -> 收起；改孔不恢复；重新提交成功 -> 恢复 ----------
  await page.fill('input[name="paint_width_0_0"]', "150"); // 140 -> 150，结构改动
  await page.waitForTimeout(100);
  check(await page.locator("#result-section").isHidden(), "改动画宽后联排结果收起");
  check(await page.locator("#stale-banner").isVisible(), "显示“输入已修改”提示条");
  state = await page.evaluate(() => window.__planPage);
  check(state.active === false, "收起后孔况重排标记为 inactive");

  // 收起状态下勾孔不能带回结果
  await page.check('.point-row[data-row="2"] .point-hole');
  await page.waitForTimeout(200);
  check(await page.locator("#result-section").isHidden(), "收起状态下勾选孔况不会恢复旧结果");
  state = await page.evaluate(() => window.__planPage);
  check(state.active === false, "收起状态下勾孔不触发重排");

  const reqMarker2 = requests.length;
  await Promise.all([
    page.waitForLoadState("networkidle").catch(() => {}),
    page.click("#stale-submit"),
  ]);
  await page.waitForSelector("#result-section:not([hidden])", { timeout: 15000 });
  await page.waitForFunction(() => window.__planPage && window.__planPage.active === true, null, { timeout: 10000 });
  const catalog2 = await page.evaluate(() => JSON.parse(document.getElementById("plan-data").textContent));
  state = await page.evaluate(() => window.__planPage);
  check(state.selectedId === catalog2.originalId, "重新提交且排得下 -> 恢复孔况重排并选中新原始方案", {
    selected: state.selectedId, original: catalog2.originalId,
  });
  check(catalog2.shows[0].widths[0] === 150, "新目录反映修改后的画宽 150");
  const postSubmitReqs = requests.slice(reqMarker2).filter((r) => r.method === "POST");
  check(postSubmitReqs.length === 1, "重新提交产生且仅产生 1 次 POST");

  // 新页面上孔况重排仍然即时可用
  const marker3 = requests.length;
  await page.uncheck('.point-row[data-row="0"] .point-hole');
  await page.waitForFunction(() => window.__planPage, null, { timeout: 5000 });
  state = await page.evaluate(() => window.__planPage);
  const E2 = await page.evaluate(() => {
    let mask = 0;
    document.querySelectorAll(".point-row").forEach((rowEl, i) => {
      if (rowEl.querySelector(".point-x").value.trim() !== "" && rowEl.querySelector(".point-hole").checked) mask |= 1 << i;
    });
    return mask;
  });
  const exp2 = oracleChoose(catalog2.plans, E2, catalog2.originalId);
  check(state.selectedId === exp2.id, "恢复后改孔况仍按 oracle 即时重排");
  check(requests.slice(marker3).length === 0, "恢复后的孔况勾选同样零请求");
  record("resubmit-restore", { reducedPlans: catalog2.plans.length, selectedId: state.selectedId });

  // ---------- 7. 改成无解：提示原因，勾孔不能带回旧单 ----------
  for (let pi = 0; pi < 4; pi++) {
    await page.fill(`input[name="paint_width_0_${pi}"]`, "500"); // 4 幅 500 宽，1600 墙/密点无法排
  }
  await Promise.all([
    page.waitForLoadState("networkidle").catch(() => {}),
    page.click('#plan-form button.primary[type="submit"]'),
  ]);
  const errFlash = page.locator(".flash.error");
  await errFlash.waitFor({ timeout: 15000 });
  const errText = (await errFlash.textContent()).replace(/\s+/g, " ");
  check(errText.includes("排不下") && errText.includes("已撤掉上次施工结果"), "无解时提示原因并声明撤掉旧结果", errText.trim());
  check(await page.locator("#result-section").count() === 0, "无解页面没有联排结果区块");
  check(await page.locator("#plan-data").count() === 0, "无解页面没有候选目录（勾孔无数据可重排）");
  check(await page.locator("#punch-body").count() === 0, "无解页面没有打孔单");

  const marker4 = requests.length;
  await page.check('.point-row[data-row="5"] .point-hole');
  await page.waitForTimeout(300);
  check(await page.locator("#result-section").count() === 0, "无解页勾选孔况不能带回旧联排");
  check(await page.locator("#punch-body").count() === 0, "无解页勾孔后打孔单仍不存在");
  check(requests.slice(marker4).length === 0, "无解页勾孔不产生请求");
  check(await page.locator(".flash.error").count() === 1, "错误提示仍在");

  // 刷新/重开首页：会话中的旧结果已清除
  await page.goto(BASE_URL + "/", { waitUntil: "networkidle" });
  check(await page.locator("#result-section").count() === 0, "再次 GET 首页不恢复旧方案");
  check(await page.locator("#plan-data").count() === 0, "GET 首页无候选目录");

  check(consoleErrors.length === 0, "全程无未捕获 JS 错误", consoleErrors);

  record("final", { failures, consoleErrors });
  console.log("E2E_RESULT " + JSON.stringify({ ok: failures === 0, failures, steps: log.length, consoleErrors }));
} catch (err) {
  failures += 1;
  console.error("E2E FATAL:", err.stack || err);
  console.log("E2E_RESULT " + JSON.stringify({ ok: false, failures, fatal: String(err), consoleErrors }));
  process.exitCode = 1;
} finally {
  await browser.close();
}
if (failures > 0) process.exit(1);
