const assert = require("node:assert/strict");
const test = require("node:test");
const { parseContent, mediaIds, moveWebsiteSection, websiteImageUrl } = require("./website-content.cjs");
const page = () => ({ schemaVersion: 1, category: "page", title: "Synthetic", summary: "", body: "", eyebrow: "", image: "", imageAlt: "", actionLabel: "", actionHref: "", sections: [] });
const section = () => ({ id: "umrah-promotion", title: "Synthetic Umrah", description: "Written quotation required", visible: true, layout: "banner",
  promotion: { badge: "Synthetic", price: "999999999999.99", currency: "PKR", priceNote: "Subject to availability", background: "navy", spacing: "comfortable", alignment: "left" },
  cards: [{ title: "Synthetic package", text: "No inventory or booking", image: "", imageAlt: "", href: "/get-free-quote?service=umrah", label: "Request quotation" }] });
test("legacy content retains its exact shape; optional banner round-trips exact decimal text", () => {
  assert.deepEqual(parseContent(page()), page());
  const input = { ...page(), sections: [section()] };
  assert.deepEqual(parseContent(JSON.parse(JSON.stringify(input))), input);
  assert.equal(parseContent(input).sections[0].promotion.price, "999999999999.99");
});
test("banner server validation rejects arbitrary CSS, unsupported fields and invalid money", () => {
  for (const patch of [{ price: 2.5 }, { price: "1e5" }, { price: "-1" }, { price: "1.001" }, { price: "01" }, { price: "1000000000000" }, { price: null }, { background: "url(https://example.test)" }, { alignment: "inherit" }, { currency: "BTC" }, { spacing: "999px" }, { html: "<script>" }]) {
    const s = section(); s.promotion = { ...s.promotion, ...patch };
    assert.throws(() => parseContent({ ...page(), sections: [s] }));
  }
  for (const price of ["", "0", "0.01", "250000.00"]) {
    const s = section(); s.promotion.price = price;
    assert.equal(parseContent({ ...page(), sections: [s] }).sections[0].promotion.price, price);
  }
});
test("promotion requires one safe CTA card; approved media participates in existing publication policy", () => {
  for (const href of ["javascript:alert(1)", "https://example.test", "/admin/users", "/api/auth", "//example.test"]) {
    const s = section(); s.cards[0].href = href;
    assert.throws(() => parseContent({ ...page(), sections: [s] }));
  }
  for (const patch of [{ layout: "cards" }, { cards: [] }, { cards: [...section().cards, ...section().cards] }])
    assert.throws(() => parseContent({ ...page(), sections: [{ ...section(), ...patch }] }));
  const s = section(); s.cards[0].image = "/api/public/website/media/synthetic-media"; s.cards[0].imageAlt = "Synthetic approved image";
  assert.deepEqual(mediaIds(parseContent({ ...page(), sections: [s] })), ["synthetic-media"]);
  s.cards[0].imageAlt = "";
  assert.throws(() => parseContent({ ...page(), sections: [s] }));
});
test("section relocation preserves all content and ignores unknown drag payloads", () => {
  const rows = ["a", "b", "c"].map(id => ({ ...section(), id }));
  const old = JSON.stringify(rows);
  assert.deepEqual(moveWebsiteSection(rows, "c", "a").map(s => s.id), ["c", "a", "b"]);
  assert.deepEqual(moveWebsiteSection(rows, "a", "c").map(s => s.id), ["b", "c", "a"]);
  assert.equal(moveWebsiteSection(rows, "external", "a"), rows);
  assert.equal(moveWebsiteSection(rows, "a", "a"), rows);
  assert.equal(JSON.stringify(rows), old);
});
test("only authenticated previews use private image endpoints; publication URLs stay intact", () => {
  const src = "/api/public/website/media/synthetic-media";
  assert.equal(websiteImageUrl(src), src);
  assert.equal(websiteImageUrl(src, true), "/api/v1/website/media/synthetic-media/preview");
  assert.equal(websiteImageUrl("/website-assets/approved.webp", true), "/website-assets/approved.webp");
  assert.equal(websiteImageUrl(src + "/extra", true), src + "/extra");
});
