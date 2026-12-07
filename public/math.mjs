import { InputError, validateSnapshot } from "./methods-model.mjs";
export const defaults = () => ({
  version: 1,
  name: "Everyday sourdough",
  flour: 1000,
  water: 75,
  salt: 2,
  leaven: 20,
  starterHydration: 100,
  milk: 0,
  yeast: 0,
  bakingpowder: 0,
  oil: 0,
  sugar: 0,
  butter: 0,
  eggs: 0,
  honey: 0,
  milkChocolate: 0,
  darkChocolate: 0,
  wholeWheat: 0,
  rye: 0,
  portions: 2,
  notes: "",
  method: null,
});
export const ingredients = {
  water: "Water",
  salt: "Salt",
  leaven: "Sourdough starter / leaven",
  milk: "Milk",
  yeast: "Instant yeast",
  bakingpowder: "Baking powder",
  oil: "Oil",
  sugar: "Sugar",
  butter: "Butter",
  eggs: "Eggs",
  honey: "Honey",
  milkChocolate: "Milk chocolate",
  darkChocolate: "Dark chocolate",
};
function validateLevain(input) {
  if (input == null) return null;
  if (typeof input !== "object" || Array.isArray(input))
    throw new InputError("Enter a levain build.");
  const { starterParts, flourParts, waterParts, seedHydration, restMinutes = 0, notes = "" } = input;
  for (const [parts, label, min] of [
    [starterParts, "starter", 0.001],
    [flourParts, "flour", 0.001],
    [waterParts, "water", 0],
  ]) {
    if (!Number.isFinite(parts) || parts < min || parts > 100000)
      throw new InputError(`Enter levain ${label} parts between ${min} and 100000.`);
  }
  if (!Number.isFinite(seedHydration) || seedHydration < 0 || seedHydration > 500)
    throw new InputError("Enter a seed starter hydration between 0 and 500%.");
  if (!Number.isInteger(restMinutes) || restMinutes < 0 || restMinutes > 10080)
    throw new InputError("Enter a levain lead time between 0 and 168 hours.");
  if (typeof notes !== "string" || notes.length > 1000)
    throw new InputError("Use up to 1,000 characters for levain notes.");
  return { starterParts, flourParts, waterParts, seedHydration, restMinutes, notes };
}
function ratioLabel({ starterParts, flourParts, waterParts }) {
  return [starterParts, flourParts, waterParts].join(":");
}
function levainWeights(levain, grams, hydration) {
  const scale = grams / (levain.starterParts + levain.flourParts + levain.waterParts);
  return {
    grams,
    seed: levain.starterParts * scale,
    flour: levain.flourParts * scale,
    water: levain.waterParts * scale,
    hydration,
    ratio: ratioLabel(levain),
  };
}
export function validate(input) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw Error("A recipe object is required.");
  const r = defaults();
  for (const key of Object.keys(r)) if (key in input) r[key] = input[key];
  for (const key of Object.keys(r).filter(
    (k) => typeof defaults()[k] === "number",
  )) {
    if (
      typeof r[key] !== "number" ||
      !Number.isFinite(r[key]) ||
      r[key] < 0 ||
      r[key] > 100000
    )
      throw Error(
        `Enter a valid non-negative number for ${ingredients[key] ?? { starterHydration: "starter hydration", wholeWheat: "whole wheat", portions: "pieces" }[key] ?? key}.`,
      );
  }
  if (r.version !== 1) throw Error("Unsupported recipe version.");
  if (
    r.flour <= 0 ||
    r.flour > 100000 ||
    r.portions < 1 ||
    r.portions > 1000 ||
    !Number.isInteger(r.portions)
  )
    throw Error(
      "Flour must be positive and portions must be a whole number from 1 to 1000.",
    );
  if (r.wholeWheat + r.rye > 100)
    throw Error("Whole wheat and rye must total no more than 100%.");
  if (r.starterHydration > 500)
    throw Error("Starter hydration must be between 0 and 500%.");
  if (
    typeof r.name !== "string" ||
    !r.name.trim() ||
    r.name.length > 120 ||
    typeof r.notes !== "string" ||
    r.notes.length > 10000
  )
    throw Error(
      "Use a recipe name up to 120 characters and notes up to 10,000 characters.",
    );
  r.method = validateSnapshot(r.method);
  const levain = validateLevain(input.levain);
  if (levain) {
    if (!r.leaven) throw new InputError("Enter a positive levain weight for this build.");
    const seedFlour = levain.starterParts / (1 + levain.seedHydration / 100);
    const flour = levain.flourParts + seedFlour;
    const water = levain.waterParts + seedFlour * levain.seedHydration / 100;
    r.starterHydration = 100 * water / flour;
    if (r.starterHydration > 500 + 1e-10)
      throw new InputError("Enter a levain ratio that yields at most 500% hydration.");
    r.starterHydration = Math.min(500, r.starterHydration);
    r.levain = levain;
  }
  return r;
}
export function calculate(input) {
  const r = validate(input),
    grams = Object.fromEntries(
      Object.keys(ingredients).map((k) => [k, (r.flour * r[k]) / 100]),
    );
  const starterFlour = grams.leaven / (1 + r.starterHydration / 100),
    starterWater = grams.leaven - starterFlour;
  const totalFlour = r.flour + starterFlour,
    totalWater = grams.water + starterWater;
  const dough = r.flour + Object.values(grams).reduce((a, b) => a + b, 0);
  return {
    grams,
    levain: r.levain ? levainWeights(r.levain, grams.leaven, r.starterHydration) : null,
    starterFlour,
    starterWater,
    totalFlour,
    totalWater,
    dough,
    hydration: (100 * totalWater) / totalFlour,
    liquidHydration: (100 * (totalWater + grams.milk)) / totalFlour,
    prefermented: (100 * starterFlour) / totalFlour,
    saltTotal: (100 * grams.salt) / totalFlour,
    portion: dough / r.portions,
  };
}
export function scale(input, target) {
  if (!Number.isFinite(target) || target <= 0)
    throw Error("Enter a positive target dough weight.");
  return validate({
    ...input,
    flour: (input.flour * target) / calculate(input).dough,
  });
}
export function setPrefermentedFlour(input, percent) {
  const recipe = validate(input), current = calculate(recipe);
  if (!Number.isFinite(percent) || percent < 0 || percent >= 100)
    throw new InputError("Enter a prefermented flour percentage between 0 and less than 100.");
  const prefermentedFlour = current.totalFlour * percent / 100;
  const levainWater = prefermentedFlour * recipe.starterHydration / 100;
  const flour = current.totalFlour - prefermentedFlour;
  if (levainWater - current.totalWater > 1e-8)
    throw new InputError("That much levain would contain more water than the whole dough.");
  const grams = {
    ...current.grams,
    water: Math.max(0, current.totalWater - levainWater),
    leaven: prefermentedFlour + levainWater,
  };
  return validate({
    ...recipe,
    flour,
    ...Object.fromEntries(Object.entries(grams).map(([key, weight]) => [key, 100 * weight / flour])),
  });
}
export function fromQuery(query) {
  const p = new URLSearchParams(query),
    r = defaults();
  for (const key of Object.keys(r))
    if (p.has(key))
      r[key] =
        typeof r[key] === "number"
          ? p.get(key).trim()
            ? Number(p.get(key))
            : NaN
          : key === "method"
            ? JSON.parse(p.get(key))
            : p.get(key);
  if (p.has("levain")) r.levain = JSON.parse(p.get("levain"));
  // BRDCLC names its three identical 100%-hydration preferments separately.
  const aliases = ["starter", "poolish"];
  if (!p.has("leaven") && aliases.some((k) => p.has(k))) r.leaven = 0;
  for (const alias of aliases)
    if (p.has(alias))
      r.leaven += p.get(alias).trim() ? Number(p.get(alias)) : NaN;
  return validate(r);
}
export function toQuery(r) {
  return new URLSearchParams(
    Object.entries(validate(r))
      .filter(([, value]) => value !== null)
      .map(([key, value]) => [key, typeof value === "object" ? JSON.stringify(value) : value]),
  ).toString();
}
const g = (n) => `${Number(n.toFixed(1))} g`;
export function weighedIngredients(input) {
  const r = validate(input), c = calculate(r);
  return [
    { key: "whiteFlour", name: "white flour", grams: r.flour * (100 - r.wholeWheat - r.rye) / 100, note: "" },
    { key: "wholeWheat", name: "whole wheat flour", grams: r.flour * r.wholeWheat / 100, note: "" },
    { key: "rye", name: "rye flour", grams: r.flour * r.rye / 100, note: "" },
    ...Object.entries(c.grams).map(([key, grams]) => ({
      key, name: key === "leaven" && r.levain ? "ripe levain" : ingredients[key], grams,
      note: key === "leaven" ? `(${r.levain ? Number(r.starterHydration.toFixed(2)) : r.starterHydration}% hydration)` : "",
    })),
  ].filter((row) => row.grams > 0);
}
export function recipeSteps(recipe) {
  const steps = recipe?.method?.steps ?? [], levain = recipe?.levain;
  if (!levain) return steps;
  return [{
    kind: "levain",
    title: "Build the levain",
    instructions: [
      `Mix the build ingredients at ${ratioLabel(levain)} (starter : flour : water). Cover and leave to ripen.`,
      "Check for rise and aeration before using the levain in the dough.",
      levain.notes,
    ].filter(Boolean).join("\n"),
    restMinutes: levain.restMinutes,
  }, ...steps];
}
// Method portions use the formula's ingredient groups. Added flour includes
// every flour component; starter remains one weighed ingredient, counted once.
export function ingredientPlan(input) {
  const recipe = validate(input), rows = weighedIngredients(recipe);
  const steps = recipe.method?.steps ?? [];
  const groupKey = (row) => ["whiteFlour", "wholeWheat", "rye"].includes(row.key) ? "flour" : row.key;
  const assigned = new Map();
  for (const step of steps) for (const { key, percent } of step.ingredientAdditions ?? [])
    assigned.set(key, (assigned.get(key) ?? 0) + percent);
  const offset = recipe.levain ? 1 : 0;
  const plan = steps.map((step, stepIndex) => {
    const portions = new Map((step.ingredientAdditions ?? []).map((a) => [a.key, a.percent]));
    return rows.flatMap((row, originalIndex) => {
      const percent = portions.get(groupKey(row)) ?? 0;
      return percent ? [{ ...row, originalIndex, id: `${stepIndex + offset}:${row.key}`, percent,
        // Normalize only floating-point overflow at an otherwise complete split.
        grams: row.grams * percent / Math.max(100, assigned.get(groupKey(row)) ?? 0) }] : [];
    });
  });
  const preparation = rows.flatMap((row, originalIndex) => {
    const percent = Math.max(0, 100 - (assigned.get(groupKey(row)) ?? 0));
    return percent > 0 ? [{ ...row, originalIndex, id: `prep:${row.key}`, percent,
      grams: row.grams * percent / 100 }] : [];
  });
  if (recipe.levain) {
    const build = calculate(recipe).levain;
    plan.unshift([
      { key: "seed", name: "Ripe seed starter", grams: build.seed },
      { key: "flour", name: "Levain flour", grams: build.flour },
      { key: "water", name: "Levain water", grams: build.water },
    ].filter((row) => row.grams > 0).map((row) => ({ ...row, id: `levain:${row.key}`, percent: 100 })));
  }
  return { preparation, steps: plan };
}
export function schemaRecipe(input) {
  const r = validate(input), c = calculate(r);
  const buildLine = c.levain
    ? `Weigh ${g(c.levain.seed)} ripe seed starter, ${g(c.levain.flour)} flour and ${g(c.levain.water)} water. Use ${g(c.levain.grams)} ripe levain in the dough.`
    : "";
  const instructions = recipeSteps(r).map((step, index) => ({
    "@type": "HowToStep",
    name: step.title,
    text: [
      index === 0 && buildLine,
      step.instructions,
      step.restMinutes && (index === 0 && c.levain
        ? `Planned lead time is ${step.restMinutes} minutes.`
        : `Rest for ${step.restMinutes} minutes after this step.`),
    ].filter(Boolean).join("\n") || step.title,
  }));
  if (!r.method) {
    instructions.push(...r.notes.split("\n").filter((text) => text.trim())
      .map((text) => ({ "@type": "HowToStep", text })));
  }
  return {
    "@context": "https://schema.org",
    "@type": "Recipe",
    name: r.name,
    recipeYield: `${r.portions} dough portions of ${g(c.portion)} before baking`,
    description: `${c.hydration.toFixed(2)}% water hydration including starter; ${g(c.dough)} dough; ${r.portions} pieces of ${g(c.portion)} before baking. Percentages use added flour. Starter hydration ${r.starterHydration}%. Milk counted separately: ${c.liquidHydration.toFixed(2)}% liquid hydration.${r.method ? ` Method: ${r.method.name}.${r.notes.trim() ? ` Recipe notes: ${r.notes}` : ""}` : ""}`,
    recipeIngredient: weighedIngredients(r).map(
      ({ name, grams, note }) => `${g(grams)} ${name}${note ? ` ${note}` : ""}`,
    ),
    recipeInstructions: instructions,
    keywords: "bread, baker percentage, sourdough",
  };
}

// Conventional three-/four-factor estimate; temperatures and friction are in °C.
export function waterTemperature({
  target,
  room,
  flour,
  starter = null,
  friction,
}) {
  for (const [name, value] of Object.entries({
    target,
    room,
    flour,
    friction,
    ...(starter === null ? {} : { starter }),
  })) {
    if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      value < -50 ||
      value > 100
    )
      throw Error(
        `Enter a measured ${name === "friction" ? "mixing friction factor" : name + " temperature"} between −50 and 100 °C.`,
      );
  }
  return (
    target * (starter === null ? 3 : 4) -
    room -
    flour -
    (starter ?? 0) -
    friction
  );
}
export function mixingFriction({ actual, water, room, flour, starter = null }) {
  return waterTemperature({
    target: actual,
    room,
    flour,
    starter,
    friction: water,
  });
}

// Presets describe added flour only; recipes retain independent numeric values.
export function validateBlend(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      typeof input.name !== "string" || !input.name.trim() || input.name.length > 120)
    throw Error("Use a flour blend name of up to 120 characters.");
  for (const key of ["wholeWheat", "rye"])
    if (typeof input[key] !== "number" || !Number.isFinite(input[key]) || input[key] < 0 || input[key] > 100)
      throw Error("Enter flour blend percentages between 0 and 100.");
  if (input.wholeWheat + input.rye > 100)
    throw Error("Whole wheat and rye must total no more than 100%.");
  return { name: input.name.trim(), wholeWheat: input.wholeWheat, rye: input.rye };
}
export function applyBlend(recipe, blend) {
  const { wholeWheat, rye } = validateBlend(blend);
  return validate({ ...recipe, wholeWheat, rye });
}
