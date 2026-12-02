/*
 * 画展联排页面脚本：
 * 1. 根据已填写的挂点行重建“指定挂点”下拉框（后端忽略空行后按有效行编号）；
 * 2. 联排提交后读取服务端下发的候选目录 #plan-data，
 *    勾选/取消「已有孔」时只用 rerank.js 的纯排序核心对已配对方案重新打分，
 *    不请求服务端、不重算合法排法、不重做两档配对；
 * 3. 同步重绘 SVG 示意图、两档挂画表、合并打孔单与汇总标签；
 * 4. 墙宽/挂点位置/画宽/指定挂点等结构输入一旦改动，立即收起联排结果，
 *    必须重新提交且排得下才会恢复孔况重排。
 */
(function () {
  "use strict";

  const RR = window.PlanRerank;
  const form = document.getElementById("plan-form");
  const pointRows = Array.from(document.querySelectorAll(".point-row"));
  const pinSelects = Array.from(document.querySelectorAll(".pin-select"));

  const resultSection = document.getElementById("result-section");
  const staleBanner = document.getElementById("stale-banner");
  const planDataNode = document.getElementById("plan-data");

  const state = {
    data: null, // 服务端候选目录
    active: false, // 当前页面上的孔况重排是否可用（结构改动后为 false）
    choice: null, // 当前选中的 { id, plan, score }
  };

  /* ---------------- 挂点 / 指定挂点下拉框重建（沿用原有行为） ---------------- */

  function activePoints() {
    const pts = [];
    pointRows.forEach((row) => {
      const x = row.querySelector(".point-x").value.trim();
      if (x !== "") {
        pts.push({
          ord: pts.length + 1, // 后端忽略空行，序号按有效行重新编号
          row: row.dataset.row,
          x,
          checkbox: row.querySelector(".point-hole"),
        });
      }
    });
    return pts;
  }

  function refreshPinSelects() {
    const pts = activePoints();
    pointRows.forEach((row, idx) => {
      const label = row.querySelector(".point-ord");
      const x = row.querySelector(".point-x").value.trim();
      if (x === "") {
        label.textContent = String(idx + 1);
      }
    });
    pts.forEach((p, i) => {
      const row = pointRows.find((r) => r.dataset.row === p.row);
      row.querySelector(".point-ord").textContent = String(i + 1);
    });

    pinSelects.forEach((sel) => {
      const previous = sel.dataset.selected || sel.value || "";
      sel.innerHTML = '<option value="">不指定（自动选点）</option>';
      pts.forEach((p, i) => {
        const opt = document.createElement("option");
        opt.value = String(i); // 后端忽略空行后按相同顺序生成挂点 id
        opt.textContent = `第 ${i + 1} 号挂点（${p.x}）`;
        sel.appendChild(opt);
      });
      sel.value = pts.some((_, i) => String(i) === previous) ? previous : "";
      sel.dataset.selected = sel.value;
    });
  }

  pointRows.forEach((row) => {
    row.querySelector(".point-x").addEventListener("input", refreshPinSelects);
  });
  pinSelects.forEach((sel) =>
    sel.addEventListener("change", () => {
      sel.dataset.selected = sel.value;
    })
  );
  if (form) {
    form.addEventListener("submit", refreshPinSelects);
  }

  /* ---------------- 工具 ---------------- */

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmt(value, digits) {
    const d = digits == null ? 2 : digits;
    const n = Math.round(Number(value) * 10 ** d) / 10 ** d;
    return n.toFixed(d);
  }

  function currentExistingMask() {
    // 以表单挂点表中的「已有孔」勾选为唯一孔况真相源（仅有效行参与编号）
    let mask = 0;
    activePoints().forEach((p, i) => {
      if (p.checkbox.checked) mask |= 1 << i;
    });
    return mask;
  }

  function formCheckboxForPoint(pointIndex) {
    const pts = activePoints();
    return pts[pointIndex] ? pts[pointIndex].checkbox : null;
  }

  /* ---------------- 孔况核对清单（结果区内，与表单勾选双向同步） ---------------- */

  function buildChecklist() {
    const box = document.getElementById("hole-checklist");
    if (!box || !state.data) return;
    box.innerHTML = "";
    state.data.points.forEach((pt) => {
      const label = document.createElement("label");
      label.className = "hole-chip";
      label.dataset.pointIndex = String(pt.i);
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.className = "hole-chip-check";
      cb.checked = Boolean(state.data.existingMask & (1 << pt.i));
      cb.addEventListener("change", () => {
        const formCb = formCheckboxForPoint(pt.i);
        if (formCb) formCb.checked = cb.checked;
        rerank();
      });
      const txt = document.createElement("span");
      txt.textContent = `第 ${pt.i + 1} 号 · ${fmt(pt.x, 1)}`;
      label.appendChild(cb);
      label.appendChild(txt);
      box.appendChild(label);
    });
  }

  function syncChecklist(existingMask) {
    const box = document.getElementById("hole-checklist");
    if (!box) return;
    box.querySelectorAll(".hole-chip").forEach((chip) => {
      const i = Number(chip.dataset.pointIndex);
      const cb = chip.querySelector(".hole-chip-check");
      if (cb) cb.checked = Boolean(existingMask & (1 << i));
      chip.classList.toggle("is-hole", Boolean(existingMask & (1 << i)));
    });
  }

  /* ---------------- 渲染：SVG / 挂画表 / 打孔单 / 汇总 ---------------- */

  const SVG_PAD = 40;
  const SVG_DRAW_W = 920;
  const SVG_VIEW_W = 1000;

  function renderSvg(choice, existingMask) {
    const svg = document.getElementById("schematic");
    if (!svg || !state.data) return;
    const data = state.data;
    const scale = SVG_DRAW_W / Number(data.wallWidth);
    const cx = (x) => SVG_PAD + Number(x) * scale;

    let html = "";
    // 墙面主线与两端刻度
    html += `<line x1="${SVG_PAD}" y1="40" x2="${SVG_PAD + SVG_DRAW_W}" y2="40" class="wall"/>`;
    html += `<text x="${SVG_PAD}" y="24" class="svg-label">0</text>`;
    html += `<text x="${SVG_PAD + SVG_DRAW_W}" y="24" text-anchor="end" class="svg-label">${esc(fmt(data.wallWidth, 2))}</text>`;

    // 挂点刻度
    data.points.forEach((pt) => {
      const x = cx(pt.x);
      const isHole = Boolean(existingMask & (1 << pt.i));
      html += `<line x1="${fmt(x, 2)}" y1="34" x2="${fmt(x, 2)}" y2="46" class="${isHole ? "hole" : "tick"}"/>`;
      html += `<text x="${fmt(x, 2)}" y="16" text-anchor="middle" class="svg-label">${pt.i + 1}</text>`;
    });

    // 两档画框泳道
    data.shows.forEach((show, si) => {
      const y = 78 + si * 72;
      const mask = RR.maskOf(choice.plan, si);
      const indices = RR.bitIndices(mask);
      html += `<text x="${SVG_PAD - 8}" y="${y + 26}" text-anchor="end" class="svg-label">${esc(show.name)}</text>`;
      html += `<line x1="${SVG_PAD}" y1="${y + 48}" x2="${SVG_PAD + SVG_DRAW_W}" y2="${y + 48}" class="lane"/>`;
      indices.forEach((pi, rank) => {
        const pt = data.points[pi];
        const w = Number(show.widths[rank]);
        const left = Number(pt.x) - w / 2;
        const right = Number(pt.x) + w / 2;
        const x0 = cx(left);
        const wPx = w * scale;
        const isHole = Boolean(existingMask & (1 << pi));
        const centerX = cx(pt.x);
        html += `<rect x="${fmt(x0, 2)}" y="${y}" width="${fmt(wPx, 2)}" height="44" rx="4" class="frame ${isHole ? "reuse" : "new"}"/>`;
        html += `<line x1="${fmt(centerX, 2)}" y1="${y - 4}" x2="${fmt(centerX, 2)}" y2="${y + 48}" class="${isHole ? "hole" : "newline"}"/>`;
        html += `<text x="${fmt(x0 + wPx / 2, 2)}" y="${y + 27}" text-anchor="middle" class="frame-label">${rank + 1}# 宽${esc(fmt(w, 1))}</text>`;
      });
    });

    // 合并打孔单泳道
    html += `<text x="${SVG_PAD - 8}" y="236" text-anchor="end" class="svg-label">打孔单</text>`;
    html += `<line x1="${SVG_PAD}" y1="232" x2="${SVG_PAD + SVG_DRAW_W}" y2="232" class="lane"/>`;
    const usedIndices = RR.bitIndices(choice.score.usedMask);
    usedIndices.forEach((pi) => {
      const pt = data.points[pi];
      const x = cx(pt.x);
      const isHole = Boolean(existingMask & (1 << pi));
      html += `<circle cx="${fmt(x, 2)}" cy="232" r="6" class="${isHole ? "hole" : "new"}"/>`;
      html += `<text x="${fmt(x, 2)}" y="256" text-anchor="middle" class="svg-label">${pi + 1}</text>`;
    });

    svg.innerHTML = html;
    svg.setAttribute("viewBox", `0 0 ${SVG_VIEW_W} 270`);
  }

  function renderShowTables(choice, existingMask) {
    if (!state.data) return;
    state.data.shows.forEach((show, si) => {
      const body = document.getElementById(`show-table-body-${si}`);
      if (!body) return;
      const mask = RR.maskOf(choice.plan, si);
      const indices = RR.bitIndices(mask);
      let rows = "";
      indices.forEach((pi, rank) => {
        const pt = state.data.points[pi];
        const w = Number(show.widths[rank]);
        const left = Number(pt.x) - w / 2;
        const right = Number(pt.x) + w / 2;
        const isHole = Boolean(existingMask & (1 << pi));
        rows += `<tr>
          <td>第 ${rank + 1} 幅</td>
          <td>${esc(fmt(w, 2))}</td>
          <td>${pi + 1} 号（${esc(fmt(pt.x, 2))}）</td>
          <td>[${esc(fmt(left, 2))}, ${esc(fmt(right, 2))}]</td>
          <td>${isHole
            ? '<span class="tag green">已有孔</span>'
            : '<span class="tag red">新增孔</span>'}</td>
        </tr>`;
      });
      body.innerHTML = rows;
      const title = document.getElementById(`show-table-title-${si}`);
      if (title) title.textContent = `${show.name} · 挂画位置`;
    });
  }

  function renderPunchList(choice, existingMask) {
    const body = document.getElementById("punch-body");
    if (!body || !state.data) return;
    // 每个被使用挂点 -> 用途描述
    const usage = new Map();
    state.data.shows.forEach((show, si) => {
      const mask = RR.maskOf(choice.plan, si);
      RR.bitIndices(mask).forEach((pi, rank) => {
        if (!usage.has(pi)) usage.set(pi, []);
        usage.get(pi).push(`${show.name}第 ${rank + 1} 幅`);
      });
    });
    const usedIndices = RR.bitIndices(choice.score.usedMask);
    let rows = "";
    usedIndices.forEach((pi) => {
      const pt = state.data.points[pi];
      const isHole = Boolean(existingMask & (1 << pi));
      const uses = usage.get(pi) || [];
      rows += `<tr>
        <td>${pi + 1} 号</td>
        <td>${esc(fmt(pt.x, 2))}</td>
        <td>${isHole
          ? '<span class="tag green">已有孔，免打</span>'
          : '<span class="tag red">新增打孔</span>'}</td>
        <td>${esc(uses.join("；"))}</td>
      </tr>`;
    });
    body.innerHTML = rows;
  }

  function renderSummary(choice, existingMask) {
    const s = choice.score;
    const setText = (id, text) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };
    setText("sum-new", `新增孔 ${s.newCount} 个`);
    setText("sum-reuse", `复用已有孔 ${RR.popcount(s.reuseMask)} 个`);
    setText("sum-used", `合计使用挂点 ${s.usedCount} 个`);

    const isOriginal = choice.id === state.data.originalId;
    const badge = document.getElementById("anchor-badge");
    if (badge) {
      badge.textContent = isOriginal ? "与提交时原始联排一致" : "按最新孔况重排";
      badge.className = `badge ${isOriginal ? "badge-anchor" : "badge-replan"}`;
    }
    const status = document.getElementById("rerank-status");
    if (status) {
      status.textContent =
        `即时重排（无服务端请求）：新增 ${s.newCount}、复用 ${RR.popcount(s.reuseMask)}、` +
        `使用 ${s.usedCount}；候选 ${state.data.plans.length} 套` +
        (isOriginal ? "，平局锚定原始联排位置。" : "，已切换到孔况最优方案。");
    }
    if (resultSection) {
      resultSection.dataset.selectedId = String(choice.id);
      resultSection.dataset.originalId = String(state.data.originalId);
      resultSection.dataset.isOriginal = isOriginal ? "1" : "0";
    }
  }

  function renderAll(choice, existingMask) {
    renderSummary(choice, existingMask);
    renderSvg(choice, existingMask);
    renderShowTables(choice, existingMask);
    renderPunchList(choice, existingMask);
    syncChecklist(existingMask);
  }

  /* ---------------- 核心动作：按当前孔况重排 ---------------- */

  function rerank() {
    if (!state.data || !state.active || !RR) return null;
    const existingMask = currentExistingMask();
    const choice = RR.choosePlan(state.data.plans, existingMask, state.data.originalId);
    if (!choice) return null;
    state.choice = choice;
    renderAll(choice, existingMask);
    // 供自动化实测与控制台核对
    window.__planPage = {
      active: true,
      existingMask,
      selectedId: choice.id,
      originalId: state.data.originalId,
      isOriginal: choice.id === state.data.originalId,
      selected: choice,
      catalog: state.data,
    };
    return choice;
  }

  /* ---------------- 结构输入改动 -> 收起结果 ---------------- */

  const STRUCT_SELECTOR =
    "#wall_width, .point-x, input[name^='paint_width_'], .pin-select";

  function markStale() {
    if (!state.data || !resultSection) return; // 本页没有联排结果
    state.active = false;
    state.choice = null;
    resultSection.hidden = true;
    resultSection.dataset.active = "0";
    if (staleBanner) staleBanner.hidden = false;
    window.__planPage = Object.assign(window.__planPage || {}, { active: false });
  }

  document.addEventListener("input", (event) => {
    if (event.target && event.target.matches && event.target.matches(STRUCT_SELECTOR)) {
      markStale();
    }
  });
  document.addEventListener("change", (event) => {
    if (event.target && event.target.matches && event.target.matches(".pin-select")) {
      markStale();
    }
  });

  // 表单内「已有孔」勾选：唯一触发即时重排的控件（不收起结果）
  pointRows.forEach((row) => {
    row.querySelector(".point-hole").addEventListener("change", () => {
      if (state.active) rerank();
    });
  });

  const staleSubmit = document.getElementById("stale-submit");
  if (staleSubmit && form) {
    staleSubmit.addEventListener("click", () => {
      refreshPinSelects();
      form.requestSubmit ? form.requestSubmit() : form.submit();
    });
  }

  const resetHoles = document.getElementById("reset-holes");
  if (resetHoles && planDataNode) {
    resetHoles.addEventListener("click", () => {
      if (!state.data || !state.active) return;
      const initial = state.data.existingMask;
      activePoints().forEach((p, i) => {
        p.checkbox.checked = Boolean(initial & (1 << i));
      });
      rerank();
    });
  }

  /* ---------------- 启动 ---------------- */

  refreshPinSelects();

  if (planDataNode && RR) {
    try {
      state.data = JSON.parse(planDataNode.textContent || "{}");
    } catch (err) {
      console.error("无法解析联排候选目录", err);
      state.data = null;
    }
    if (state.data && Array.isArray(state.data.plans) && state.data.plans.length) {
      buildChecklist();
      state.active = true;
      resultSection.dataset.active = "1";
      rerank(); // 用目录 + 当前勾选水合全部动态区域（与服务端首联排一致）
    }
  }

  // 便于无浏览器环境/自动化做状态断言
  window.__planRerank = RR;
})();
