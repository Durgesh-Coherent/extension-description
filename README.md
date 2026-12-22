# Nutraceutical Description & Certification Finder (Chrome extension)

Takes a CSV of companies - built for a nutraceutical supply chain, but it
assumes no industry and works on any list - and, for each one, finds:

- **description**: 2-3 sentences on what the company actually does - its main
  products or services and who it sells to
- **certifications**: the formal certifications and standards the company
  *states* it holds - ISO 9001, ISO 14001, ISO 45001, CE, ISO 22000,
  FSSC 22000, HACCP, GMP, FSSAI, US FDA registration, Halal, Kosher,
  Organic and the like
- **website**, for rows that don't have one: searched for first, on its own,
  and then used as the source for that company's description

Those are the only two things it looks for, and it asks for both in one
question. It asks Google's AI answer one carefully-structured question per
batch of companies, reads the reply off the page, and writes the results back
to a CSV.

The certification part is ported from the sibling `agri-contact-finder/`
extension (its prompt, its answer parsing and its cleaning rules).

## Two stages, so a found website is actually used

A row with no website is searched for its website **first, in its own
search**. Only then is that company asked about - and the website found is
named as the source in that second question. That ordering is the whole
point: asking for the website and the description in one breath would have
the description written from the name alone, with the website along for the
ride.

```
row has a website  ->  description question straight away
row has none       ->  WEBSITE question  ->  website found  ->  description question
                                          \-> nothing found ->  description question
                                                                (name + location)
```

A website that cannot be found is **not a failure** - the company is still
described, from its name and location, exactly as before. It is tried twice
and then given up on, and that costs the description nothing: the two stages
count their tries separately.

What comes back is validated before it is stored, because the failure mode
here is not a broken answer but a well-formed address belonging to somebody
else. The address is reduced to a bare host (`https://www.x.in/about` ->
`x.in`), and directories, marketplaces, company-data sites and social pages
are rejected outright - IndiaMART, TradeIndia, Justdial, Alibaba, LinkedIn,
Facebook, Crunchbase, Wikipedia and the like. They are what an AI reaches for
when a company has no site of its own, and accepting one would send the next
question off to describe IndiaMART. Anything rejected leaves the row with no
website, which is the honest outcome.

Every download carries a **`website_source`** column saying which happened:

| Value | Meaning |
|---|---|
| `given` | the website came from your file |
| `found` | the website search found it |
| `none` | searched for and not found - **this row's description came from its name and location alone, so check these first** |

**The question names no industry.** This is built for a list that runs the
length of a supply chain, where many companies serve several sectors at once
(a filling-machine maker selling to supplements, food and cosmetics alike) and
some belong to none of them. An earlier version opened with "I will list N
nutraceutical-sector companies"; the AI read that as a hint and used it, both
when choosing between same-named companies and when deciding how to describe
a borderline one. Now each company is described as it actually is, whatever
industry that turns out to be, and one serving several is said to serve
several. See `promptIntro` in [background.js](background.js).

The trade-off is accepted deliberately: naming a sector was also free
disambiguation for rows that have only a company name. The website stage
above is what buys that back - and better, because a domain identifies one
company exactly where a sector only narrows the field.

It runs on the same engine as the sibling `ai-mode-scraper/` and
`agri-role-finder/` extensions (projects, batches, delays, several tabs,
CAPTCHA pause). Only the question asked and the results differ.

> **Certifications are what the company claims, not an audit.** The AI cannot
> verify a certificate, and asking it to would invite invention. What this
> column is worth is "the company says it is FSSC 22000 certified" - a
> lead-qualification fact. Verify anything you act on.

> **Forked from Agri Role Finder.** That version also classified each company
> into a fixed list of 49 entities and 240 roles with a business type per
> role. That machinery is still in the code ([taxonomy.js](taxonomy.js),
> `buildFullPrompt` in [background.js](background.js), `exportClassified` in
> [popup.js](popup.js)) but is **dormant and unreachable**. See
> `DEFAULT_FIELDS` in [store.js](store.js) for the one place that decides
> this, and **Re-enabling classification** at the bottom.

## Setup

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick the folder that contains `manifest.json`.
4. Pin the extension icon.

## Input CSV

Columns are detected by meaning, not exact spelling. The popup shows which
column it used for each field ("Columns used: ..."), so check that before a
long run.

| Field | Recognised headers (any case, spaces/underscores ignored) |
|---|---|
| native id | native id, id, record id, lead id, company id ... |
| company name (**required**) | company name, company, business name, organisation, firm, name ... |
| website | website, company website, url, domain, homepage ... |
| city / state / country | city, town / state, province, region / country, nation |
| location | location, address (used only if there's no city/state/country) |

- **If a row has a website**, the AI is told to use it as the main source.
- **If not**, it identifies the company by name and location.
- Values like `N/A`, `-` or `none` count as empty.
- **Only these columns are kept.** Any other columns in your file are
  ignored. To see them next to the results, join the results back to your
  file on `native_id`.
- **Big files are fine.** A 50,000-company file is saved in pieces of 500,
  with an "Importing ... of ..." counter. **Keep the popup open until it
  finishes.** If it gets closed half-way, nothing half-imported is left
  behind: just create the project again.

## How it works, step by step

1. **+ New**: name the project and choose the CSV.
2. **Start**: it takes 3 companies at a time ("Companies per search") and
   asks Google one question about all 3. The question is short (~1,700
   characters) and demands a strict answer format:
   ```
   COMPANY 1
   DESCRIPTION: ...
   CERTIFICATIONS: ISO 22000; FSSAI; Halal
   COMPANY 2
   DESCRIPTION: ...
   CERTIFICATIONS: NONE
   END OF ANSWERS
   ```
3. **If the normal page shows no AI Overview, it clicks the AI Mode tab** and
   asks there instead (see **When things go wrong**).
4. It reads the answer. Each `COMPANY <number>` block is matched to its
   company by number, so if the AI skips one company, the others still go to
   the right rows.
5. It waits a random 8-15 seconds, then does the next 3.
6. **CAPTCHA**: the run pauses and brings that tab to the front. You solve
   it, and the run continues by itself. It never solves one for you. See
   **When things go wrong** below for the details.

A company counts as **found** when **either** a description **or** at least
one certification came back - each label is read on its own, so a company with
one and not the other is a real result with one empty cell, never a skipped
company. `NONE` (and the dozen other ways an AI says "I don't know") counts as
nothing for that field. Only a company with neither is not found, and it still
keeps whatever did come back.

Certifications are cleaned before they are stored: each kept once ignoring
case, at most 10 per company, long sentences cut, and any `;` inside a value
turned into a `,` so the cell can be split on `;` safely.

### Why the short question matters

The question this build sends is about a fifth the length of the classifying
version's. Two practical effects:

- Google returns an **AI Overview more often** on the normal results page, so
  the fallback to AI Mode is needed less.
- It uses **less of Google's daily AI-answer allowance**, so the "request
  limit for AI responses" pause happens later and less often.

It also means far more companies fit in one search link, so "Companies per
search" is now limited by answer quality, not by URL length.

## When things go wrong

| Situation | What the extension does |
|---|---|
| **Google shows its CAPTCHA page** ("unusual traffic") | Pauses the whole run, brings that tab to the front, and waits. Once you solve it, Google sends the tab back to the search, the search runs, and the whole run resumes by itself. If Google lands the tab somewhere else (e.g. its home page), the extension re-opens the search itself. |
| **CAPTCHA page shows "400. That's an error"** instead of a CAPTCHA | Google's CAPTCHA page carries the whole search in its own address, and a very long one doesn't fit. The extension sends the tab to a short search (`nutraceutical companies`), where Google shows a normal CAPTCHA. After you solve it, the tab goes on to the real search by itself. The short search is never read as an answer. |
| **CAPTCHA right on the results page** | Same: pauses, waits for you, resumes. |
| **Google's cookie-consent page** ("Before you continue") | Same as a CAPTCHA: answer it once in that tab and the run continues. |
| **CAPTCHA not solved within 10 minutes** | Those companies are marked blocked and the run stays paused. **Resume** searches them again. **If you solve the CAPTCHA later anyway, that counts as Resume:** the run continues by itself. |
| **Google's AI limit**: "You've reached the request limit for AI responses at the moment" | Google caps how many AI answers one account gets in a while; heavy use (many tabs) reaches it. The run **pauses**, and the batch goes back in the queue with **no try counted**. It **resumes by itself** after a cool-down: 5 min, or 10, 20, 40, then 60 if the limit is hit again straight away, going back to 5 once answers come through. The popup shows when it will resume. Click **Resume** to try sooner. Fewer tabs (1-2) makes this much less likely. |
| **No AI Overview at all**, just normal search results (or "No results found") | After **15 seconds** with no AI Overview, it **clicks the page's "AI Mode" tab**, the same as you would by hand, and reads the answer there. It's the same question and the same checks. If AI Mode gives nothing either, it reloads once, then moves on. Those companies get one more try later, in a different batch. These pages never pause the run. |
| **Empty answer, or Google says "Something went wrong"** | Reloads that search once. |
| **The AI skips a company** in its answer | The company goes back in the queue once and is asked again in a later batch, alongside different companies. Only after a second miss is it recorded not found. |
| **The AI says NONE** (it has no information) | Recorded not found straight away. The AI looked and didn't know, so asking again rarely helps. |
| **A tab gets stuck** (page didn't load, internet blip) | After a few minutes it's given up on. Its companies count one missed try (as above) and the run moves on. |
| **Several searches in a row fail completely** (4): the page never loads, or Google's AI answer can't be read | The run **pauses** instead of marking the whole list not found, so you can check what's wrong (internet down, Google changed its page). Click Resume once it's fixed. |
| **Google folds the answer behind "Show more"** | Clicks it (only buttons, never links), and also reads the hidden text. |
| **You close a worker tab** mid-search | Nothing is lost: its companies stay queued and get a new tab. If it was the CAPTCHA tab, the run stays paused until Resume. |
| **Chrome restarts, or the extension is reloaded,** mid-run | The run is paused with a message. **Resume** continues exactly where it stopped. |
| **Stop** mid-search | The tabs close. Companies that were being searched stay queued for the next Start. |

## Downloads

One row per company. Every file has the same columns, whatever your input
file called them:

`native_id, company_name, country, state, city, website, website_source`,
then `description, certifications`. For a row whose website was found, the
`website` column holds it - so the file is also how you get those websites
back out.

Several certifications in one cell are separated by `;`, the same way roles
are in the sibling extension.

| File | What's in it |
|---|---|
| `results.csv` | Every company a description or a certification came back for |
| `not_found.csv` | Neither came back. Both columns are there and will usually be empty |
| `needs_review.csv` | Blocked by a CAPTCHA nobody solved |

**Retry not-found rows** re-queues every not-found company for another try
(stop the project first).

## Settings

- **Companies per search** (default 3, no maximum): more means fewer
  searches, so it's faster and uses fewer of Google's AI answers. But the
  answer gets longer, so the AI is more likely to cut it short or skip a
  company; skipped companies get their second try in a later batch. Very
  large numbers are fitted automatically to what one Google search link can
  carry.
- **Concurrent tabs** (default 1): more is faster but sends more traffic
  to Google, so there's a higher risk of a CAPTCHA and of reaching Google's
  limit for AI answers. **1-2 is recommended**, since AI Mode answers count
  towards that limit.
- **Delay min/max**: the wait between searches. Shorter is faster but
  riskier.

## Things to know

- **The AI can be wrong.** Treat descriptions and certifications as a strong
  first pass, not checked facts - especially for small or similarly-named
  companies. A certification is only ever what the company is said to claim.
- **A wrong row is usually the wrong COMPANY, not a made-up one.** With no
  website and no location, the AI identifies a name by whichever company is
  most prominent for it - which may be a same-named firm in another country.
  The description it writes will be real, accurate and about the wrong
  business. A `website` in the input is the single best defence.
- **Google changes its AI answers without notice.** If results suddenly drop
  off, the answer format probably changed. The places to adjust are
  `parseAnswer` in [content.js](content.js) and `buildDescriptionPrompt` in
  [background.js](background.js).
- Everything stays in your browser. The only site it talks to is google.com.

## Changing the question

The wording lives in [background.js](background.js):

- `promptIntro` - how the companies are introduced. It deliberately names no
  industry; if your list is confined to one sector and you want that hint back
  as a disambiguator, this is the single place to add it.
- `DESCRIPTION_TASK_BODY` - what a description should contain.
- `CERTIFICATIONS_TASK_BODY` - which schemes to look for. The example list is
  the strongest lever here: it shows the AI both the granularity wanted (short
  scheme names, not sentences) AND, implicitly, what kind of company it is
  looking at. Keep it spread across the industries in your list; a list of
  food schemes alone quietly reintroduces sector bias.
- `buildDescriptionPrompt` - how those parts are assembled. It composes the
  question from whichever fields a project asked for, so a one-field project
  still gets a correctly lettered, self-consistent question.

If you change a label (`CERTIFICATIONS:`), change `CERTIFICATIONS_RE` in
[content.js](content.js) with it - the question and the reader have to agree.

Then click the reload icon on the extension in `chrome://extensions`.

## Re-enabling classification

The entity/role/business-type code from Agri Role Finder is still present and
still covered by tests, just unreachable. To bring it back, hand projects
fields that include `"entities"` - the single lever is `DEFAULT_FIELDS` in
[store.js](store.js), plus `chosenFields()` in [popup.js](popup.js) and the
tick boxes and the two export buttons that were removed from
[popup.html](popup.html).

## Tests

Offline checks of the answer parsing (including every certification shape
Google has been seen to return), the cleaning rules, CSV reading, the export,
the list matching (dormant path), and the run engine in every situation in
**When things go wrong** above (a fake Chrome stands in for the browser;
nothing contacts Google):

```
node --test tests/*.test.js
```
