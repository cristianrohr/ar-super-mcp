import assert from "node:assert/strict";
import { test } from "node:test";
import { PoliteClient, withHttpClient } from "../core/http.js";
import { LocalStore, parseCatalog } from "../stores/local.js";
import { rosarioStores } from "../stores/registry.js";
import { compareSearch } from "../stores/compare.js";

const ean = "7790070418227";
function page(id: string, prices: string): string {
  return `<div id="Resultados-In"><ul class="listaProds"><li class="cuadProd">
    <a href="productosdet.asp?Pr=${id}&P=1"><img alt="${ean} - Alfajor"></a>
    <div class="desc">Alfajor Chocoarroz x 6 unid.</div>
    <div class="precio">${prices}</div></li></ul></div>
    <li class="cuadProd"><div class="desc">Oferta ajena</div></li>`;
}
const gallega = page("11070", "<div>$8.441,0</div><div><b>$6.419,0</b></div>");
const reina = page(ean, "<div>$6.223,<b>50</b></div>");

test("Rosario compara cinco tiendas y conserva las demás como servidores individuales", () => {
  assert.deepEqual(rosarioStores().map(s => s.id), ["coto", "carrefour", "jumbo", "lagallega", "lareina"]);
});

test("La Gallega distingue SKU y EAN, lista y oferta", () => {
  const [p] = parseCatalog("lagallega", gallega);
  assert.equal(p.id, "11070");
  assert.equal(p.ean, ean);
  assert.equal(p.price, 6419);
  assert.equal(p.listPrice, 8441);
  assert.equal(p.stockReliable, false);
  assert.equal(p.url, "https://www.lagallega.com.ar/productosdet.asp?Pr=11070");
});

test("La Reina lee centavos y diferencia una búsqueda vacía de una página inválida", () => {
  assert.equal(parseCatalog("lareina", reina)[0].price, 6223.5);
  assert.deepEqual(parseCatalog("lareina", "<div id='Resultados-In'>No se han encontrado productos.</div>"), []);
  assert.throws(() => parseCatalog("lareina", "<h1>Error</h1>"), /catálogo/);
});

test("El mismo EAN se compara aunque los identificadores sean distintos", async () => {
  const client = new PoliteClient({ minIntervalMs: 0, fetchImpl: async url =>
    new Response(String(url).includes("lagallega") ? gallega : reina) });
  await withHttpClient(client, async () => {
    const g = new LocalStore("lagallega");
    const r = new LocalStore("lareina");
    const report = await compareSearch([g, r], "alfajor", { postalCode: "2000" });
    assert.deepEqual(report.errors, []);
    assert.equal(report.sameProduct[0].ean, ean);
    assert.equal(report.sameProduct[0].cheapest?.store, "lareina");
    assert.equal((await g.getProduct(ean, { postalCode: "2000" }))?.id, "11070");
    await assert.rejects(r.search("alfajor", { postalCode: "1425" }), /Rosario/);
  });
});
