"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const RR = require("../../app/static/rerank.js");

test("popcount and bitIndices", () => {
  assert.equal(RR.popcount(0), 0);
  assert.equal(RR.popcount(0b10110), 3);
  assert.deepEqual(RR.bitIndices(0b10110), [1, 2, 4]);
  assert.deepEqual(RR.bitIndices(0), []);
});

test("primary key is new-hole count", () => {
  // plan0 uses points {0,1} with no holes -> 2 new; plan1 uses {2} existing -> 0 new
  const plans = [
    [0b0011, 0], // a={0,1}
    [0b0100, 0], // a={2}
  ];
  const E = 0b0100; // point 2 is an existing hole
  const choice = RR.choosePlan(plans, E, 0);
  assert.equal(choice.id, 1);
  assert.equal(choice.score.newCount, 0);
  assert.equal(choice.score.usedCount, 1);
});

test("secondary key is used-point count when new counts tie", () => {
  const plans = [
    [0b1111, 0], // 4 used, 2 new under E=0b0011
    [0b0011, 0b0000], // 2 used, 0 new? choose E carefully
  ];
  // E = 0b0011 (points 0,1 holes): plan0 new=2 used=4; plan1 new=0 used=2 -> plan1 wins primary
  let c = RR.choosePlan(plans, 0b0011, 0);
  assert.equal(c.id, 1);

  // Tie on new=1: plan A U=0b0111 (3 used; one existing bit0 -> new=2? compute below)
  // Construct two plans with equal newCount and equal usedCount.
  const tied = [
    [0b0011, 0b0000], // U={0,1}, used=2
    [0b0110, 0b0000], // U={1,2}, used=2
  ];
  const E = 0b0001; // hole at point0: plan0 new=1 ({1}); plan1 new=1 ({1,2} minus {1}? U={1,2}&~E = {1,2} -> new=2!)
  // Make E contain point1 instead:
  const E2 = 0b0010; // hole at point1
  // plan0 U={0,1}: new={0} count1; plan1 U={1,2}: new={2} count1; used both 2 -> tie
  c = RR.choosePlan(tied, E2, 99); // originalId out of range -> no anchor
  assert.ok([0, 1].includes(c.id));
  // stable mask tiebreak: U 0b0011(3) < 0b0110(6) -> id 0
  assert.equal(c.id, 0);
});

test("tie after new/used prefers the original plan positions", () => {
  // Two plans tie on (new, used) under E2=0b0010:
  //  id0 U=0b0011 ({0,1}); id1 U=0b0110 ({1,2})
  const plans = [
    [0b0011, 0],
    [0b0110, 0],
  ];
  const E = 0b0010;
  // Original is id1 (larger union mask, would lose stable mask tiebreak)
  const anchored = RR.choosePlan(plans, E, 1);
  assert.equal(anchored.id, 1, "平局必须选回原始完整联排");
  assert.equal(anchored.plan[0], 0b0110);

  // If the original is not in the metric tie set, metric winner still wins
  const plans2 = [
    [0b1111, 0], // new under E: U&~E with E=0b0010 -> bits {0,2,3} = 3 new
    [0b0011, 0], // new=1
    [0b0110, 0], // new=1
  ];
  const c2 = RR.choosePlan(plans2, E, 0); // original id0 has worse metrics
  assert.ok([1, 2].includes(c2.id));
});

test("anchor only breaks exact (new,used) ties and is deterministic", () => {
  const plans = [[0b0011, 0], [0b0110, 0], [0b1001, 0]];
  const E = 0b0000; // no holes: new == used; primary differs by used count here
  // Under E=0b0010 the first two tie; third U={0,3} used2 new2 -> worse new
  const c = RR.choosePlan(plans, 0b0010, 2); // original id2 not in tie
  assert.equal(c.id, 0, "非平局锚点不应影响结果（稳定掩码最小）");
  const c2 = RR.choosePlan(plans, 0b0010, 1);
  assert.equal(c2.id, 1, "锚点在平局集合中时优先原始");
});

test("random catalogs match an independent brute-force comparator", () => {
  function brute(plans, E, originalId) {
    let best = null;
    plans.forEach((p, i) => {
      const u = p[0] | p[1];
      const key = [
        RR.popcount(u & ~E),
        RR.popcount(u),
        i === originalId ? 0 : 1,
        u,
        i,
      ];
      if (!best) {
        best = { i, key };
        return;
      }
      for (let k = 0; k < key.length; k++) {
        if (key[k] !== best.key[k]) {
          if (key[k] < best.key[k]) best = { i, key };
          break;
        }
      }
    });
    return best.i;
  }

  let seed = 20261202;
  function rnd() {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  }
  for (let trial = 0; trial < 500; trial++) {
    const npts = 1 + Math.floor(rnd() * 16);
    const nplans = 1 + Math.floor(rnd() * 200);
    const plans = [];
    for (let i = 0; i < nplans; i++) {
      const a = Math.floor(rnd() * (1 << npts));
      const b = Math.floor(rnd() * (1 << npts));
      plans.push([a, b]);
    }
    const E = Math.floor(rnd() * (1 << npts));
    const originalId = Math.floor(rnd() * nplans);
    const got = RR.choosePlan(plans, E, originalId).id;
    const want = brute(plans, E, originalId);
    assert.equal(got, want, `trial ${trial} E=${E} orig=${originalId}`);
  }
});

test("empty catalog returns null", () => {
  assert.equal(RR.choosePlan([], 0, 0), null);
  assert.equal(RR.choosePlan(null, 0, 0), null);
});
