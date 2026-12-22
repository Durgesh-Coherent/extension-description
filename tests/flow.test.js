// The parts in between: reading the input CSV, checking a result against the
// list in background.js, and building the export rows.
const test = require("node:test");
const assert = require("node:assert");
const { loadBackground, loadPopup } = require("./load.js");

const bg = loadBackground();
const popup = loadPopup();

const plain = (v) => JSON.parse(JSON.stringify(v));
const ARF_STORE = require("../store.js");
const vm = require("vm");

test("CSV columns are detected by meaning, and only the ones the extension uses are kept", () => {
  const csv = [
    "Native ID,Company Name,Country,State,City,Company Website,Notes",
    'IN001,"Green Agro, Pvt Ltd",India,Maharashtra,Pune,greenagro.in,not kept',
    "IN002,Blue Feeds,India,,Nashik,N/A,",
  ].join("\n");
  const { companies, detected } = popup.parseCsv(csv);
  assert.deepStrictEqual(plain(detected), {
    native_id: "Native ID", website: "Company Website", company_name: "Company Name",
    city: "City", state: "State", country: "Country",
  });
  assert.deepStrictEqual(plain(companies[0]), {
    native_id: "IN001", company_name: "Green Agro, Pvt Ltd", website: "greenagro.in",
    city: "Pune", state: "Maharashtra", country: "India", location: "",
  });
  // "N/A" is not sent to the AI as a website.
  assert.strictEqual(companies[1].website, "");
});

test("a lead_id column is the native id", () => {
  const { companies, detected } = popup.parseCsv("lead_id,company_name,city\nL9,Green Agro,Pune");
  assert.strictEqual(detected.native_id, "lead_id");
  assert.strictEqual(companies[0].native_id, "L9");
});

test("rows sharing a native id still get separate internal ids", () => {
  const { companies } = popup.parseCsv("native_id,company\nX1,A\nX1,B");
  const ids = ARF_STORE.buildChunks(companies).flatMap((c) => c.items.map((it) => it.id));
  assert.deepStrictEqual(ids, ["r0", "r1"]);
});

const ITEMS = [
  { company_name: "A", website: "a.com", city: "Pune", state: "MH", country: "India" },
  { company_name: "B", website: "", city: "", state: "", country: "", location: "Nashik, India" },
];
// The dormant classification path (see DEFAULT_FIELDS in store.js): a project
// is never given these, but the code behind them is still here and still
// guarded by the tests below.
const FULL = ["description", "entities", "roles", "businessType"];

test("the question names the website when there is one, and the location otherwise", () => {
  const p = bg.buildPrompt(ITEMS);
  assert.match(p, /1\) "A" - website: a\.com - location: Pune, MH, India/);
  assert.match(p, /2\) "B" - location: Nashik, India/);
});

test("by default a project asks the short description + certifications question", () => {
  const p = bg.buildPrompt(ITEMS);
  assert.match(p, /I will list 2 companies\./);
  // The question never raises the subject of an industry at all - neither
  // naming one nor telling the AI to ignore one. See DESCRIPTION_TASK_BODY
  // and promptIntro in background.js.
  assert.doesNotMatch(p, /nutraceutical/i);
  assert.doesNotMatch(p, /sector/i);
  assert.doesNotMatch(p, /industr/i);
  assert.match(p, /\(a\) Write a factual description/);
  assert.match(p, /\(b\) List the formal certifications and standards the company states it holds/);
  assert.match(p, /DESCRIPTION: <2-3 sentences on one line>/);
  assert.match(p, /CERTIFICATIONS: <certification>; <certification>/);
  assert.match(p, /Separate several certifications with ";"/);
  assert.match(p, /write DESCRIPTION: NONE and CERTIFICATIONS: NONE for it instead of guessing/);
  assert.match(p, /END OF ANSWERS/);
  // Nutraceutical examples, and the guard against awards and badges.
  assert.match(p, /FSSC 22000/);
  assert.match(p, /Not awards, memberships, or partner badges/);
  // No entity list, no role/business-type instructions ride along.
  assert.doesNotMatch(p, /ENTITY:/);
  assert.doesNotMatch(p, /ROLES:/);
  assert.doesNotMatch(p, /Seeds & biologicals/);
  assert.ok(p.length < 2500, `the short question stays short (was ${p.length} chars)`);
  // What store.js hands every project must produce exactly this question.
  assert.strictEqual(bg.buildPrompt(ITEMS, ARF_STORE.DEFAULT_FIELDS), p);
  // Certifications must NOT drag the question onto the 10,000-char path.
  assert.strictEqual(ARF_STORE.needsClassification(["description", "certifications"]), false);
});

test("asking for one of the two gives a question about only that one, lettered from (a)", () => {
  const descOnly = bg.buildPrompt(ITEMS, ["description"]);
  assert.match(descOnly, /\(a\) Write a factual description/);
  assert.doesNotMatch(descOnly, /CERTIFICATION/i);
  assert.match(descOnly, /write DESCRIPTION: NONE for it instead of guessing/);

  const certsOnly = bg.buildPrompt(ITEMS, ["certifications"]);
  assert.match(certsOnly, /\(a\) List the formal certifications/, "lettered (a), not a stray (b)");
  assert.doesNotMatch(certsOnly, /DESCRIPTION/);
  assert.match(certsOnly, /write CERTIFICATIONS: NONE for it instead of guessing/);
});

test("certifications are cleaned, de-duplicated and capped before they are stored", () => {
  // plain() because background.js runs in its own vm context: the arrays it
  // returns do not share this file's Array.prototype.
  const certsOf = (list) =>
    plain(bg.sanitizeResultEntry({ itemId: "r0", status: "found", certifications: list }, ["certifications"]).certifications);

  // ";" is the export's separator, so it can never survive inside one value.
  assert.deepStrictEqual(certsOf(["ISO 9001; ISO 22000"]), ["ISO 9001, ISO 22000"]);
  // Same scheme written two ways is kept once, in the spelling that came first.
  assert.deepStrictEqual(certsOf(["ISO 9001", "iso 9001", "ISO 22000"]), ["ISO 9001", "ISO 22000"]);
  // NONE and empties never become a value.
  assert.deepStrictEqual(certsOf(["NONE", "", "  ", null]), []);
  // At most 10 are kept, however many come back.
  assert.strictEqual(certsOf(Array.from({ length: 30 }, (_, i) => `Cert ${i}`)).length, 10);
  // A sentence instead of a scheme name is cut, not kept whole.
  const long = certsOf(["GMP certified by an accredited body " + "x".repeat(200)])[0];
  assert.ok(long.length <= 80, `a runaway value is capped (was ${long.length})`);
  // Not asked for, so not kept - even if the answer volunteers them.
  assert.deepStrictEqual(
    plain(bg.sanitizeResultEntry({ itemId: "r0", status: "found", description: "A firm.", certifications: ["ISO 9001"] }, ["description"]).certifications),
    []
  );
});

test("either half of the answer on its own is still a found company", () => {
  const entry = (extra) => bg.sanitizeResultEntry({ itemId: "r0", status: "found", ...extra });
  assert.strictEqual(entry({ description: "Makes capsules.", certifications: ["ISO 9001"] }).status, "found");
  assert.strictEqual(entry({ description: "Makes capsules." }).status, "found", "description, no certifications");
  assert.strictEqual(entry({ certifications: ["ISO 9001"] }).status, "found", "certifications, no description");
  assert.strictEqual(entry({}).status, "not_found", "neither");
  // not_found still keeps whatever did come back, for "Retry not-found rows".
  const partial = entry({ description: "" , certifications: [] });
  assert.strictEqual(partial.description, null);
  assert.deepStrictEqual(plain(partial.certifications), []);
});

test("results.csv carries a column per field the project asked for", () => {
  const item = {
    status: "found", native_id: "L9", company_name: "A", city: "Pune",
    description: "Makes capsules.", certifications: ["ISO 9001", "FSSAI"],
  };
  assert.strictEqual(popup.certificationsCell(item), "ISO 9001; FSSAI");
  assert.deepStrictEqual(plain(popup.plainFields(ARF_STORE.DEFAULT_FIELDS)), ["description", "certifications"]);
  assert.deepStrictEqual(plain(popup.plainFields(["certifications"])), ["certifications"]);
  // A project created before certifications existed still exports.
  assert.strictEqual(popup.certificationsCell({ description: "x" }), "");
});

test("the full entity/role question is still intact behind explicit fields", () => {
  const p = bg.buildPrompt(ITEMS, FULL);
  assert.match(p, /Seeds & biologicals: Seed Company \/ Seed Producer; Seed Production Organiser/);
  assert.match(p, /ROLES: <role> \[<business type>\]/);
  assert.match(p, /Manufacturer, Third Party Manufacturer, Exporter, Importer, Distributor, Wholesaler, Trader, Supplier, Retailer, Service Provider, Brand, Formulator, CRO\./);
  assert.ok(encodeURIComponent(p).length < 20000, "URL stays within the length Google was checked to accept");
});

test("background decides on-list vs new itself, and status follows what survives", () => {
  const found = bg.sanitizeResultEntry({
    itemId: "r0",
    status: "found",
    description: "Makes seeds.",
    entities: [
      { entity: "seeds and biologicals", roles: ["Seed Distributor [Wholesaler]", "Seed Kiosk Operator [Retailer]"] },
      { entity: "Agri Insurance", roles: ["Crop Insurance; Advisory"] },
    ],
  }, FULL);
  assert.strictEqual(found.status, "found");
  assert.deepStrictEqual(plain(found.classifications), [
    {
      entity: "Seeds & biologicals", entityInList: true,
      roles: [
        { name: "Seed Distributor", code: "D", inList: true, types: ["Wholesaler"] },
        { name: "Seed Kiosk Operator", code: null, inList: false, types: ["Retailer"] },
      ],
    },
    // A ";" inside one role name would read as two roles in the export.
    { entity: "Agri Insurance", entityInList: false, roles: [{ name: "Crop Insurance, Advisory", code: null, inList: false, types: [] }] },
  ]);

  // Asked for entities, described but placed in none: not_found, description kept.
  const describedOnly = bg.sanitizeResultEntry({ itemId: "r1", status: "found", description: "A firm.", entities: [] }, FULL);
  assert.strictEqual(describedOnly.status, "not_found");
  assert.strictEqual(describedOnly.description, "A firm.");

  // This build's projects ask for a description only, so the same answer is found.
  const descProject = bg.sanitizeResultEntry({ itemId: "r1", status: "found", description: "A firm.", entities: [] });
  assert.strictEqual(descProject.status, "found");
  assert.strictEqual(descProject.description, "A firm.");
  // An empty answer is still not_found.
  assert.strictEqual(bg.sanitizeResultEntry({ itemId: "r1", status: "found", description: "" }).status, "not_found");

  assert.strictEqual(bg.sanitizeResultEntry({ itemId: "r2", status: "bogus" }), null);
  // "No answer this time" passes through as-is for handleResult to retry.
  assert.deepStrictEqual(plain(bg.sanitizeResultEntry({ itemId: "r3", status: "missing", entities: [{ entity: "Poultry" }] })), {
    itemId: "r3", status: "missing",
  });
});

test("export rows split role by role between the two files, with codes and business types", () => {
  const item = {
    status: "found",
    classifications: bg.sanitizeResultEntry({
      itemId: "r0",
      status: "found",
      entities: [
        { entity: "Fertilizers", roles: ["Fertilizer Manufacturer [Manufacturer]", "Fertilizer Dealer / Retailer", "Bio-stimulant Trader [Trader]"] },
        { entity: "Innovative agri solutions", roles: ["Agri-innovation Importer / Distributor"] },
        { entity: "Crop farming", roles: ["Crop Farmer / Grower"] },
        { entity: "Agri Insurance", roles: ["Crop Insurance Provider [Service Provider]"] },
        { entity: "Seeds & biologicals", roles: ["Seed Importer / Exporter [Exporter]", "Seed Distributor [Trader]"] },
      ],
    }).classifications,
  };
  const { onList, fresh } = popup.splitClassifications(item);
  const rows = (parts) => parts.map((p) => [p.entity, popup.rolesCell(p.roles), popup.businessTypeCell(p.roles)]);
  assert.deepStrictEqual(plain(rows(onList)), [
    ["Fertilizers", "Fertilizer Manufacturer (M); Fertilizer Dealer / Retailer (R)", "Manufacturer; Retailer"],
    // No type given: the role name points to Importer and Distributor.
    ["Innovative agri solutions", "Agri-innovation Importer / Distributor (EI+D)", "Importer; Distributor"],
    // G has no business type.
    ["Crop farming", "Crop Farmer / Grower (G)", ""],
    // Individual types, one per role, each once.
    ["Seeds & biologicals", "Seed Importer / Exporter (EI); Seed Distributor (D)", "Exporter; Trader"],
  ]);
  assert.deepStrictEqual(plain(rows(fresh)), [
    // New roles keep the AI pick; each row shows only its own roles types.
    ["Fertilizers", "Bio-stimulant Trader", "Trader"],
    ["Agri Insurance", "Crop Insurance Provider", "Service Provider"],
  ]);
});

test("every export has the same fixed columns, whatever the input file called them", () => {
  // Top-level consts of a script are reachable from later code run in its context.
  assert.deepStrictEqual(plain(vm.runInContext("INPUT_COLUMNS", popup)), ["native_id", "company_name", "country", "state", "city", "website"]);
  assert.deepStrictEqual(plain(vm.runInContext("RESULT_COLUMNS", popup)), ["website_source", "description", "certifications", "entity", "roles", "business_type"]);
  assert.deepStrictEqual(plain(popup.inputCells({ native_id: "L9", company_name: "A", city: "Pune" })), ["L9", "A", "", "", "Pune", ""]);
  // Every file also says where the row's website came from.
  assert.deepStrictEqual(plain(vm.runInContext("BASE_COLUMNS", popup)),
    ["native_id", "company_name", "country", "state", "city", "website", "website_source"]);
  assert.deepStrictEqual(plain(popup.baseCells({ company_name: "A", website: "a.com", website_source: "found" })),
    ["", "A", "", "", "", "a.com", "found"]);
  // A project made before the website stage existed still exports.
  assert.deepStrictEqual(plain(popup.baseCells({ company_name: "A" })), ["", "A", "", "", "", "", ""]);
});

test("CSV output quotes every cell and neutralises formula-like values", () => {
  const csv = popup.toCsv(["a", "b"], [["=SUM(1)", 'say "hi"']]);
  assert.strictEqual(csv, `"a","b"\n"'=SUM(1)","say ""hi"""`);
});
