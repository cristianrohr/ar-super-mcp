import { selectAll, selectOne } from "css-select";
import { isTag, textContent } from "domutils";
import { parseDocument } from "htmlparser2";
import { applyQueryRelevance, markUnitPriceOutliers, normalizeQuery, priceUnlessUnrelated } from "../core/fallback.js";
import { httpClient } from "../core/http.js";
import { normalizePostal, parseMoney, priceSpan, ROSARIO_CP, unitPriceFromPack } from "../core/money.js";
import { withImplicitPromo } from "../core/promos.js";
import { resolveSpecs } from "../core/specs.js";
import type { LocationOption, Product, SearchResult, StoreAdapter, StoreContext } from "../core/types.js";

const sites = {
  lagallega: { name: "La Gallega", homepage: "https://www.lagallega.com.ar" },
  lareina: { name: "La Reina", homepage: "https://www.lareinaonline.com.ar" },
};
type LocalId = keyof typeof sites;

export function parseCatalog(store: LocalId, html: string): Product[] {
  const doc = parseDocument(html);
  // Fuera de la lista hay carruseles de ofertas ajenas a la búsqueda.
  const cards = selectAll("#Resultados-In .listaProds > li.cuadProd", doc.children.filter(isTag));
  if (!cards.length && !selectOne("#Resultados-In", doc) && !/no se han encontrado productos/i.test(html)) {
    throw new Error("No se pudo reconocer el catálogo de " + sites[store].name);
  }
  const products = new Map<string, Product>();
  for (const card of cards) {
    const href = selectOne('a[href*="productosdet.asp?Pr="]', card)?.attribs.href;
    const id = href?.match(/[?&]Pr=(\d+)(?:&|$)/i)?.[1];
    const desc = selectOne(".desc", card);
    const amount = selectOne(".precio", card);
    if (!id || !desc || !amount) continue;
    const name = textContent(desc).replace(/\s+/g, " ").trim();
    const values = textContent(amount).match(/\$\s*[\d.,]+/g)?.map(parseMoney) ?? [];
    const price = values.at(-1);
    if (!name || !price || price <= 0) continue;
    const listPrice = Math.max(price, values[0] ?? price);
    const alt = selectOne("img[alt]", card)?.attribs.alt ?? "";
    const code = store === "lagallega" ? alt.split(" ")[0] : id;
    const ean = /^(?:\d{8}|\d{12,14})$/.test(code) ? code : undefined;
    products.set(id, {
      store, id, skuId: id, ean, name, price, listPrice, currency: "ARS",
      url: sites[store].homepage + "/productosdet.asp?Pr=" + id,
      available: !/sin stock|agotado/i.test(textContent(card)), stockReliable: false,
      specs: resolveSpecs({ store, name, ean, sheet: {} }), unit: unitPriceFromPack(name, price),
      promos: withImplicitPromo([], price, listPrice), bestEffectivePrice: price,
    });
  }
  if (cards.length && !products.size) throw new Error("No se pudieron leer los precios de " + sites[store].name);
  return [...products.values()];
}

export class LocalStore implements StoreAdapter {
  readonly name: string;
  readonly homepage: string;
  readonly loginRequiredToBuildCart = false;
  readonly loginRequiredToPay = true;
  readonly limitations = "Catálogo web de Rosario. Stock y entrega a confirmar. Carrito local con enlaces a la tienda.";
  readonly backfillLimit = 0;
  private readonly ids = new Map<string, string>();

  constructor(readonly id: LocalId) {
    this.name = sites[id].name;
    this.homepage = sites[id].homepage;
  }

  private async page(query: string, ctx: StoreContext, page = 1): Promise<Product[]> {
    if (normalizePostal(ctx.postalCode) !== ROSARIO_CP) throw new Error(this.name + " solo está configurada para Rosario (2000).");
    const url = new URL("/productosnl.asp", this.homepage);
    url.searchParams.set("TM", "Bus");
    url.searchParams.set("cpoB", query.trim().slice(0, 40));
    if (page > 1) url.searchParams.set("pg", String(page));
    const products = parseCatalog(this.id, await httpClient().html(url.href));
    for (const product of products) {
      if (product.ean) this.ids.set(product.ean, product.id);
    }
    return products;
  }

  async search(query: string, ctx: StoreContext): Promise<SearchResult> {
    const limit = Math.min(24, Math.max(1, ctx.limit ?? 8));
    const key = normalizeQuery(query);
    // El orden alfabético empieza por alfajores y caramelos al buscar leche.
    let fallbackQuery: string | undefined;
    let rows = await this.page(query, ctx);
    const starts = (p: Product) => normalizeQuery(p.name).startsWith(key);
    if (key === "leche" && !rows.some(starts)) {
      const milk = await this.page("leche entera", ctx);
      if (milk.length) fallbackQuery = "leche entera";
      if (milk.length) rows = milk.sort((a, b) => Number(b.unit?.unit === "l") - Number(a.unit?.unit === "l"));
    } else if (limit > 20 && rows.length === 20) {
      rows = [...new Map([...rows, ...await this.page(query, ctx, 2)].map(p => [p.id, p])).values()];
    }
    rows.sort((a, b) => Number(starts(b)) - Number(starts(a)));
    const ranked = markUnitPriceOutliers(applyQueryRelevance(query, rows), query);
    if (ctx.sort === "price_asc" || ctx.sort === "price_desc") {
      const direction = ctx.sort === "price_asc" ? 1 : -1;
      ranked.sort((a, b) => direction * ((a.price ?? 0) - (b.price ?? 0)));
    }
    const products = ranked.slice(0, limit);
    return { store: this.id, storeName: this.name, postalCode: ROSARIO_CP, query, products,
      fallbackQuery, matchedVia: fallbackQuery ? "variant" : "original",
      note: this.limitations + (fallbackQuery ? " Búsqueda ampliada con leche entera." : ""),
      priceRange: priceSpan(products.map(p => p.outlier ? null : priceUnlessUnrelated(p))) };
  }

  async getProduct(id: string, ctx: StoreContext): Promise<Product | null> {
    if (!/^\d{1,14}$/.test(id)) return null;
    const key = this.ids.get(id) ?? id;
    if (this.id === "lagallega" && key.length > 7) return null;
    const products = await this.page(key, ctx);
    return products.find(p => p.id === id || p.ean === id) ?? null;
  }

  async listLocations(): Promise<LocationOption[]> {
    return [{ kind: "postal_code", id: ROSARIO_CP, postalCode: ROSARIO_CP, name: "Rosario", note: this.limitations }];
  }
}
