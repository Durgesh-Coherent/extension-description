// Parsing Google's answer text (what content.js reads off the page) into
// per-company blocks.
const test = require("node:test");
const assert = require("node:assert");
const { loadContentParser, loadBackground } = require("./load.js");

const { parseAnswer, answeredCount } = loadContentParser();
const bg = loadBackground();

const ITEMS = [
  { company_name: "ABC Seeds", website: "abcseeds.com", city: "Pune", state: "Maharashtra", country: "India" },
  { company_name: "Green Feeds", website: "", city: "Nashik", state: "", country: "India" },
  { company_name: "AquaGrow", website: "aquagrow.in", city: "", state: "", country: "India" },
];
// The question a project actually asks (description only), and the dormant
// full one - the echo checks below have to hold for both.
const PROMPT = bg.buildPrompt(ITEMS);
const PROMPTS = { "description-only question": PROMPT, "full question": bg.buildPrompt(ITEMS, ["description", "entities"]) };

const CLEAN = `COMPANY 1
DESCRIPTION: ABC Seeds produces hybrid vegetable seeds and sells them to farmers across India.
ENTITY: Seeds & biologicals | ROLES: Seed Company / Seed Producer; Seed Importer / Exporter
ENTITY: Fertilizers | ROLES: Fertilizer Distributor / Wholesaler
COMPANY 2
DESCRIPTION: Green Feeds makes compound cattle feed in Nashik.
ENTITY: Feed mill | ROLES: Compound Feed Manufacturer; Feed Brand
COMPANY 3
DESCRIPTION: AquaGrow supplies shrimp feed and probiotics to aqua farmers.
ENTITY: Aqua products & services | ROLES: Aqua Distributor
END OF ANSWERS`;

test("a clean answer gives one block per company, in the right place", () => {
  const p = parseAnswer(CLEAN, 3);
  assert.strictEqual(p.ended, true);
  assert.strictEqual(answeredCount(p, 3), 3);
  const b1 = p.blocks.get(1);
  assert.match(b1.description, /^ABC Seeds produces hybrid/);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(b1.entities)), [
    { entity: "Seeds & biologicals", roles: ["Seed Company / Seed Producer", "Seed Importer / Exporter"] },
    { entity: "Fertilizers", roles: ["Fertilizer Distributor / Wholesaler"] },
  ]);
  assert.strictEqual(p.blocks.get(3).entities[0].entity, "Aqua products & services");
});

for (const [label, prompt] of Object.entries(PROMPTS)) {
  test(`the ${label}, if Google shows it above the answer, is never read as an answer`, () => {
    const page = `${prompt}\n\nAI Overview\n${CLEAN}\nAI responses may include mistakes.`;
    const p = parseAnswer(page, 3);
    assert.strictEqual(answeredCount(p, 3), 3);
    assert.strictEqual(p.blocks.get(1).entities.length, 2);
    // Only the question on the page, no answer yet: nothing parsed, not "ended".
    const onlyEcho = parseAnswer(prompt, 3);
    assert.strictEqual(onlyEcho.blocks.size, 0);
    assert.strictEqual(onlyEcho.ended, false);
  });

  test(`the ${label} never contains a 'COMPANY <digit>' line that could pass for an answer`, () => {
    assert.doesNotMatch(prompt, /^\s*COMPANY\s*#?\s*\d/im);
  });
}

test("bold labels, bullets and headings around the labels are tolerated", () => {
  const md = `**COMPANY 1**
- **DESCRIPTION:** ABC Seeds produces seeds.
- **ENTITY:** Seeds & biologicals | **ROLES:** Seed Distributor
## Company 2:
* DESCRIPTION: Green Feeds makes feed.
* ENTITY: Feed mill | ROLES: Feed Brand
COMPANY #3 - AquaGrow
DESCRIPTION: AquaGrow sells feed.
ENTITY: Aqua products & services | ROLES: Aqua Shop
**END OF ANSWERS**`;
  const p = parseAnswer(md, 3);
  assert.strictEqual(answeredCount(p, 3), 3);
  assert.strictEqual(p.ended, true);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(p.blocks.get(1).entities)), [
    { entity: "Seeds & biologicals", roles: ["Seed Distributor"] },
  ]);
  assert.strictEqual(p.blocks.get(2).description, "Green Feeds makes feed.");
});

test("a skipped company does not shift the others onto the wrong company", () => {
  const skipped = CLEAN.replace(/COMPANY 2[\s\S]*?(?=COMPANY 3)/, "");
  const p = parseAnswer(skipped, 3);
  assert.strictEqual(p.blocks.has(2), false);
  assert.match(p.blocks.get(3).description, /^AquaGrow/);
  assert.strictEqual(answeredCount(p, 3), 2);
});

test("an answer still being written is not treated as finished", () => {
  const partial = CLEAN.split("COMPANY 3")[0];
  const p = parseAnswer(partial, 3);
  assert.strictEqual(p.ended, false);
  assert.strictEqual(answeredCount(p, 3), 2);
});

test("NONE answers count as answered, with no entities", () => {
  const none = `COMPANY 1
DESCRIPTION: NONE
ENTITY: NONE
END OF ANSWERS`;
  const p = parseAnswer(none, 1);
  const b = p.blocks.get(1);
  assert.strictEqual(b.answered, true);
  assert.strictEqual(b.description, null);
  assert.strictEqual(b.entities.length, 0);
});

test("ROLES written on its own line is attached to the entity above it", () => {
  const split = `COMPANY 1
DESCRIPTION: ABC Seeds produces seeds.
ENTITY: Seeds & biologicals
ROLES: Seed Distributor; Seed Company / Seed Producer
END OF ANSWERS`;
  const b = parseAnswer(split, 1).blocks.get(1);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(b.entities)), [
    { entity: "Seeds & biologicals", roles: ["Seed Distributor", "Seed Company / Seed Producer"] },
  ]);
});

test("roles split on ';' but never inside a role's [business type]", () => {
  const typed = `COMPANY 1
DESCRIPTION: ABC Seeds produces seeds.
ENTITY: Seeds & biologicals | ROLES: Seed Distributor [Distributor]; Seed Importer / Exporter [Exporter; Importer]; Seed Company / Seed Producer
END OF ANSWERS`;
  const b = parseAnswer(typed, 1).blocks.get(1);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(b.entities[0].roles)), [
    "Seed Distributor [Distributor]",
    "Seed Importer / Exporter [Exporter; Importer]",
    "Seed Company / Seed Producer",
  ]);
});

test("a description broken over several lines is joined back up", () => {
  const multi = `COMPANY 1
DESCRIPTION: ABC Seeds produces hybrid vegetable seeds.
It sells them to farmers across India.
ENTITY: Seeds & biologicals | ROLES: Seed Distributor
END OF ANSWERS`;
  const b = parseAnswer(multi, 1).blocks.get(1);
  assert.strictEqual(b.description, "ABC Seeds produces hybrid vegetable seeds. It sells them to farmers across India.");
});

test("page text after the last company (Google's footer, sources) is ignored", () => {
  const withFooter = CLEAN.replace("END OF ANSWERS", "") + "\nAI responses may include mistakes.\nSources\nabcseeds.com";
  const b = parseAnswer(withFooter, 3).blocks.get(3);
  assert.strictEqual(b.description, "AquaGrow supplies shrimp feed and probiotics to aqua farmers.");
  assert.strictEqual(b.entities.length, 1);
});

test("without COMPANY lines, descriptions are paired in order only when the count is exact", () => {
  const unmarked = CLEAN.replace(/^COMPANY \d\n/gm, "");
  assert.strictEqual(answeredCount(parseAnswer(unmarked, 3), 3), 3);
  // One company short: too ambiguous to pair - nothing is guessed.
  assert.strictEqual(parseAnswer(unmarked, 4).blocks.size, 0);
});

test("company numbers above 99 are read (batches have no maximum size)", () => {
  const text = [99, 100, 101]
    .map((i) => `COMPANY ${i}\nDESCRIPTION: Company ${i}.\nENTITY: Poultry | ROLES: Hatchery [Manufacturer]`)
    .join("\n") + "\nEND OF ANSWERS";
  const p = parseAnswer(text, 101);
  assert.strictEqual(p.blocks.get(100).description, "Company 100.");
  assert.strictEqual(p.blocks.get(101).entities[0].entity, "Poultry");
});

// --- Certifications (the part ported from agri-contact-finder/) ---

const CERT_PAGE = (body) => `COMPANY 1\n${body}\nCOMPANY 2\nDESCRIPTION: Another firm.\nEND OF ANSWERS`;
// content.js runs in its own vm context, so the arrays it returns do not share
// this file's Array.prototype and deepStrictEqual would reject them on that
// alone. Copying into a local array compares the values, which is the point.
const certs = (block) => [...block.certifications];
const certsOf = (body) => certs(parseAnswer(CERT_PAGE(body), 2).blocks.get(1));

test("certifications on one line are split on ';', ',' and 'or'", () => {
  assert.deepStrictEqual(certsOf("CERTIFICATIONS: ISO 9001; FSSC 22000; Halal"), ["ISO 9001", "FSSC 22000", "Halal"]);
  assert.deepStrictEqual(certsOf("CERTIFICATIONS: ISO 9001, FSSAI"), ["ISO 9001", "FSSAI"]);
  assert.deepStrictEqual(certsOf("CERTIFICATIONS: GMP or Kosher"), ["GMP", "Kosher"]);
});

test("'CERTIFICATES:' is accepted as the label too, and markdown bold is tolerated", () => {
  assert.deepStrictEqual(certsOf("CERTIFICATES: ISO 22000"), ["ISO 22000"]);
  assert.deepStrictEqual(certsOf("- **CERTIFICATIONS:** ISO 22000"), ["ISO 22000"]);
});

test("a bare CERTIFICATIONS label takes the list from the lines below it", () => {
  assert.deepStrictEqual(certsOf("CERTIFICATIONS:\n- ISO 9001\n- FSSC 22000\n* Halal"), ["ISO 9001", "FSSC 22000", "Halal"]);
  // ...but stops at the next label, and never swallows a sentence.
  assert.deepStrictEqual(
    certsOf("CERTIFICATIONS:\n- ISO 9001\nThe company has been audited every year since 2014 by an accredited certification body."),
    ["ISO 9001"]
  );
});

test("NONE and the echoed template are never read as a certification", () => {
  assert.deepStrictEqual(certsOf("CERTIFICATIONS: NONE"), []);
  assert.deepStrictEqual(certsOf("CERTIFICATIONS: <certification>; <certification>"), []);
  // "CERTIFICATIONS: NONE" is still a real answer, not a skipped company.
  assert.strictEqual(parseAnswer(CERT_PAGE("CERTIFICATIONS: NONE"), 2).blocks.get(1).answered, true);
});

test("a company with only certifications, or only a description, is still answered", () => {
  const onlyCerts = parseAnswer(CERT_PAGE("CERTIFICATIONS: FSSAI"), 2).blocks.get(1);
  assert.strictEqual(onlyCerts.answered, true);
  assert.strictEqual(onlyCerts.description, null);
  assert.deepStrictEqual(certs(onlyCerts), ["FSSAI"]);

  const onlyDesc = parseAnswer(CERT_PAGE("DESCRIPTION: Makes capsules."), 2).blocks.get(1);
  assert.strictEqual(onlyDesc.description, "Makes capsules.");
  assert.deepStrictEqual(certs(onlyDesc), []);
});

test("certifications belong to their own company, never the one before", () => {
  const page = `COMPANY 1
DESCRIPTION: First firm.
CERTIFICATIONS: ISO 9001
COMPANY 2
DESCRIPTION: Second firm.
CERTIFICATIONS: FSSAI; Halal
END OF ANSWERS`;
  const p = parseAnswer(page, 2);
  assert.deepStrictEqual(certs(p.blocks.get(1)), ["ISO 9001"]);
  assert.deepStrictEqual(certs(p.blocks.get(2)), ["FSSAI", "Halal"]);
});

test("a CERTIFICATIONS line proves where a multi-line description ended", () => {
  const page = `COMPANY 1
DESCRIPTION: Makes botanical extracts.
It supplies them to supplement brands in the EU.
CERTIFICATIONS: ISO 22000
END OF ANSWERS`;
  const b = parseAnswer(page, 1).blocks.get(1);
  assert.strictEqual(b.description, "Makes botanical extracts. It supplies them to supplement brands in the EU.");
  assert.deepStrictEqual(certs(b), ["ISO 22000"]);
});

test("a bare label in the last block of an unterminated page takes nothing", () => {
  // No END OF ANSWERS and no company after it: what follows may be Google's
  // own page text, so it is not read as a list.
  const page = `COMPANY 1\nDESCRIPTION: Makes capsules.\nCERTIFICATIONS:\nSources\nexample.com`;
  assert.deepStrictEqual(certs(parseAnswer(page, 1).blocks.get(1)), []);
});

// --- The website label (stage one) ---

const siteOf = (body) => parseAnswer(`COMPANY 1\n${body}\nCOMPANY 2\nWEBSITE: b.com\nEND OF ANSWERS`, 2).blocks.get(1).website;

test("a website line is read, with whatever the answer puts around it", () => {
  assert.strictEqual(siteOf("WEBSITE: shreepack.in"), "shreepack.in");
  assert.strictEqual(siteOf("WEBSITE: https://www.shreepack.in/about"), "https://www.shreepack.in/about");
  assert.strictEqual(siteOf("- **WEBSITE:** shreepack.in"), "shreepack.in");
  // "URL:" and "SITE:" are accepted as the label too.
  assert.strictEqual(siteOf("URL: shreepack.in"), "shreepack.in");
  assert.strictEqual(siteOf("SITE: shreepack.in"), "shreepack.in");
  // A note after the address is dropped; validation happens in background.js.
  assert.strictEqual(siteOf("WEBSITE: shreepack.in (official site)"), "shreepack.in");
});

test("WEBSITE: NONE is a real answer with no website", () => {
  const b = parseAnswer("COMPANY 1\nWEBSITE: NONE\nCOMPANY 2\nWEBSITE: b.com\nEND OF ANSWERS", 2).blocks.get(1);
  assert.strictEqual(b.website, null);
  assert.strictEqual(b.answered, true, "it answered - it just has nothing to give");
  // The echoed template never becomes a website.
  assert.strictEqual(siteOf("WEBSITE: <website address>"), null);
});

test("each company's website stays with its own company", () => {
  const p = parseAnswer("COMPANY 1\nWEBSITE: a.com\nCOMPANY 2\nWEBSITE: b.com\nEND OF ANSWERS", 2);
  assert.strictEqual(p.blocks.get(1).website, "a.com");
  assert.strictEqual(p.blocks.get(2).website, "b.com");
});
