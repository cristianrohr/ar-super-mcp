import assert from "node:assert/strict";
import { test } from "node:test";
import { PoliteClient, withHttpClient } from "../core/http.js";
import { CotoStore, mapCotoHit } from "../stores/coto.js";
import { getStore } from "../stores/registry.js";
import { clearVtexSegmentCache } from "../stores/vtex.js";

test("Coto elige Alto Rosario para S2000 y conserva las opciones explícitas", async () => {
  const previous = process.env.COTO_STORE_ID;
  delete process.env.COTO_STORE_ID;
  try {
    const store = new CotoStore();
    const [active] = await store.listLocations({ postalCode: "S2000ABC" });
    assert.equal(active.id, "165");
    assert.equal(active.postalCode, "2000");
    assert.equal((await store.listLocations({ postalCode: "1425" }))[0].id, "200");
    process.env.COTO_STORE_ID = "56";
    assert.equal((await store.listLocations({ postalCode: "2000" }))[0].id, "056");
    assert.equal((await store.listLocations({ postalCode: "2000", storeId: "165" }))[0].id, "165");
  } finally {
    if (previous === undefined) delete process.env.COTO_STORE_ID;
    else process.env.COTO_STORE_ID = previous;
  }
});

test("Coto no publica el precio general ni el de otra sucursal para Rosario", () => {
  const price = [{ store: "200", listPrice: 2500 }];
  const hit = { value: "Leche 1 L", data: { price, product_list_price: 2500, store_availability: ["165"] } };
  assert.equal(mapCotoHit(hit, "165"), null);
  price.push({ store: "165", listPrice: 1700 });
  const product = mapCotoHit(hit, "165");
  assert.equal(product?.price, 1700);
  assert.equal(product?.listPrice, 1700);
  assert.equal(product?.available, true);
});

test("VTEX envía CP 2000 y evita el canal general si falla la sesión", async () => {
  clearVtexSegmentCache();
  const calls: string[] = [];
  const client = new PoliteClient({
    fetchImpl: async (url, init) => {
      calls.push(String(url), JSON.parse(String(init?.body)).public.postalCode.value);
      return Response.json({});
    },
  });
  await withHttpClient(client, async () => {
    const store = getStore("carrefour");
    await assert.rejects(store.search("leche", { postalCode: "2000" }), /Rosario/);
    await assert.rejects(store.getProduct("123", { postalCode: "2000" }), /Rosario/);
    assert.deepEqual(calls, ["https://www.carrefour.com.ar/api/sessions", "2000"]);
  });
  clearVtexSegmentCache();
});

test("VTEX reconoce el segmento base64 y usa su cookie en Rosario", async () => {
  clearVtexSegmentCache();
  const token = Buffer.from(JSON.stringify({ regionId: "rosario" })).toString("base64");
  let cookie = "";
  const client = new PoliteClient({
    minIntervalMs: 0,
    fetchImpl: async (url, init) => {
      if (String(url).endsWith("/sessions")) return Response.json({ segmentToken: token });
      cookie = new Headers(init?.headers).get("cookie") || "";
      return Response.json([]);
    },
  });
  await withHttpClient(client, async () => {
    await getStore("carrefour").getProduct("123", { postalCode: "2000" });
    assert.equal(cookie, "vtex_segment=" + token);
  });
  clearVtexSegmentCache();
});
