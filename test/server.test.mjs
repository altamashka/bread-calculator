import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import http from "node:http";
import { defaults, schemaRecipe } from "../public/math.mjs";
import { newBakeSession } from "../public/bake-mode-model.mjs";
process.env.DATA_DIR = await mkdtemp(`${tmpdir()}/bread-test-`);
const { createServer } = await import("../server.mjs");
test("HTTP persistence, method snapshots and Mealie create/update/retry avoid duplicates", async (t) => {
  const server = createServer();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const remote = new Map();
  const libraries = { foods: new Map(), units: new Map() };
  const gram = { id: randomUUID(), name: "gram", fraction: false, abbreviation: "g" };
  libraries.units.set(gram.id, gram);
  const breadCategory = { id: randomUUID(), name: "Bread", slug: "bread" },
    otherCategory = { id: randomUUID(), name: "Baking", slug: "baking" };
  let categoryAvailable = true;
  let creates = 0,
    patches = 0,
    failPatch = false;
  let lookupError, deleteError, pausedDelete;
  const remoteDeletes = [];
  const mock = http.createServer(async (req, res) => {
    assert.equal(req.headers.authorization, "Bearer test-token");
    let body = "";
    for await (const c of req) body += c;
    const value = body ? JSON.parse(body) : null,
      url = new URL(req.url, "http://localhost");
    const send = (status, data) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };
    if (["/api/foods", "/api/units"].includes(url.pathname)) {
      const library = libraries[url.pathname.slice(5)];
      if (req.method === "GET") return send(200, { items: [...library.values()], total: library.size });
      if (req.method === "POST") {
        const item = { ...value, id: randomUUID() };
        library.set(item.id, item);
        return send(201, item);
      }
    }
    if (url.pathname === "/api/organizers/categories/slug/bread")
      return send(
        categoryAvailable ? 200 : 404,
        // Installed organizer GET includes groupId: null. Echoing it in PATCH
        // clears the existing category's non-null group FK and fails integrity.
        categoryAvailable ? { ...breadCategory, groupId: null, recipes: [] } : {},
      );
    if (url.pathname === "/api/recipes" && req.method === "GET") {
      const byId = url.searchParams.get("queryFilter")?.match(/^id = "(.*)"$/)?.[1];
      const items = [...remote.values()].filter((r) => !byId || r.id === byId);
      return send(200, {
        items: items.map(({ id, slug, name }) => ({ id, slug, name })),
        total: items.length,
      });
    }
    if (
      url.pathname === "/api/recipes/create/html-or-json" &&
      req.method === "POST"
    ) {
      creates++;
      const j = JSON.parse(value.data),
        slug = "test-loaf-" + creates;
      remote.set(slug, {
        id: randomUUID(),
        slug,
        name: j.name,
        recipeIngredient: j.recipeIngredient.map((note) => ({ note })),
        recipeInstructions: [],
        extras: { keep: "untouched" },
        recipeCategory: [otherCategory],
      });
      return send(201, slug);
    }
    const key = decodeURIComponent(url.pathname.split("/").at(-1));
    const r = remote.get(key) ?? [...remote.values()].find((recipe) => recipe.id === key);
    if (req.method === "GET" && lookupError) return send(lookupError, {});
    if (!r) return send(404, {});
    if (req.method === "GET") return send(200, r);
    if (req.method === "DELETE") {
      assert.equal(key, r.id);
      remoteDeletes.push(key);
      if (deleteError) return send(deleteError, {});
      if (pausedDelete) {
        pausedDelete.arrived.resolve();
        await pausedDelete.release.promise;
      }
      remote.delete(r.slug);
      return send(200, r);
    }
    if (req.method === "PATCH") {
      patches++;
      if (Object.values(value.extras ?? {}).some((v) => typeof v !== "string"))
        return send(500, { error: "Mealie extras values must be text" });
      // Installed Mealie 3.10.2 drops unset defaults on PATCH; its ORM then
      // requires ingredient_references even though OpenAPI defaults it to [].
      if (
        value.recipeInstructions.some(
          (step) => !Array.isArray(step.ingredientReferences),
        )
      )
        return send(500, {
          error: "RecipeInstruction requires ingredient_references",
        });
      if (value.recipeCategory.some((category) => category.groupId === null))
        return send(400, { detail: { message: "Recipe already exists" } });
      if (value.recipeIngredient.some((i) =>
        !(i.quantity > 0) || !libraries.units.has(i.unit?.id) || !libraries.foods.has(i.food?.id)))
        return send(422, { detail: "Structured gram and food references required" });
      if (failPatch) {
        failPatch = false;
        return send(500, {});
      }
      Object.assign(r, value);
      return send(200, r);
    }
    return send(405, {});
  });
  await new Promise((r) => mock.listen(0, "127.0.0.1", r));
  t.after(async () => {
    await Promise.all([
      new Promise((r) => server.close(r)),
      new Promise((r) => mock.close(r)),
    ]);
    await rm(process.env.DATA_DIR, { recursive: true });
    delete process.env.MEALIE_URL;
    delete process.env.MEALIE_TOKEN;
  });
  const post = (path, value, headers = {}) =>
      fetch(base + path, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(value),
      }),
    get = async (path) => (await fetch(base + path)).json();
  const timingModule = await fetch(base + "/bake-timing-model.mjs");
  assert.equal(timingModule.status, 200);
  assert.equal(timingModule.headers.get("content-type"), "text/javascript");
  assert.match(await timingModule.text(), /export function restDeadline/);
  for (const path of ["/", "/methods", "/bakes", "/bake", "/bake-mode.mjs", "/bake-mode-model.mjs", "/drafts.mjs", "/healthz"])
    assert.equal((await fetch(base + path)).status, 200);
  assert.equal(
    (await post("/api/recipes", { recipe: { flour: 0 } })).status,
    400,
  );
  assert.equal(
    (
      await post(
        "/api/recipes",
        { recipe: {} },
        { Origin: "https://evil.example" },
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await post("/api/methods", {
        id: "../../bad",
        method: {
          name: "x",
          steps: [{ title: "x", instructions: "", restMinutes: 0 }],
        },
      })
    ).status,
    400,
  );
  const method = await (
    await post("/api/methods", {
      method: {
        name: "Fold test",
        steps: [
          {
            title: "Autolyse",
            instructions: "Mix flour and water.",
            restMinutes: 30,
          },
          { title: "Fold", instructions: "Stretch and fold.", restMinutes: 20 },
        ],
      },
    })
  ).json();
  const snapshot = {
    id: method.id,
    savedAt: method.updatedAt,
    ...method.method,
  };
  const saved = await (
    await post("/api/recipes", {
      recipe: {
        name: "Test loaf", method: snapshot,
        wholeWheat: 20, rye: 10, starterHydration: 50,
      },
      mealieEnabled: true,
    })
  ).json();
  assert.ok(saved.id);
  assert.equal((await fetch(base + "/api/mealie/status?id=invalid")).status, 400);
  assert.equal((await fetch(base + "/api/mealie/status?id=" + randomUUID())).status, 404);
  assert.equal((await get("/api/mealie/status?id=" + saved.id)).synced, false);
  assert.equal((await post("/api/mealie", { id: saved.id })).status, 503);
  process.env.MEALIE_URL = `http://127.0.0.1:${mock.address().port}`;
  process.env.MEALIE_TOKEN = "test-token";
  assert.equal((await post("/api/mealie", { id: saved.id })).status, 200);
  assert.equal(creates, 1);
  const linked = (await get("/api/recipes"))[0];
  assert.ok(linked.mealieSlug);
  assert.equal((await get("/api/mealie/status?id=" + saved.id)).synced, true);
  assert.equal(linked.mealieRecipeId, [...remote.values()][0].id);
  assert.equal([...remote.values()][0].recipeInstructions[0].title, "Autolyse");
  assert.deepEqual(
    [...remote.values()][0].recipeInstructions[0].ingredientReferences,
    [],
  );
  assert.match(
    [...remote.values()][0].recipeInstructions[0].text,
    /30 minutes/,
  );
  assert.equal([...remote.values()][0].extras.keep, "untouched");
  assert.deepEqual([...remote.values()][0].recipeCategory, [
    otherCategory, breadCategory,
  ]);
  const flourNotes = [...remote.values()][0].recipeIngredient.map((i) => i.originalText);
  for (const note of [
    "700 g white flour", "200 g whole wheat flour", "100 g rye flour",
  ])
    assert.ok(flourNotes.includes(note));
  const metadata = JSON.parse([...remote.values()][0].extras.breadCalculator);
  assert.equal(metadata.recipeId, saved.id);
  assert.deepEqual(metadata.formula, saved.recipe);
  assert.equal((await post("/api/mealie", { id: saved.id })).status, 200);
  assert.equal(creates, 1);
  assert.equal(patches, 1);
  assert.equal(libraries.units.size, 1);
  const waterRow = [...remote.values()][0].recipeIngredient.find((i) => i.food.name === "Water");
  assert.equal(waterRow.quantity, 750);
  assert.equal(waterRow.note, "");
  assert.equal(waterRow.unit.id, gram.id);
  const starterRow = [...remote.values()][0].recipeIngredient.find((i) => i.food.name.includes("starter"));
  assert.equal(starterRow.note, "(50% hydration)");
  assert.equal(starterRow.quantity, 200);
  const foodsBefore = libraries.foods.size;
  // A previously synced formula still regains Bread if removed in Mealie.
  [...remote.values()][0].recipeCategory = [otherCategory];
  assert.equal((await post("/api/mealie", { id: saved.id })).status, 200);
  assert.equal(patches, 2);
  assert.deepEqual([...remote.values()][0].recipeCategory, [
    otherCategory, breadCategory,
  ]);
  const changed = { ...saved.recipe, water: 70 };
  await post("/api/recipes", {
    id: saved.id,
    recipe: changed,
    mealieEnabled: true,
  });
  const unsynced = await get("/api/mealie/status?id=" + saved.id);
  assert.equal(unsynced.synced, false);
  assert.ok(unsynced.exportedAt);
  assert.equal((await post("/api/mealie", { id: saved.id })).status, 200);
  assert.equal(creates, 1);
  assert.equal(patches, 3);
  assert.equal(libraries.foods.size, foodsBefore);
  assert.ok(
    [...remote.values()][0].recipeIngredient.some(
      (i) => i.originalText === "700 g Water",
    ),
  );
  await post("/api/methods", {
    id: method.id,
    method: {
      ...method.method,
      steps: [{ title: "Changed method", instructions: "", restMinutes: 1 }],
    },
  });
  const frozen = (await get("/api/recipes"))[0].recipe;
  assert.equal(frozen.method.steps[0].title, "Autolyse");
  const bake = await (
    await post("/api/bakes", {
      bake: { date: "2026-10-15", recipe: frozen, rating: 4, roomTempC: 21 },
    })
  ).json();
  assert.equal(bake.bake.recipe.method.steps[0].title, "Autolyse");
  assert.equal((await get("/api/archive")).bakes.length, 1);
  const duplicate = await (
    await post("/api/recipes", { recipe: changed })
  ).json();
  assert.equal((await post("/api/mealie", { id: duplicate.id })).status, 400);
  assert.equal(creates, 1);
  // A successful create followed by a failed update is linked before failure; retry updates, never creates twice.
  const retry = await (
    await post("/api/recipes", { recipe: { name: "Retry loaf" } })
  ).json();
  failPatch = true;
  const failedSync = await post("/api/mealie", { id: retry.id });
  assert.equal(failedSync.status, 502);
  assert.deepEqual(await failedSync.json(), {
    error: "Mealie returned HTTP 500. Your calculator copy is saved.",
  });
  assert.equal(creates, 2);
  assert.equal((await post("/api/mealie", { id: retry.id })).status, 200);
  assert.equal(creates, 2);
  // Legacy exported records resolve their existing copy by the original name AND exact weighed ingredients.
  const legacyId = randomUUID(),
    legacyRecipe = { ...defaults(), name: "Legacy loaf" },
    j = schemaRecipe(legacyRecipe);
  remote.set("legacy", {
    id: randomUUID(),
    slug: "legacy",
    name: j.name,
    recipeIngredient: j.recipeIngredient.map((note) => ({ note })),
    recipeInstructions: [],
    extras: {},
  });
  await writeFile(
    `${process.env.DATA_DIR}/${legacyId}.json`,
    JSON.stringify({
      id: legacyId,
      recipe: legacyRecipe,
      mealieExportedAt: "2026-10-15T00:00:00Z",
    }),
  );
  await post("/api/recipes", {
    id: legacyId,
    recipe: { ...legacyRecipe, water: 72 },
  });
  assert.equal((await post("/api/mealie", { id: legacyId })).status, 200);
  assert.equal(creates, 2);
  assert.equal(
    JSON.parse(
      await readFile(`${process.env.DATA_DIR}/${legacyId}.json`, "utf8"),
    ).mealieSlug,
    "legacy",
  );
  assert.ok(
    remote.get("legacy").recipeIngredient.some((i) => i.originalText === "720 g Water"),
  );
  assert.deepEqual(remote.get("legacy").recipeCategory, [breadCategory]);
  const wholegrain = await (
    await post("/api/recipes", {
      recipe: { name: "Wholegrain test", flour: 500, wholeWheat: 80, rye: 20 },
    })
  ).json();
  assert.equal((await post("/api/mealie", { id: wholegrain.id })).status, 200);
  const notes = [...remote.values()].at(-1).recipeIngredient.map((i) => i.originalText);
  assert.ok(notes.includes("400 g whole wheat flour"));
  assert.ok(notes.includes("100 g rye flour"));
  assert.ok(!notes.some((note) => note.includes("white flour")));
  categoryAvailable = false;
  const missingCategory = await (
    await post("/api/recipes", { recipe: { name: "Missing category test" } })
  ).json();
  const beforeCreates = creates;
  const blocked = await post("/api/mealie", { id: missingCategory.id });
  assert.equal(blocked.status, 400);
  assert.match((await blocked.json()).error, /Create the "Bread" category/);
  assert.equal(creates, beforeCreates);
  assert.ok((await get("/api/recipes")).some((r) => r.id === missingCategory.id));

  await t.test("recipe cleanup preserves baking history and deletes only confirmed copies", async () => {
    const list = () => get("/api/recipes");
    const linkStatus = (id) => get("/api/mealie/status?id=" + id);
    const remove = (record, mealieId, headers) => {
      const query = new URLSearchParams({ updatedAt: record.updatedAt ?? "" });
      if (mealieId !== undefined) query.set("mealieId", mealieId);
      return fetch(`${base}/api/recipes/${record.id}?${query}`, { method: "DELETE", headers });
    };
    const recipes = await list();
    const [active, localOnly, missing] = [saved.id, retry.id, wholegrain.id]
      .map((id) => recipes.find((r) => r.id === id));
    const started = await (await post("/api/bake-sessions", { session: newBakeSession(active) })).json();
    assert.ok(started.id);

    assert.equal((await remove(active, active.mealieRecipeId, { Origin: "https://other.invalid" })).status, 403);
    assert.equal((await remove({ ...active, id: "invalid" })).status, 400);
    assert.equal((await remove({ ...active, updatedAt: "older" }, active.mealieRecipeId)).status, 409);
    assert.equal((await remove(active, localOnly.mealieRecipeId)).status, 409);
    assert.deepEqual(remoteDeletes, []);

    const renamed = remote.get(active.mealieSlug);
    remote.set(active.mealieSlug, { ...renamed, id: randomUUID() });
    renamed.slug = "renamed-loaf";
    remote.set(renamed.slug, renamed);
    assert.equal((await linkStatus(active.id)).link, "linked");
    const marker = renamed.extras.breadCalculator;
    renamed.extras = { breadCalculator: JSON.stringify({ recipeId: randomUUID() }) };
    assert.equal((await remove(active, active.mealieRecipeId)).status, 400);
    assert.deepEqual(remoteDeletes, []);
    renamed.extras.breadCalculator = marker;
    lookupError = 503;
    assert.equal((await linkStatus(active.id)).link, "unavailable");
    assert.equal((await remove(active, active.mealieRecipeId)).status, 502);
    lookupError = undefined;
    deleteError = 403;
    assert.equal((await remove(active, active.mealieRecipeId)).status, 502);
    assert.ok((await list()).some((r) => r.id === active.id));
    deleteError = undefined;

    pausedDelete = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
    const deleting = remove(active, active.mealieRecipeId);
    try {
      await Promise.race([
        pausedDelete.arrived.promise,
        deleting.then(() => assert.fail("Delete did not reach Mealie")),
      ]);
      assert.equal((await post("/api/recipes", { id: active.id, recipe: active.recipe })).status, 409);
      assert.equal((await post("/api/mealie", { id: active.id })).status, 409);
      assert.equal((await remove(active)).status, 409);
    } finally {
      pausedDelete.release.resolve();
    }
    assert.deepEqual(await (await deleting).json(), { ok: true, mealie: "removed" });
    assert.ok(remote.has(active.mealieSlug));
    assert.ok(!remote.has(renamed.slug));
    assert.equal((await post("/api/recipes", { id: active.id, recipe: active.recipe })).status, 404);
    assert.equal((await post("/api/mealie", { id: active.id })).status, 404);
    assert.deepEqual(await (await remove(active, active.mealieRecipeId)).json(), { ok: true, alreadyDeleted: true });

    const calls = remoteDeletes.length;
    assert.deepEqual(await (await remove(localOnly)).json(), { ok: true, mealie: null });
    assert.ok(remote.has(localOnly.mealieSlug));
    remote.delete(missing.mealieSlug);
    categoryAvailable = true;
    const createsBeforeRetry = creates;
    const saveMissing = await post("/api/mealie", { id: missing.id });
    assert.equal(saveMissing.status, 400);
    assert.match((await saveMissing.json()).error, /linked Mealie recipe was removed/);
    assert.equal(creates, createsBeforeRetry);
    const missingStatus = await linkStatus(missing.id);
    assert.equal(missingStatus.link, "missing");
    assert.equal(missingStatus.synced, false);
    assert.ok((await list()).some((r) => r.id === missing.id));
    assert.deepEqual(await (await remove(missing, missing.mealieRecipeId)).json(), { ok: true, mealie: "missing" });
    assert.equal(remoteDeletes.length, calls);

    const archive = await get("/api/archive");
    for (const id of [active.id, localOnly.id, missing.id])
      assert.ok(!archive.recipes.some((r) => r.id === id));
    assert.deepEqual(archive.bakes.find((r) => r.id === bake.id), bake);
    assert.deepEqual(archive.bakeSessions.find((r) => r.id === started.id), started);
    assert.ok(archive.methods.some((r) => r.id === method.id));
    assert.equal((await post("/api/bake-sessions", { id: started.id, revision: started.revision, session: started.session })).status, 200);
  });
});
