import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { defaults, validate, calculate, ingredientPlan, weighedIngredients, scale, toQuery, fromQuery, recipeSteps, schemaRecipe, setPrefermentedFlour } from "../public/math.mjs";
import { validateMethod, methodSnapshot } from "../public/methods-model.mjs";
import { newBakeSession, validateBakeSession } from "../public/bake-mode-model.mjs";
import { validateBake } from "../public/bakes-model.mjs";
import { validateStepTimings, restDeadline } from "../public/bake-timing-model.mjs";
const step = (ingredientAdditions = []) => ({ title: "Mix", instructions: "Mix the additions.", restMinutes: 30, ingredientAdditions });
const method = () => ({ name: "Split mix", steps: [
  step([{ key: "flour", percent: 100 }, { key: "water", percent: 90 }]),
  step([{ key: "leaven", percent: 100 }, { key: "water", percent: 10 }]),
] });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} differs from ${b}`);

test("method ingredient portions reject invalid allocations and retain legacy shape", () => {
  const legacy = { name: "Legacy", steps: [{ title: "Mix", instructions: "", restMinutes: 0 }] };
  assert.deepEqual(validateMethod(legacy), legacy);
  assert.deepEqual(validateMethod({ ...legacy, steps: [step()] }).steps[0],
    { title: "Mix", instructions: "Mix the additions.", restMinutes: 30 });
  for (const additions of [null, {}, [{ key: ["water"], percent: 100 }], [{ key: "unknown", percent: 100 }], [{ key: "water", percent: "100" }],
    [{ key: "water", percent: NaN }], [{ key: "water", percent: Infinity }], [{ key: "water", percent: 0 }],
    [{ key: "water", percent: -1 }], [{ key: "water", percent: 101 }],
    [{ key: "water", percent: 50 }, { key: "water", percent: 50 }]]) {
    assert.throws(() => validateMethod({ name: "Bad", steps: [step(additions)] }));
  }
  assert.throws(() => validateMethod({ name: "Over", steps: [step([{ key: "water", percent: 60 }]), step([{ key: "water", percent: 50 }])] }));
  assert.deepEqual(validateMethod(method()), method());
});

test("ingredient plans preserve mass, mixed flours, arbitrary starter hydration and batch scaling", () => {
  for (const starterHydration of [0, 50, 100, 200, 500]) {
    const recipe = { ...defaults(), wholeWheat: 30, rye: 10, starterHydration, method: method() };
    for (const batch of [recipe, scale(recipe, 1234.567)]) {
      const plan = ingredientPlan(batch), all = [...plan.preparation, ...plan.steps.flat()];
      near(all.reduce((n, row) => n + row.grams, 0), calculate(batch).dough);
      assert.deepEqual(plan.preparation.map((row) => row.key), ["salt"]);
      near(plan.steps[0].filter((row) => ["whiteFlour", "wholeWheat", "rye"].includes(row.key)).reduce((n, row) => n + row.grams, 0), batch.flour);
      near(plan.steps[0].find((row) => row.key === "water").grams, calculate(batch).grams.water * 0.9);
      near(plan.steps[1].find((row) => row.key === "water").grams, calculate(batch).grams.water * 0.1);
      assert.equal(plan.steps[1].find((row) => row.key === "leaven").note, `(${starterHydration}% hydration)`);
      assert.equal(plan.preparation[0].originalIndex, weighedIngredients(batch).findIndex((row) => row.key === "salt"));
    }
  }
});

test("partial allocations leave an explicit preparation remainder; unused method ingredients add no mass", () => {
  const recipe = { ...defaults(), method: { name: "Partial", steps: [step([{ key: "water", percent: 25 }, { key: "eggs", percent: 100 }])] } };
  const plan = ingredientPlan(recipe);
  assert.equal(plan.steps[0].length, 1);
  near(plan.preparation.find((row) => row.key === "water").grams, 562.5);
  near(plan.steps[0][0].grams, 187.5);
  const legacy = ingredientPlan(defaults());
  assert.deepEqual(legacy.preparation.map(({ key, name, grams, note }) => ({ key, name, grams, note })), weighedIngredients(defaults()));
  assert.deepEqual(legacy.steps, []);
});

test("floating point complete splits do not allocate more than the full ingredient mass", () => {
  const percentages = [10.1, 10.1, 10.1, 10.1, 10.1, 10.1, 10.1, 10.1, 10.1, 9.1];
  const recipe = { ...defaults(), method: { name: "Decimal portions", steps: percentages.map((percent) => step([{ key: "water", percent }])) } };
  const plan = ingredientPlan(recipe);
  near([...plan.preparation, ...plan.steps.flat()].filter((row) => row.key === "water").reduce((n, row) => n + row.grams, 0), 750);
});

test("assigned method snapshots and per-portion checks remain independent of library and preparation changes", () => {
  const record = { id: randomUUID(), updatedAt: "2026-11-10T08:00:00Z", method: method() };
  const recipe = validate({ ...defaults(), method: methodSnapshot(record) });
  const session = newBakeSession({ id: randomUUID(), recipe });
  const original = structuredClone(session.recipe);
  record.method.steps[0].ingredientAdditions[0].percent = 50;
  assert.deepEqual(session.recipe, original);
  assert.deepEqual(fromQuery(toQuery(recipe)), recipe);
  const checked = validateBakeSession({ ...session, weighed: [0, 1, 2, 3], weighedAdditions: ["0:water", "0:water", "99:water", "0:salt", 1] });
  assert.deepEqual(checked.weighedAdditions, ["0:water"]);
  assert.equal(checked.weighedAdditions.includes("1:leaven"), false);
});

test("actual stage times survive validation independently of checked steps and measured fermentation", () => {
  const session = newBakeSession({ id: randomUUID(), recipe: { ...defaults(), method: method() } });
  const timing = { startedAt: "2026-11-10T23:30:00+01:00", completedAt: "2026-11-10T23:45:00+01:00" };
  const timed = validateBakeSession({ ...session, completedSteps: [0, 1], stepTimings: [timing] });
  assert.equal(restDeadline(timed, 0), "2026-11-10T23:15:00.000Z");
  assert.equal(restDeadline(timed, 1), null);
  assert.deepEqual(validateBakeSession({ ...session, completedSteps: [0] }).stepTimings, []);
  const bake = validateBake({ date: "2026-11-10", recipe: session.recipe, stepTimings: timed.stepTimings });
  assert.deepEqual(validateBake(JSON.parse(JSON.stringify(bake))), bake);
  assert.equal(bake.bulkMinutes, null);
  assert.equal(bake.proofMinutes, null);
  assert.deepEqual(bake.stepResults, []);
  timed.stepTimings[0].startedAt = "2026-11-10T00:00:00Z";
  assert.equal(bake.stepTimings[0].startedAt, timing.startedAt);
});

test("timing validation accepts a finish alone and rejects invalid dates, reversed times and wrong method sizes", () => {
  for (const startedAt of [[], {}, 123, "tomorrow", "2026-02-30T12:00:00Z", "2026-11-10T24:00:00Z", "2026-11-10T12:00:00"])
    assert.throws(() => validateStepTimings([{ startedAt }], 1));
  assert.deepEqual(validateStepTimings([{ completedAt: "2026-11-10T12:00:00Z" }], 1),
    [{ startedAt: null, completedAt: "2026-11-10T12:00:00Z" }]);
  assert.throws(() => validateStepTimings([{ startedAt: "2026-11-10T12:00:00Z", completedAt: "2026-11-10T11:00:00Z" }], 1));
  assert.throws(() => validateStepTimings([{}], 0));
  assert.throws(() => validateStepTimings([[]], 1));
  assert.deepEqual(validateStepTimings([{}], 1), [{ startedAt: null, completedAt: null }]);
  assert.deepEqual(validateStepTimings([{ startedAt: "2026-11-10T12:00:00Z", completedAt: "2026-11-10T12:00:00Z" }], 1),
    [{ startedAt: "2026-11-10T12:00:00Z", completedAt: "2026-11-10T12:00:00Z" }]);
});

test("chocolate additions retain weights and snapshots through planning, scaling and bake records", () => {
  const library = { id: randomUUID(), updatedAt: "2026-11-17T10:00:00Z", method: {
    name: "Fold inclusions", steps: [step([{ key: "milkChocolate", percent: 50 }, { key: "darkChocolate", percent: 100 }])],
  } };
  const recipe = validate({ ...defaults(), milkChocolate: 8, darkChocolate: 2, method: methodSnapshot(library) });
  const plan = ingredientPlan(recipe);
  assert.equal(plan.steps[0].find((row) => row.key === "milkChocolate").grams, 40);
  assert.equal(plan.steps[0].find((row) => row.key === "darkChocolate").grams, 20);
  assert.equal(plan.preparation.find((row) => row.key === "milkChocolate").grams, 40);
  const session = newBakeSession({ id: randomUUID(), recipe });
  const bake = validateBake({ date: "2026-11-17", recipe: session.recipe });
  library.method.steps[0].ingredientAdditions[0].percent = 100;
  assert.equal(session.recipe.method.steps[0].ingredientAdditions[0].percent, 50);
  assert.equal(bake.recipe.milkChocolate, 8);
  assert.equal(bake.recipe.darkChocolate, 2);
  assert.deepEqual(validateBakeSession(JSON.parse(JSON.stringify(session))).recipe, recipe);
  const scaled = scale(recipe, 1000);
  near([...ingredientPlan(scaled).preparation, ...ingredientPlan(scaled).steps.flat()].reduce((n, row) => n + row.grams, 0), 1000);
});

test("spreadsheet formula balances levain, mix and total flour", () => {
  const totalFlour = 3600 / 1.82;
  const recipe = setPrefermentedFlour({
    ...defaults(),
    flour: totalFlour * 0.95,
    water: 100 * (0.8 - 0.05) / 0.95,
    salt: 2 / 0.95,
    leaven: 10 / 0.95,
    levain: { starterParts: 1, flourParts: 5, waterParts: 5, seedHydration: 100 },
  }, 10);
  const c = calculate(recipe);
  near(c.dough, 3600);
  near(c.totalFlour, totalFlour);
  near(c.hydration, 80);
  near(c.saltTotal, 2);
  near(c.prefermented, 10);
  near(c.levain.grams, 0.2 * totalFlour);
  near(c.levain.seed, c.levain.grams / 11);
  near(c.levain.flour, c.levain.grams * 5 / 11);
  near(c.levain.water, c.levain.flour);
});

test("stiff and liquid levain builds account for seed hydration and scale with the batch", () => {
  for (const [seedHydration, waterParts] of [[0, 0], [50, 2], [125, 6], [500, 25]]) {
    const levain = { starterParts: 1, flourParts: 5, waterParts, seedHydration };
    const recipe = validate({ ...defaults(), levain, milk: 5 });
    const batch = scale(recipe, 1234.567), c = calculate(batch);
    const seedFlour = c.levain.seed / (1 + seedHydration / 100);
    near(c.dough, 1234.567);
    near(c.starterFlour, c.levain.flour + seedFlour);
    near(c.starterWater, c.levain.water + c.levain.seed - seedFlour);
    near(c.levain.seed + c.levain.flour + c.levain.water, c.grams.leaven);
    near(weighedIngredients(batch).reduce((sum, row) => sum + row.grams, 0), c.dough);
    assert.deepEqual(fromQuery(toQuery(batch)), batch);
    const adjusted = calculate(setPrefermentedFlour(batch, 5));
    near(adjusted.totalFlour, c.totalFlour);
    near(adjusted.totalWater, c.totalWater);
    near(adjusted.grams.milk, c.grams.milk);
    near(adjusted.dough, c.dough);
    near(adjusted.prefermented, 5);
  }
  assert.throws(() => setPrefermentedFlour({ ...defaults(), water: 0 }, 50), /more water/);
  const levain = { starterParts: 1, flourParts: 5, waterParts: 5, seedHydration: 100 };
  for (const invalid of [{ starterParts: 0 }, { flourParts: 0 }, { waterParts: -1 }, { waterParts: 100 },
    { seedHydration: 600 }, { restMinutes: 10081 }, { notes: 12 }])
    assert.throws(() => validate({ ...defaults(), levain: { ...levain, ...invalid } }));
});

test("a captured levain build leads the timeline and preserves dough-step assignments", () => {
  const levain = { starterParts: 1, flourParts: 5, waterParts: 5, seedHydration: 100,
    restMinutes: 600, notes: "Use rye flour." };
  const draft = { ...defaults(), levain, method: method() };
  const session = newBakeSession({ id: randomUUID(), recipe: draft });
  draft.levain.flourParts = 4;
  assert.equal(session.recipe.levain.flourParts, 5);
  assert.equal(session.recipe.method.steps.length, 2);
  assert.deepEqual(recipeSteps(session.recipe).map((step) => step.title), ["Build the levain", "Mix", "Mix"]);
  const plan = ingredientPlan(session.recipe);
  near(plan.steps[0].reduce((sum, row) => sum + row.grams, 0), 200);
  near(plan.steps[2].find((row) => row.key === "leaven").grams, 200);
  const timing = { completedAt: "2026-12-07T21:00:00+01:00" };
  const progressed = validateBakeSession({ ...session, stepIndex: 2, completedSteps: [0],
    weighedAdditions: ["levain:seed", "1:water", "2:leaven", "0:leaven"], stepTimings: [timing] });
  assert.equal(progressed.stepIndex, 2);
  assert.deepEqual(progressed.weighedAdditions, ["levain:seed", "1:water", "2:leaven"]);
  assert.equal(restDeadline(progressed, 0), "2026-12-08T06:00:00.000Z");
  const bake = validateBake({ date: "2026-12-08", recipe: session.recipe, stepTimings: [{}, {}, timing] });
  assert.equal(bake.stepTimings[2].completedAt, timing.completedAt);
  const alone = newBakeSession({ id: session.recipeId, recipe: { ...session.recipe, method: null } });
  assert.equal(alone.tab, "method");
  assert.equal(recipeSteps(alone.recipe).length, 1);
  assert.match(schemaRecipe(alone.recipe).recipeInstructions[0].text, /200 g ripe levain/);
});
