import { test } from "node:test";
import assert from "node:assert/strict";
import { RelativeMotion } from "../src/media/relative-motion";

test("慢速视角移动累计小数，不要求拖动或合成按键", () => {
  const motion = new RelativeMotion();
  const moves = Array.from({ length: 10 }, () => motion.take(1, -1, 40)).filter(
    (x) => !!x,
  );
  assert.equal(moves.length, 4);
  for (const move of moves)
    assert.deepEqual(move, { type: "relative", dx: 1, dy: -1 });
  assert.equal(motion.take(0, 0, 40), undefined);
  assert.equal(motion.take(1, 0, 40), undefined);
  motion.reset();
  assert.equal(motion.take(2, 0, 40), undefined);
});

test("视角移动过滤回中跳点，限制极端移动并保留方向", () => {
  const motion = new RelativeMotion();
  assert.equal(motion.take(700, 300, 40), undefined);
  assert.equal(motion.take(NaN, -9, 40), undefined);
  assert.deepEqual(motion.take(192, -48, 50), {
    type: "relative",
    dx: 48,
    dy: -12,
  });
  assert.deepEqual(motion.take(10, 20, 100), {
    type: "relative",
    dx: 10,
    dy: 20,
  });
});
