/**
 * store.js - how a project is laid out in chrome.storage.local.
 *
 * A project is stored in PIECES of CHUNK_SIZE companies, not as one record.
 * Real input files run to 50,000+ companies, and a single record that size
 * breaks twice over:
 *   - creating the project: Chrome refuses any extension message over 64 MB,
 *     so handing the whole list from the popup to background.js failed
 *     (silently) before a single company was searched;
 *   - running it: every batch result rewrote the entire record, and the popup
 *     re-read all of it every 3 seconds.
 * In pieces, the popup writes the list straight into storage itself, the
 * engine only ever reads and rewrites the one piece a batch's companies live
 * in, and the popup polls a small summary.
 *
 * Only the columns the extension uses are kept from the input file (native
 * id, company name, website, city, state, country, plus a combined address
 * when there is no city/state/country) - the rest of a wide CSV is dropped
 * at import. Results are joined back to the original file on native_id.
 *
 *   arfProject_<pid>     -> meta: name, settings, detected columns, counts, and
 *                           per-piece counts (chunkCounts) so the engine can
 *                           find pending companies without reading every piece
 *   arfChunk_<pid>_<n>   -> the companies of piece n (id, name, website,
 *                           location, status, results)
 *
 * Company ids are "r<position>", so the piece a company lives in is simply
 * its position / CHUNK_SIZE - no lookup table needed.
 *
 * Loaded by background.js (importScripts), popup.html (<script>) and the
 * tests (require), hence the globalThis / module.exports pair at the bottom.
 */

const ARF_STORE = (() => {
  const CHUNK_SIZE = 500;
  const STATUSES = ["pending", "found", "blocked", "not_found"];

  const metaKey = (pid) => `arfProject_${pid}`;
  const chunkKey = (pid, n) => `arfChunk_${pid}_${n}`;
  const PROJECT_ID_RE = /^proj_[a-z0-9_]+$/;

  function newProjectId() {
    return `proj_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function chunkOfId(id) {
    const position = Number(String(id).slice(1));
    return Number.isInteger(position) && position >= 0 ? Math.floor(position / CHUNK_SIZE) : -1;
  }

  function emptyCounts() {
    return { pending: 0, found: 0, blocked: 0, not_found: 0 };
  }

  function countsOfItems(items) {
    const counts = emptyCounts();
    for (const it of items) counts[it.status] = (counts[it.status] || 0) + 1;
    return counts;
  }

  function sumCounts(list) {
    const total = emptyCounts();
    for (const c of list) for (const s of STATUSES) total[s] += (c && c[s]) || 0;
    return total;
  }

  // Everything kept per company.
  function leanItem(c, position) {
    return {
      id: `r${position}`,
      native_id: c.native_id || "",
      company_name: c.company_name,
      website: c.website || "",
      city: c.city || "",
      state: c.state || "",
      country: c.country || "",
      location: c.location || "",
      status: "pending",
      attempts: 0,
      // Where this row's website came from, and the switch that drives the
      // two-stage run (see needsWebsiteLookup in background.js):
      //   ""      - none in the input, not looked up yet. The company is
      //             searched for its website FIRST, on its own.
      //   "given" - came from the input file.
      //   "found" - the website search found one; it is in `website` above
      //             and is used as the source for the description.
      //   "none"  - searched for and not found (or given up on). The
      //             description falls back to name + location.
      // Once it is anything but "", the row never goes through the website
      // stage again - which is what stops a row that has no findable website
      // from being looked up for ever.
      website_source: c.website ? "given" : "",
      // Tries spent on the website stage, kept apart from `attempts` so a
      // website that cannot be found never counts against the description.
      websiteAttempts: 0,
      description: null,
      // Formal certifications and standards the company states it holds, each
      // once, already capped and cleaned - see sanitizeCertifications in
      // background.js. Read everywhere as `item.certifications || []`, so
      // projects created before this field existed still export.
      certifications: [],
      // [{ entity, entityInList, roles: [{ name, code, inList, types }] }] -
      // see classify in taxonomy.js.
      classifications: [],
    };
  }

  // Splits the parsed companies into storage pieces: [{ n, items }].
  function buildChunks(companies) {
    const chunks = [];
    for (let start = 0, n = 0; start < companies.length; start += CHUNK_SIZE, n++) {
      const slice = companies.slice(start, start + CHUNK_SIZE);
      chunks.push({ n, items: slice.map((c, i) => leanItem(c, start + i)) });
    }
    return chunks;
  }

  // What a project can ask for (see buildPrompt in background.js).
  //
  // THIS BUILD FINDS A DESCRIPTION AND CERTIFICATIONS. DEFAULT_FIELDS is what
  // every project gets: the popup offers no choice and always creates projects
  // with it, so needsClassification() below is always false and only the short
  // description/certifications question is ever sent to Google.
  //
  // ALL_FIELDS also lists the entity/role/business-type fields the engine
  // understands. That machinery (buildFullPrompt in background.js, the whole
  // of taxonomy.js, the on_list/new exports in popup.js) is intact but
  // DORMANT - nothing in the UI can reach it. It is kept, rather than deleted,
  // so this stays a one-line change away from the classifying build it was
  // forked from. To re-enable: hand a project fields that include "entities".
  //
  // The ORDER here is the order the question asks its lettered parts in and
  // the order the export's columns come out in. Keep description first.
  const ALL_FIELDS = ["description", "certifications", "entities", "roles", "businessType"];
  const DEFAULT_FIELDS = ["description", "certifications"];
  const FIELD_LABELS = {
    description: "Description", certifications: "Certifications",
    entities: "Entities", roles: "Roles", businessType: "Business type",
  };

  // The fields that only the long entity/role question can answer. Listed
  // explicitly rather than as "anything but description": certifications are
  // asked for in the SHORT question alongside the description, and testing for
  // "not description" would wrongly send a certifications project down the
  // 10,000-character classifying path.
  const CLASSIFICATION_FIELDS = ["entities", "roles", "businessType"];

  // Known fields only, in ALL_FIELDS order; nothing (or nothing valid) falls
  // back to DEFAULT_FIELDS.
  function normalizeFields(fields) {
    const picked = Array.isArray(fields) ? ALL_FIELDS.filter((f) => fields.includes(f)) : [];
    return picked.length ? picked : DEFAULT_FIELDS.slice();
  }

  function needsClassification(fields) {
    return normalizeFields(fields).some((f) => CLASSIFICATION_FIELDS.includes(f));
  }

  return {
    CHUNK_SIZE, STATUSES, PROJECT_ID_RE, ALL_FIELDS, DEFAULT_FIELDS, CLASSIFICATION_FIELDS, FIELD_LABELS,
    normalizeFields, needsClassification,
    metaKey, chunkKey, newProjectId, chunkOfId,
    emptyCounts, countsOfItems, sumCounts, leanItem, buildChunks,
  };
})();

globalThis.ARF_STORE = ARF_STORE;
if (typeof module !== "undefined") module.exports = ARF_STORE;
