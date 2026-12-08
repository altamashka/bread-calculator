import {
  defaults,
  validateBlend,
  applyBlend,
  ingredients,
  calculate,
  validate,
  scale,
  fromQuery,
  toQuery,
  schemaRecipe,
  setPrefermentedFlour,
  recipeSteps,
} from "./math.mjs";
import { methodSnapshot, duration } from "./methods-model.mjs";
import {
  $,
  api,
  post,
  notice,
  download,
  methodPreview,
  same,
  guard,
  guardUnload,
} from "./ui.mjs";
const fmt = (n) =>
    Number(n.toFixed(1)).toLocaleString("en-GB", { maximumFractionDigits: 1 }),
  g = (n) => `${fmt(n)} g`;
let recipe = defaults(),
  savedId = null,
  records = [],
  methods = [],
  blends = [],
  valid = true,
  dirty = false,
  ready = false,
  busy = false,
  mealie = false,
  syncState = null,
  syncRequest = 0;
const levainFields = {
  levainStarterParts: "starterParts",
  levainFlourParts: "flourParts",
  levainWaterParts: "waterParts",
  levainSeedHydration: "seedHydration",
  levainLeadHours: "restMinutes",
  levainNotes: "notes",
};
const initialQuery = new URLSearchParams(location.search),
  requestedId = initialQuery.get("recipeId"),
  formulaLink = [...initialQuery.keys()].some(
    (k) => !["recipeId", "draft"].includes(k),
  );
let restoredDraft = null;
try {
  const value = JSON.parse(sessionStorage.getItem("bread-draft") ?? "null");
  if (value?.recipe)
    restoredDraft = { ...value, recipe: validate(value.recipe) };
} catch {}
let draftBaseline = structuredClone(recipe);
const current = () => records.find((r) => r.id === savedId);
function status(text, error = false) {
  notice(text, error);
  if (ready) savedState();
}
try {
  recipe = location.search ? fromQuery(location.search) : defaults();
} catch (e) {
  status(`Could not load the recipe link: ${e.message}`, true);
}
draftBaseline = structuredClone(recipe);
function savedState() {
  const record = current();
  dirty = !!savedId
    ? !same(validateSafe(recipe), validateSafe(record?.recipe)) ||
      (mealie &&
        (record?.mealieEnabled ?? !!record?.mealieExportedAt) !==
          $("saveMealie").checked)
    : !same(recipe, draftBaseline);
  $("saveState").textContent = !savedId
    ? "Not saved"
    : dirty
      ? "Unsaved changes"
      : "Saved";
  $("saveState").dataset.dirty = String(dirty);
  $("save").disabled = !ready || !valid || busy;
  $("save").textContent = busy
    ? "Saving…"
    : savedId
      ? "Save changes"
      : "Save recipe";
  const syncText = !savedId ? "Save here first"
    : busy ? "Saving…"
    : dirty ? "Unsaved changes"
    : !mealie ? "Saved here · Mealie unavailable"
    : syncState?.link === "missing" ? "Saved here · Mealie copy missing"
    : syncState?.link === "unavailable" ? "Saved here · Mealie status unavailable"
    : syncState?.link === "unverified" ? "Saved here · Mealie link unverified"
    : syncState?.synced ? "Saved here · Mealie synced"
    : syncState ? "Saved here · Mealie not synced"
    : "Saved here · checking Mealie";
  $("syncStatus").textContent = syncText;
  $("quickSaveState").textContent = syncText;
  $("quickSave").disabled = $("save").disabled;
  $("quickSave").textContent = $("save").textContent;
  for (const id of ["startBake", "quickBake"]) {
    $(id).href = savedId ? `/bake?recipeId=${encodeURIComponent(savedId)}` : "/bake";
    $(id).setAttribute("aria-disabled", String(!savedId || dirty || busy));
  }
  $("saveMealie").disabled = !mealie || busy;
  $("saved").disabled = !ready || busy;
  $("reset").disabled = busy;
  $("deleteRecipe").hidden = !record;
  $("deleteRecipe").disabled = !ready || busy;
  $("duplicate").disabled = busy;
  $("logBake").setAttribute("aria-disabled", String(!savedId || dirty));
  $("bakeHint").textContent =
    !savedId || dirty ? "Save this recipe before recording a bake." : "";
  $("logBake").href = savedId
    ? `/bakes?recipeId=${encodeURIComponent(savedId)}`
    : "/bakes";
  if (mealie)
    $("mealieHint").textContent =
      syncState?.link === "missing"
        ? "Save here only to keep working, or choose Delete recipe to remove this copy."
        : record?.mealieSlug || record?.mealieExportedAt
          ? "Linked to Mealie. Saving updates its ingredients and method."
          : "First save creates one linked Mealie recipe. Later saves update it.";
}
function validateSafe(value) {
  try {
    return validate(value);
  } catch {
    return value;
  }
}
for (const [key, label] of Object.entries(ingredients)) {
  const row = document.createElement("div");
  row.className = "ingredient";
  const lab = document.createElement("label");
  lab.htmlFor = key;
  if (key === "leaven") lab.id = "leavenLabel";
  lab.textContent = key === "leaven" ? "Starter / leaven" : label;
  row.append(lab);
  for (const [suffix, unit] of [
    ["", "%"],
    ["Grams", "g"],
  ]) {
    const wrap = document.createElement("div");
    wrap.className = "unit-input";
    const input = document.createElement("input");
    Object.assign(input, {
      id: key + suffix,
      type: "number",
      min: "0",
      step: "any",
      inputMode: "decimal",
    });
    input.setAttribute(
      "aria-label",
      `${label} ${suffix ? "grams" : "percent"}`,
    );
    const symbol = document.createElement("span");
    symbol.textContent = unit;
    symbol.setAttribute("aria-hidden", "true");
    wrap.append(input, symbol);
    row.append(wrap);
  }
  $(
    ["water", "salt", "leaven"].includes(key) ? "ingredients" : "extras",
  ).append(row);
  $(`${key}Grams`).addEventListener("input", () => {
    recipe[key] = (100 * $(`${key}Grams`).valueAsNumber) / recipe.flour;
    $(key).value = Number.isFinite(recipe[key]) ? recipe[key] : "";
    status("");
    render(`${key}Grams`);
  });
}
function methodOptions(select, selected) {
  select.replaceChildren(new Option("No saved method", ""));
  for (const r of methods) select.add(new Option(r.method.name, r.id));
  if (selected) {
    const latest = methods.find((r) => r.id === selected.id);
    if (latest && same(methodSnapshot(latest), selected))
      select.value = selected.id;
    else {
      select.add(
        new Option(`${selected.name} (recipe’s saved version)`, "snapshot"),
      );
      select.value = "snapshot";
    }
  }
}

function previewRecipeSteps(preview, method) {
  const steps = recipeSteps({ ...recipe, method });
  methodPreview(preview, steps.length ? { steps } : null);
  return steps;
}
function renderMethodPreview() {
  const steps = previewRecipeSteps($("methodPreview"), recipe.method);
  $("methodInfo").textContent = steps.length
    ? `${steps.length} ${steps.length === 1 ? "step" : "steps"}${recipe.levain ? " including the levain build" : ` · ${duration(steps.reduce((n, step) => n + step.restMinutes, 0))} planned rest`}.`
    : "No steps selected. Choose a method or create one on the Methods page.";
}

function planLevainTime() {
  const output = $("levainBuildAt"), input = $("levainUseAt");
  output.textContent = "";
  if (!input.value || !valid || !recipe.levain) return;
  if (!recipe.levain.restMinutes) {
    output.textContent = "Enter a planned lead time to see when to build.";
    return;
  }
  const useAt = new Date(input.value);
  if (useAt.getTime() - useAt.getTimezoneOffset() * 60000 !== input.valueAsNumber) {
    output.textContent = "Choose a time that exists in your local time zone.";
    return;
  }
  const buildAt = new Date(useAt.getTime() - recipe.levain.restMinutes * 60000);
  output.textContent = `Build on ${buildAt.toLocaleString("en-GB", {
    weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
  })}.`;
}

function renderLevain(build) {
  $("levainWeights").hidden = !build;
  $("levainSummary").textContent = build ? ` · ${build.ratio} · ${g(build.grams)}` : "";
  if (build) {
    $("buildSeed").textContent = g(build.seed);
    $("buildFlour").textContent = g(build.flour);
    $("buildWater").textContent = g(build.water);
    $("buildYield").textContent = `${g(build.grams)} · ${fmt(build.hydration)}% hydration`;
    recipe.starterHydration = build.hydration;
    $("starterHydration").value = Number(build.hydration.toFixed(3));
  }
  planLevainTime();
}

function fillLevain() {
  const levain = recipe.levain;
  $("buildLevain").checked = !!levain;
  $("levainFields").hidden = !levain;
  $("leavenLabel").textContent = levain ? "Ripe levain" : "Starter / leaven";
  $("leaven").setAttribute("aria-label", levain ? "Ripe levain percent of added flour" : "Sourdough starter / leaven percent");
  $("leavenGrams").setAttribute("aria-label", levain ? "Ripe levain grams" : "Sourdough starter / leaven grams");
  $("starterHydration").disabled = !!levain;
  $("starterHydrationLabel").textContent = levain ? "Ripe levain hydration (%)" : "Starter hydration (%)";
  $("starterHydrationHint").textContent = levain
    ? "Calculated from the build ratio and seed starter hydration."
    : "100% means equal flour and water weights. At 50%, flour weighs twice as much as water.";
  for (const [id, key] of Object.entries(levainFields))
    $(id).value = key === "restMinutes" ? (levain?.restMinutes || 0) / 60 || "" : levain?.[key] ?? "";
}

$("buildLevain").addEventListener("change", () => {
  if ($("buildLevain").checked) {
    const seedHydration = Number.isFinite(recipe.starterHydration) ? recipe.starterHydration : 100;
    recipe.levain = { starterParts: 1, flourParts: 5, waterParts: seedHydration / 20, seedHydration, restMinutes: 0, notes: "" };
  } else {
    delete recipe.levain;
    $("levainUseAt").value = "";
  }
  fillLevain();
  status("");
  render();
});
for (const [id, key] of Object.entries(levainFields))
  $(id).addEventListener("input", () => {
    const field = $(id);
    recipe.levain[key] = key === "notes" ? field.value
      : key === "restMinutes" ? (field.value === "" && !field.validity.badInput ? 0 : Math.round(field.valueAsNumber * 60))
      : field.valueAsNumber;
    status("");
    render();
  });
$("levainUseAt").addEventListener("input", planLevainTime);

function renderFormula(c) {
  $("waterTotalPercent").textContent = `${fmt(c.hydration)}%`;
  $("saltTotalGrams").textContent = g(c.grams.salt);
  $("prefermented").textContent = `${g(c.starterFlour)} · ${fmt(c.prefermented)}%`;
  $("starterSplit").textContent = `${g(recipe.flour)} flour and ${g(c.grams.water)} water go into the mix, plus ${g(c.starterFlour)} flour and ${g(c.starterWater)} water in the starter or levain.`;
  const rows = Object.entries(c.grams).filter(([key, weight]) => !["water", "salt", "leaven"].includes(key) && weight > 0);
  $("totalFormulaExtras").replaceChildren(...rows.map(([key, weight]) => {
    const row = document.createElement("tr"), name = document.createElement("th");
    name.scope = "row";
    name.textContent = ingredients[key];
    row.append(name);
    row.insertCell().textContent = g(weight);
    row.insertCell().textContent = `${fmt(100 * weight / c.totalFlour)}%`;
    return row;
  }));
}
function fill() {
  for (const key of Object.keys(defaults()))
    if ($(key)) $(key).value = recipe[key];
  methodOptions($("methodSelect"), recipe.method);
  fillLevain();
  $("levainDetails").open ||= !!recipe.levain;
  $("extraDetails").open = Object.keys(ingredients).some(
    (k) => !["water", "salt", "leaven"].includes(k) && recipe[k] > 0,
  );
  render();
}
function render(active) {
  try {
    const c = calculate(recipe);
    valid = true;
    $("validation").hidden = true;
    for (const [k, v] of Object.entries(c.grams)) {
      if (active !== `${k}Grams`) $(`${k}Grams`).value = Number(v.toFixed(3));
      $(k).closest(".ingredient").dataset.used = String(v > 0);
    }
    renderLevain(c.levain);
    renderFormula(c);
    renderMethodPreview();
    $("printNotes").textContent = recipe.notes;
    for (const k of [
      "hydration",
      "saltTotal",
      "liquidHydration",
    ])
      $(k).textContent = fmt(c[k]) + (k === "hydration" ? "" : "%");
    for (const k of ["dough", "totalFlour", "totalWater", "portion"])
      $(k).textContent = g(c[k]) + (k === "portion" ? " each" : "");
    $("mobileHydration").textContent = fmt(c.hydration) + "%";
    $("mobileDough").textContent = g(c.dough);
    $("blend").textContent =
      `Added flour: ${g((recipe.flour * (100 - recipe.wholeWheat - recipe.rye)) / 100)} white · ${g((recipe.flour * recipe.wholeWheat) / 100)} whole wheat · ${g((recipe.flour * recipe.rye) / 100)} rye.`;
    $("flourSummary").textContent = $("blend").textContent;
    $("liquidRow").hidden = !recipe.milk;
    const count = Object.keys(ingredients).filter(
      (k) => !["water", "salt", "leaven"].includes(k) && recipe[k] > 0,
    ).length;
    $("extraCount").textContent = count ? `(${count} used)` : "";
    const query = savedId
      ? new URLSearchParams({ recipeId: savedId })
      : new URLSearchParams({ draft: "1" });
    history.replaceState(null, "", `?${query}`);
  } catch (e) {
    valid = false;
    $("validation").hidden = false;
    $("validation").textContent = e.message;
    for (const k of [
      "hydration",
      "dough",
      "totalFlour",
      "totalWater",
      "portion",
      "saltTotal",
      "liquidHydration",
      "mobileHydration",
      "mobileDough",
      "prefermented",
      "waterTotalPercent",
      "saltTotalGrams",
    ])
      $(k).textContent = "—";
    $("starterSplit").textContent = "";
    $("totalFormulaExtras").replaceChildren();
    renderLevain(null);
    $("blend").textContent = "";
    $("flourSummary").textContent = "";
  }
  savedState();
  if (ready && valid)
    try {
      sessionStorage.setItem(
        "bread-draft",
        JSON.stringify({
          recipe,
          savedId,
          dirty,
          baseline: draftBaseline,
          mealieEnabled: $("saveMealie").checked,
        }),
      );
    } catch {}
}
for (const key of Object.keys(defaults()))
  if ($(key))
    $(key).addEventListener("input", () => {
      recipe[key] =
        typeof defaults()[key] === "number"
          ? $(key).valueAsNumber
          : $(key).value;
      status("");
      render(key);
    });
$("saveMealie").addEventListener("change", () => render());
async function refreshSync() {
  const id = savedId, request = ++syncRequest;
  if (!mealie || !id) return;
  let result;
  try {
    result = await api(`/api/mealie/status?id=${encodeURIComponent(id)}`);
  } catch {
    result = { link: "unavailable" };
  }
  if (savedId !== id || request !== syncRequest) return;
  syncState = result;
  const option = $("saved").selectedOptions[0];
  const record = current();
  if (option?.value === id && record)
    option.textContent = record.recipe.name + (result.link === "missing" ? " · missing in Mealie" : "");
  savedState();
}
function renderSavedOptions() {
  $("saved").replaceChildren(new Option("Choose a saved recipe…", ""));
  records
    .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))
    .forEach((r) => $("saved").add(new Option(r.recipe.name, r.id)));
  $("saved").value = savedId ?? "";
}
async function refresh() {
  records = await api("/api/recipes");
  renderSavedOptions();
}
async function refreshMethods() {
  methods = await api("/api/methods");
  methods.sort((a, b) => a.method.name.localeCompare(b.method.name));
  methodOptions($("methodSelect"), recipe.method);
}
async function refreshBlends(selected = "") {
  blends = await api("/api/blends");
  $("blendSelect").replaceChildren(new Option("Choose a blend…", ""));
  blends.sort((a, b) => a.blend.name.localeCompare(b.blend.name))
    .forEach(r => $("blendSelect").add(new Option(r.blend.name, r.id)));
  $("blendSelect").value = selected;
}
$("blendSelect").addEventListener("change", () => {
  const record = blends.find(r => r.id === $("blendSelect").value);
  $("blendName").value = record?.blend.name ?? "";
});
action("applyBlend", () => {
  const record = blends.find(r => r.id === $("blendSelect").value);
  if (!record) throw Error("Choose a saved flour blend first.");
  recipe = applyBlend(recipe, record.blend);
  fill();
  status("Flour blend applied. Save the recipe to keep these percentages.");
});
let savingBlend = false;
async function saveBlend(update) {
  if (savingBlend) return;
  const id = update ? $("blendSelect").value : null;
  if (update && !blends.some(r => r.id === id)) throw Error("Choose a saved flour blend first.");
  const blend = validateBlend({ name: $("blendName").value, wholeWheat: recipe.wholeWheat, rye: recipe.rye });
  if (blends.some(r => r.id !== id && r.blend.name.toLocaleLowerCase() === blend.name.toLocaleLowerCase()))
    throw Error("Use a different blend name or update the selected blend.");
  savingBlend = true;
  $("saveBlend").disabled = $("updateBlend").disabled = true;
  try {
    const record = await post("/api/blends", { ...(id ? { id } : {}), blend });
    await refreshBlends(record.id);
    status("Flour blend saved. Existing recipes and bakes keep their percentages.");
  } finally {
    savingBlend = false;
    $("saveBlend").disabled = $("updateBlend").disabled = false;
  }
}
action("saveBlend", () => saveBlend(false));
action("updateBlend", () => saveBlend(true));
function chooseMethodForMealie() {
  methodOptions($("exportMethod"), recipe.method);
  previewRecipeSteps($("exportPreview"), recipe.method);
  $("methodDialog").returnValue = "cancel";
  $("methodDialog").showModal();
  return new Promise((resolve) => {
    $("methodDialog").addEventListener(
      "close",
      () => {
        if ($("methodDialog").returnValue !== "save") return resolve(false);
        const selected = methods.find((r) => r.id === $("exportMethod").value);
        if (selected) recipe.method = methodSnapshot(selected);
        else if (!$("exportMethod").value) recipe.method = null;
        methodOptions($("methodSelect"), recipe.method);
        renderMethodPreview();
        resolve(true);
      },
      { once: true },
    );
  });
}
$("exportMethod").addEventListener("change", () => {
  const selected = methods.find((r) => r.id === $("exportMethod").value);
  previewRecipeSteps(
    $("exportPreview"),
    selected
      ? methodSnapshot(selected)
      : $("exportMethod").value
        ? recipe.method
        : null,
  );
});
async function save() {
  if (busy) return;
  busy = true;
  savedState();
  let localSaved = false, includeMealie = false;
  try {
    validate(recipe);
    includeMealie = mealie && $("saveMealie").checked;
    if (includeMealie) {
      await refreshMethods();
      if (!(await chooseMethodForMealie())) return;
    }
    const snapshot = validate(recipe);
    const record = await post("/api/recipes", {
      id: savedId ?? undefined, recipe: snapshot, mealieEnabled: includeMealie,
    });
    savedId = record.id;
    localSaved = true;
    if (includeMealie) await post("/api/mealie", { id: savedId });
    await refresh();
    render();
    status(dirty
      ? "Saved the previous values. Your latest edits are not saved yet."
      : includeMealie ? "Saved here and in Mealie." : "Saved in this calculator.");
  } catch (e) {
    const refreshed = await refresh().then(() => true, () => false);
    if (refreshed && savedId && !current()) {
      savedId = null;
      syncState = null;
      draftBaseline = null;
      $("saveMealie").checked = false;
      status("This recipe was removed from Bread Bench. Your changes are open as a draft.", true);
    } else {
      status(`${localSaved && includeMealie ? "Saved here. Mealie could not be updated: " : ""}${e.message}`, true);
    }
  } finally {
    busy = false;
    render();
    refreshSync();
  }
}
function action(id, fn) {
  $(id).addEventListener("click", async () => {
    try {
      await fn();
    } catch (e) {
      status(e.message, true);
    }
  });
}
action("save", save);
action("quickSave", save);
for (const id of ["startBake", "quickBake"])
  $(id).addEventListener("click", (event) => {
    if (!savedId || dirty || busy) {
      event.preventDefault();
      status("Save this recipe before starting a bake.", true);
    }
  });
function resetRecipe() {
  $("levainUseAt").value = "";
  recipe = { ...defaults(), name: "New bread recipe" };
  draftBaseline = structuredClone(recipe);
  savedId = null;
  syncState = null;
  $("saveMealie").checked = mealie;
  fill();
  $("saved").value = "";
}
action("reset", () => {
  if (!guard(dirty)) return;
  resetRecipe();
  status("New recipe.");
});
const deleteDialog = $("deleteDialog");
const confirmDelete = $("confirmDelete");
const deleteMealie = $("deleteMealie");
action("deleteRecipe", () => {
  const record = current();
  if (!record || busy) return;
  $("deleteName").textContent = record.recipe.name;
  $("discardDeleteEdits").hidden = !dirty;
  $("deleteMealieOption").hidden = !mealie || !record.mealieRecipeId;
  deleteMealie.checked = false;
  confirmDelete.textContent = "Delete from Bread Bench";
  $("deleteStatus").textContent = "";
  deleteDialog.showModal();
});
deleteMealie.addEventListener("change", () => {
  confirmDelete.textContent = deleteMealie.checked ? "Delete both copies" : "Delete from Bread Bench";
});
deleteDialog.addEventListener("cancel", (event) => {
  if (confirmDelete.disabled) event.preventDefault();
});
confirmDelete.addEventListener("click", async () => {
  const record = current();
  if (!record || confirmDelete.disabled) return;
  const query = new URLSearchParams({ updatedAt: record.updatedAt ?? "" });
  const includeMealie = deleteMealie.checked;
  if (includeMealie) query.set("mealieId", record.mealieRecipeId);
  confirmDelete.disabled = $("cancelDelete").disabled = deleteMealie.disabled = true;
  $("deleteStatus").textContent = "Deleting recipe…";
  try {
    const result = await api(`/api/recipes/${encodeURIComponent(record.id)}?${query}`, { method: "DELETE" });
    records = records.filter((r) => r.id !== record.id);
    resetRecipe();
    renderSavedOptions();
    deleteDialog.close();
    $("saved").focus();
    status(result.mealie === "removed" ? "Recipe deleted from Bread Bench and Mealie."
      : result.mealie === "missing" ? "Recipe deleted from Bread Bench. The linked copy was already missing in Mealie."
      : result.alreadyDeleted && includeMealie ? "Recipe was already removed from Bread Bench. Check Mealie for its copy."
      : "Recipe deleted from Bread Bench.");
  } catch (e) {
    $("deleteStatus").textContent = e.message;
  } finally {
    confirmDelete.disabled = $("cancelDelete").disabled = deleteMealie.disabled = false;
    if (deleteDialog.open) confirmDelete.focus();
  }
});
action("duplicate", () => {
  validate(recipe);
  recipe = validate({ ...recipe, name: `${recipe.name.slice(0, 110)} (copy)` });
  draftBaseline = null;
  savedId = null;
  $("saveMealie").checked = mealie;
  fill();
  $("saved").value = "";
  status("New copy. Change its name or quantities, then save.");
  $("name").focus();
});
$("saved").addEventListener("change", () => {
  const id = $("saved").value,
    r = records.find((r) => r.id === id);
  if (!r) {
    $("saved").value = savedId ?? "";
    return;
  }
  if (!guard(dirty)) {
    $("saved").value = savedId ?? "";
    return;
  }
  $("levainUseAt").value = "";
  recipe = validate(r.recipe);
  savedId = id;
  syncState = null;
  $("saveMealie").checked = r.mealieEnabled ?? !!r.mealieExportedAt;
  fill();
  status("Recipe opened.");
  refreshSync();
});
$("methodSelect").addEventListener("change", () => {
  const r = methods.find((r) => r.id === $("methodSelect").value);
  recipe.method = r
    ? methodSnapshot(r)
    : $("methodSelect").value === "snapshot"
      ? recipe.method
      : null;
  render();
});
action("scale", () => {
  recipe = scale(recipe, $("target").valueAsNumber);
  fill();
  status("Batch scaled. Save to keep the new quantities.");
});
action("setPrefermented", () => {
  recipe = setPrefermentedFlour(recipe, $("targetPrefermented").valueAsNumber);
  fill();
  status("Levain adjusted. Total flour, water and dough weight are unchanged.");
});
action("setHydration", () => {
  const c = calculate(recipe),
    t = $("targetHydration").valueAsNumber,
    w = (((t * c.totalFlour) / 100 - c.starterWater) / recipe.flour) * 100;
  if (!Number.isFinite(t) || t < 0 || w < 0)
    throw Error("That target is below the water already in your starter.");
  recipe = validate({ ...recipe, water: w });
  fill();
  status("Water adjusted. Save to keep the change.");
});
for (const [id, delta] of [
  ["less", -250],
  ["more", 250],
])
  action(id, () => {
    recipe = validate({
      ...recipe,
      flour: Math.max(0.1, recipe.flour + delta),
    });
    fill();
  });
action("share", async () => {
  validate(recipe);
  const link =
    savedId && !dirty
      ? `${location.origin}/?recipeId=${savedId}`
      : `${location.origin}/?${toQuery(recipe)}`;
  if (link.length > 6000)
    throw Error(
      "This draft is too long for a link. Save it first or download its recipe file.",
    );
  await navigator.clipboard.writeText(link);
  status("Recipe link copied.");
});
action("export", () => {
  download("bread-recipe.json", {
    breadBench: validate(recipe),
    ...schemaRecipe(recipe),
  });
  status("Recipe downloaded.");
});
action("archive", async () => {
  download("bread-backup.json", await api("/api/archive"));
  status("Recipes, methods, flour blends and bake logs downloaded.");
});
action("print", () => window.print());
$("import").addEventListener("change", async () => {
  try {
    const file = $("import").files[0];
    if (!file) return;
    if (file.size > 524288) throw Error("File is too large (maximum 512 KB).");
    const json = JSON.parse(await file.text());
    if (!json?.breadBench && !Object.hasOwn(json ?? {}, "flour"))
      throw Error("Choose a recipe file downloaded from this calculator.");
    const next = validate(json.breadBench ?? json);
    if (!guard(dirty)) return;
    recipe = next;
    draftBaseline = null;
    savedId = null;
    fill();
    status("Recipe imported. Save to keep it.");
  } catch (e) {
    status(e.message, true);
  } finally {
    $("import").value = "";
  }
});
let internalNavigation = false;
$("logBake").addEventListener("click", (event) => {
  if (!savedId || dirty) {
    event.preventDefault();
    status("Save this recipe before recording a bake.", true);
  }
});
document.addEventListener("click", (event) => {
  const link = event.target.closest("a");
  if (
    link &&
    !event.defaultPrevented &&
    link.target !== "_blank" &&
    new URL(link.href).origin === location.origin &&
    ready &&
    valid
  ) {
    render();
    internalNavigation = true;
  }
});
guardUnload(() => ready && dirty && !internalNavigation);
fill();
Promise.all([refresh(), refreshMethods(), api("/api/config"), refreshBlends()])
  .then(async ([, , c]) => {
    mealie = c.mealie;
    ready = true;
    const explicit = records.find((r) => r.id === requestedId),
      matches = records.filter((r) => same(validateSafe(r.recipe), recipe)),
      record = requestedId ? explicit : (matches.length === 1 ? matches[0] : null);
    if (record) {
      savedId = record.id;
      if (!formulaLink) recipe = validate(record.recipe);
      $("saved").value = savedId;
      $("saveMealie").checked =
        record.mealieEnabled ?? !!record.mealieExportedAt;
    } else {
      $("saveMealie").checked = mealie && !requestedId;
      if (requestedId) status("This saved recipe could not be found.", true);
    }
    if (
      !formulaLink &&
      restoredDraft &&
      ((!requestedId &&
        (initialQuery.has("draft") ||
          !initialQuery.size ||
          restoredDraft.dirty)) ||
        (restoredDraft.savedId === requestedId && restoredDraft.dirty))
    ) {
      const saved = records.find((r) => r.id === restoredDraft.savedId);
      savedId = saved?.id ?? null;
      recipe =
        saved && !restoredDraft.dirty
          ? validate(saved.recipe)
          : restoredDraft.recipe;
      draftBaseline = restoredDraft.baseline ?? null;
      $("saveMealie").checked = restoredDraft.savedId && !saved
        ? false : restoredDraft.mealieEnabled ?? mealie;
      if (restoredDraft.dirty)
        status(
          "Unsaved draft restored in this tab. Save to keep it on the server.",
        );
    }
    fill();
    $("saved").value = savedId ?? "";
    refreshSync();
    if (!mealie)
      $("mealieHint").textContent =
        "Mealie is unavailable. You can still save and edit recipes here.";
    render();
  })
  .catch((e) => {
    ready = false;
    status(`Could not load saved recipes, methods or flour blends: ${e.message}`, true);
    savedState();
  });
window.addEventListener("focus", () => {
  if (ready && !busy) {
    refreshMethods().catch(() => {});
    if (!deleteDialog.open) refreshSync();
  }
});

let printDetails = [];
window.addEventListener("beforeprint", () => {
  printDetails = [...document.querySelectorAll(".recipe details, #totalFormula")].map((d) => [
    d,
    d.open,
  ]);
  for (const [d] of printDetails) d.open = true;
});
window.addEventListener("afterprint", () => {
  for (const [d, open] of printDetails) d.open = open;
});
