/*
 * 孔况即时重排 —— 纯排序核心（无 DOM 依赖）。
 *
 * 联排提交时，服务端已经枚举好每一档的合法排法并完成两档配对，
 * 目录里的每个 plan 是一对位掩码 [maskA, maskB]：
 *   第 k 个置位（从小到大）对应该档第 k 幅画所挂的挂点序号。
 * 勾选/取消「已有孔」时，浏览器只对这些**已配对的联排方案**重新打分，
 * 不请求服务端、不重算各档合法排法、也不重新做两档笛卡尔积。
 *
 * 选择规则（与需求一致）：
 *   1. 新增孔数 = 并集用到、但当前不是已有孔的挂点数（越少越好）；
 *   2. 使用点数 = 两档并集挂点数（越少越好）；
 *   3. 前两项平局时，优先选回“原来完整联排”（originalId 指向的方案，
 *      其挂画位置逐幅一致）；
 *   4. 仍平局时按并集掩码、目录序号取稳定最小。
 *
 * 本文件同时挂到 window.PlanRerank（浏览器）和 module.exports（Node 测试）。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.PlanRerank = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function popcount(mask) {
    let n = 0;
    while (mask) {
      mask &= mask - 1;
      n += 1;
    }
    return n;
  }

  function usedMaskOf(plan) {
    // plan 形如 [maskA, maskB] 或 { a: maskA, b: maskB }
    if (Array.isArray(plan)) {
      return plan[0] | plan[1];
    }
    return plan.a | plan.b;
  }

  function maskOf(plan, showIndex) {
    if (Array.isArray(plan)) {
      return plan[showIndex];
    }
    return showIndex === 0 ? plan.a : plan.b;
  }

  /** 单个方案在给定孔况下的打分明细。 */
  function scorePlan(plan, existingMask, originalId, id) {
    const used = usedMaskOf(plan);
    const newMask = used & ~existingMask;
    const newCount = popcount(newMask);
    const usedCount = popcount(used);
    return {
      id,
      usedMask: used,
      newMask,
      reuseMask: used & existingMask,
      newCount,
      usedCount,
      isOriginal: id === originalId,
    };
  }

  function compareScore(a, b) {
    if (a.newCount !== b.newCount) return a.newCount - b.newCount;
    if (a.usedCount !== b.usedCount) return a.usedCount - b.usedCount;
    // 平局锚点：原始完整联排优先（其挂画位置与首次联排完全相同）
    if (a.isOriginal !== b.isOriginal) return a.isOriginal ? -1 : 1;
    if (a.usedMask !== b.usedMask) return a.usedMask - b.usedMask;
    return a.id - b.id;
  }

  /**
   * 按新孔况从候选目录中选出最优联排。
   * 返回 { id, plan, score }；plans 为空时返回 null。
   */
  function choosePlan(plans, existingMask, originalId) {
    if (!Array.isArray(plans) || plans.length === 0) return null;
    let best = null;
    for (let i = 0; i < plans.length; i += 1) {
      const score = scorePlan(plans[i], existingMask, originalId, i);
      if (!best || compareScore(score, best.score) < 0) {
        best = { id: i, plan: plans[i], score };
      }
    }
    return best;
  }

  /** 位掩码 -> 置位下标列表（升序），即该档各幅画的挂点序号。 */
  function bitIndices(mask) {
    const out = [];
    let i = 0;
    let m = mask;
    while (m) {
      if (m & 1) out.push(i);
      m >>= 1;
      i += 1;
    }
    return out;
  }

  return {
    popcount,
    usedMaskOf,
    maskOf,
    scorePlan,
    compareScore,
    choosePlan,
    bitIndices,
  };
});
