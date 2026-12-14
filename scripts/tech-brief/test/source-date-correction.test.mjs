// Source-date corrections (corrections.mjs, the date resolver in validate.mjs
// and html.mjs, and their use in publish.mjs and the preview), offline.
//
// The case: a publisher's page gives a bare JSON-LD datePublished that is the
// UTC calendar day, and the exact publication instant with its offset in
// <meta name="published_time">; the visible date is the local day before.
// Research recorded the bare date. An editor may correct sourcePublishedOn to
// the publisher's own day, and only that, with explicit, quoted, verifiable
// evidence; every existing date rule still applies. Pages are synthetic and
// served by a fake fetcher.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  CORRECTIONS_FORMAT,
  correctionsDigest,
  parseCorrections,
  renderCorrections,
} from "../corrections.mjs";
import { extractArticle } from "../html.mjs";
import { buildPreview, previewProblems, renderPreview } from "../preview.mjs";
import {
  EMPTY_EDITION,
  PublishError,
  contentDigest,
  preparePublication,
  publicEdition,
  serializeEdition,
} from "../publish.mjs";
import {
  REHEARSAL_RUN_ID,
  fixtureFetcher,
  rehearsalClock,
  rehearsalResult,
} from "../rehearsal.mjs";
import { loadConfig } from "../research.mjs";
import {
  addDays,
  loadSourcePolicy,
  resolvePublishedDate,
} from "../validate.mjs";

const config = await loadConfig();
// TEST-ONLY approved copy of the source lists.
const APPROVED = Object.freeze({
  ...(await loadSourcePolicy(new URL("../sources.json", import.meta.url))),
  status: "approved",
});
const EDITION = "2026-10-24";
const NOW = rehearsalClock(EDITION);
const HANDOFF = Object.freeze({
  reservationId: "gh-9100000001-1",
  researchRunId: REHEARSAL_RUN_ID,
  workflowRunId: 9100000001,
  runAttempt: 1,
  artifactId: 4100000001,
  bundleDigest: "ab".repeat(32),
});
// 20:00 Eastern (EDT, -04:00) on the 22nd is 00:00 UTC on the 23rd.
const UTC_DAY = "2026-10-23"; // what research recorded (rehearsal s1 date)
const LOCAL_DAY = "2026-10-22"; // the publisher's day
const INSTANT = `${LOCAL_DAY}T20:00:17-0400`;
const VISIBLE = "October 22, 2026";
const GAMMA_QUOTE =
  "On three large monorepos used for benchmarking, repeated checks after small edits completed up to four times faster.";
const REVISED_WHY = {
  en: "Developers working in large monorepos can rerun checks after small edits up to four times faster, which shortens local feedback.",
  fr: "Les développeurs qui travaillent dans de grands monodépôts peuvent relancer les vérifications après de petites modifications jusqu’à quatre fois plus vite, ce qui raccourcit le retour en local.",
};

/**
 * The rehearsal result with story s1's page rewritten in the publisher's
 * layout: bare JSON-LD date, offset meta, visible date in the article.
 */
function result({
  jsonLd = UTC_DAY,
  meta = `<meta name="published_time" content="${INSTANT}">`,
  visible = VISIBLE,
  tag = "div",
} = {}) {
  const { pages, report, draft } = rehearsalResult(EDITION);
  const r = {
    pages,
    report: structuredClone(report),
    draft: structuredClone(draft),
  };
  const s1 = r.draft.stories[0];
  assert.equal(s1.sourcePublishedOn, UTC_DAY);
  const ld = jsonLd
    ? `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": "BlogPosting", headline: s1.sourceHeadline, datePublished: jsonLd })}</script>`
    : "";
  r.pages.set(
    s1.url,
    r.pages
      .get(s1.url)
      .replace(/<meta property="article:published_time"[^>]*>/, `${ld}${meta}`)
      .replace("</h1>", `</h1>${visible ? `<${tag}>${visible}</${tag}>` : ""}`),
  );
  return r;
}

const originalDigest = (draft) =>
  contentDigest(serializeEdition(publicEdition(draft)));
const DATE_EVIDENCE = (r, quote = VISIBLE, url = r.draft.stories[0].url) => ({
  url,
  quote,
});
const redate = (r, change = {}) => ({
  storyId: "s1",
  action: "revise",
  reasons: ["SOURCE_DATE"],
  note: "The publisher dates the article to its own day; research recorded the UTC day of the same instant.",
  evidence: [DATE_EVIDENCE(r)],
  sourcePublishedOn: LOCAL_DAY,
  ...change,
});
const reviseWhy = (r) => ({
  storyId: "s3",
  action: "revise",
  reasons: ["WHY_IT_MATTERS"],
  note: "The original why-it-matters did not say who benefits.",
  evidence: [{ url: r.draft.stories[2].url, quote: GAMMA_QUOTE }],
  text: {
    en: { whyItMatters: REVISED_WHY.en },
    fr: { whyItMatters: REVISED_WHY.fr },
  },
});

/** A corrections document for `r`, as file text. */
function correctionsText(r, corrections, { basis = {}, ...top } = {}) {
  return `${JSON.stringify(
    {
      format: CORRECTIONS_FORMAT,
      edition: EDITION,
      basis: {
        researchRunId: HANDOFF.researchRunId,
        workflowRunId: HANDOFF.workflowRunId,
        runAttempt: HANDOFF.runAttempt,
        artifactId: HANDOFF.artifactId,
        bundleDigest: HANDOFF.bundleDigest,
        originalDigest: originalDigest(r.draft),
        ...basis,
      },
      corrections,
      ...top,
    },
    null,
    2,
  )}\n`;
}

function contentDir() {
  const dir = mkdtempSync(join(tmpdir(), "tb-source-date-"));
  writeFileSync(join(dir, "latest.json"), serializeEdition(EMPTY_EDITION));
  return dir;
}
const snapshot = (dir) =>
  Object.fromEntries(
    readdirSync(dir, { recursive: true })
      .map(String)
      .sort()
      .map((name) => {
        try {
          return [name, readFileSync(join(dir, name), "utf8")];
        } catch {
          return [name, "<folder>"];
        }
      }),
  );
const prepare = (r, args = {}) =>
  preparePublication({
    report: r.report,
    draft: r.draft,
    policy: APPROVED,
    config,
    fetcher: fixtureFetcher(r.pages),
    contentDir: contentDir(),
    now: NOW,
    trigger: "manual",
    handoff: HANDOFF,
    ...args,
  });
async function errorOf(promise) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof PublishError) return error;
    throw error;
  }
  return { code: "NO_ERROR", message: "", details: {} };
}
const check = (r, corrections) =>
  errorOf(
    prepare(r, {
      write: false,
      corrections: correctionsText(r, corrections),
    }),
  );

// --- Root cause: the date resolver ---------------------------------------------------------

test("a bare date and the publisher's offset instant: the instant decides the consistent days", () => {
  const r = result();
  const article = extractArticle(r.pages.get(r.draft.stories[0].url));
  assert.deepEqual(
    article.dateCandidates.map((c) => c.source),
    ["jsonld.datePublished", "meta.published_time"],
  );
  const published = resolvePublishedDate(article);
  assert.equal(published.source, "meta.published_time");
  assert.equal(published.date, LOCAL_DAY); // Eastern day
  assert.deepEqual(published.dates, [LOCAL_DAY, UTC_DAY]); // + the UTC day
  assert.deepEqual(published.conflicts, []);

  // Without the offset meta (the page as the extractor read it before), only
  // the bare date is known and the publisher's day is not accepted.
  const bare = extractArticle(
    result({ meta: "" }).pages.get(r.draft.stories[0].url),
  );
  assert.deepEqual(resolvePublishedDate(bare).dates, [UTC_DAY]);

  // A bare date that no time zone explains is still a conflict.
  const conflicting = resolvePublishedDate(
    extractArticle(
      result({ jsonLd: addDays(UTC_DAY, -3) }).pages.get(
        r.draft.stories[0].url,
      ),
    ),
  );
  assert.deepEqual(conflicting.conflicts, [
    `jsonld.datePublished=${addDays(UTC_DAY, -3)}`,
  ]);

  // Pages whose first strong date already carries an instant are unchanged.
  const timed = resolvePublishedDate({
    dateCandidates: [
      { source: "jsonld.datePublished", value: "2026-10-20T19:34:24.000Z" },
      { source: "meta.published_time", value: "2026-10-20T15:34:24-0400" },
    ],
  });
  assert.equal(timed.source, "jsonld.datePublished");
  assert.deepEqual(timed.dates, ["2026-10-20"]);
  // A time without a zone never becomes the primary date over a bare date.
  const ambiguous = resolvePublishedDate({
    dateCandidates: [
      { source: "jsonld.datePublished", value: "2026-10-20" },
      { source: "meta.date", value: "2026-10-19T22:00:00" },
    ],
  });
  assert.equal(ambiguous.source, "jsonld.datePublished");
  assert.equal(ambiguous.ambiguous, false);
});

// --- Valid corrections ---------------------------------------------------------------------

test("a supported source-date correction changes only sourcePublishedOn, in the preview and the published edition", async () => {
  const r = result();
  const before = JSON.stringify({ report: r.report, draft: r.draft });
  const uncorrected = await prepare(r, { write: false });
  // The recorded date still passes: the uncorrected edition is unaffected.
  assert.equal(uncorrected.status, "checked");
  assert.deepEqual(uncorrected.dropped, []);
  assert.equal(uncorrected.contentDigest, originalDigest(r.draft));

  const text = correctionsText(r, [redate(r)]);
  const corrected = await prepare(r, { write: false, corrections: text });
  assert.equal(corrected.status, "checked");
  assert.deepEqual(corrected.dropped, []);
  // The authenticated research result is never modified.
  assert.equal(JSON.stringify({ report: r.report, draft: r.draft }), before);

  const a = JSON.parse(uncorrected.text);
  const b = JSON.parse(corrected.text);
  assert.equal(a.stories[0].sourcePublishedOn, UTC_DAY);
  assert.equal(b.stories[0].sourcePublishedOn, LOCAL_DAY);
  b.stories[0].sourcePublishedOn = UTC_DAY;
  assert.deepEqual(b, a); // nothing else changed, in any story
  assert.notEqual(corrected.contentDigest, uncorrected.contentDigest);

  // Provenance and the before/after audit.
  assert.deepEqual(corrected.corrections, {
    correctionsDigest: correctionsDigest(text),
    originalDigest: uncorrected.contentDigest,
    revised: ["s1"],
    excluded: [],
  });
  const [entry] = corrected.correctionReview;
  assert.deepEqual(entry.before, {
    en: {},
    fr: {},
    sourcePublishedOn: UTC_DAY,
  });
  assert.deepEqual(entry.after, {
    en: {},
    fr: {},
    sourcePublishedOn: LOCAL_DAY,
  });
  assert.deepEqual(entry.reasons, ["SOURCE_DATE"]);
  const audit = renderCorrections(
    corrected.corrections,
    corrected.correctionReview,
  );
  assert.match(audit, new RegExp(`Source published on BEFORE: ${UTC_DAY}`));
  assert.match(audit, new RegExp(`Source published on AFTER:  ${LOCAL_DAY}`));

  // The editorial preview shows the corrected date and the audit.
  const payload = buildPreview({
    outcome: corrected,
    handoff: HANDOFF,
    now: NOW,
  });
  assert.deepEqual(previewProblems(payload), []);
  const shown = renderPreview(payload);
  assert.match(
    shown,
    new RegExp(`Rehearsal Source Alpha; source published on ${LOCAL_DAY}`),
  );
  assert.match(
    shown,
    new RegExp(`Content digest to approve: ${corrected.contentDigest}`),
  );
  assert.match(shown, /Source published on AFTER: {2}2026-10-22/);

  // Publishing with the approved corrected digest writes exactly that content.
  const dir = contentDir();
  const ok = await prepare(r, {
    contentDir: dir,
    corrections: text,
    approvedDigest: corrected.contentDigest,
    requireApproval: true,
  });
  assert.equal(ok.status, "prepared");
  const latest = readFileSync(join(dir, "latest.json"), "utf8");
  assert.equal(latest, corrected.text);
  assert.equal(JSON.parse(latest).stories[0].sourcePublishedOn, LOCAL_DAY);
  assert.equal(
    readFileSync(join(dir, "editions", `${EDITION}.json`), "utf8"),
    corrected.text,
  );
});

test("a date correction combines with a bilingual text revision of the same story, and with other stories' corrections", async () => {
  const r = result();
  const s1 = r.draft.stories[0];
  const quote =
    "The company said the decoder now refuses to emit tokens that would break the schema, so responses always parse.";
  const both = redate(r, {
    reasons: ["CLARITY", "SOURCE_DATE"],
    evidence: [{ url: s1.url, quote }, DATE_EVIDENCE(r)],
    text: {
      en: { whyItMatters: `${s1.en.whyItMatters} Responses always parse.` },
      fr: {
        whyItMatters: `${s1.fr.whyItMatters} Les réponses sont toujours analysables.`,
      },
    },
  });
  const out = await prepare(r, {
    write: false,
    corrections: correctionsText(r, [both, reviseWhy(r)]),
  });
  assert.equal(out.status, "checked", out.message);
  const pub = JSON.parse(out.text);
  assert.equal(pub.stories[0].sourcePublishedOn, LOCAL_DAY);
  assert.equal(pub.stories[0].en.whyItMatters, both.text.en.whyItMatters);
  assert.equal(pub.stories[0].fr.whyItMatters, both.text.fr.whyItMatters);
  assert.equal(pub.stories[2].en.whyItMatters, REVISED_WHY.en);
  assert.equal(
    pub.stories[2].sourcePublishedOn,
    r.draft.stories[2].sourcePublishedOn,
  );
  assert.equal(
    pub.stories[1].sourcePublishedOn,
    r.draft.stories[1].sourcePublishedOn,
  );
  assert.deepEqual(out.corrections.revised, ["s1", "s3"]);
  assert.equal(out.correctionReview[0].after.sourcePublishedOn, LOCAL_DAY);
  // A text-only revision's audit carries no date fields.
  assert.deepEqual(Object.keys(out.correctionReview[1].after), ["en", "fr"]);
});

// --- Invalid dates ---------------------------------------------------------------------------

test("malformed, out-of-window and unchanged dates are refused before anything is fetched", async () => {
  const r = result();
  let fetches = 0;
  const counting = {
    fetchArticle: async (url) => {
      fetches++;
      return fixtureFetcher(r.pages).fetchArticle(url);
    },
  };
  const invalid = [
    "2026-10-32",
    "2026-02-30",
    "2026/10/22",
    "22 October 2026",
    "2026-10-22T20:00:17-04:00",
    "",
    20261022,
    null,
    addDays(EDITION, -8), // before the window
    addDays(EDITION, 1), // after the window (and the edition)
  ];
  for (const value of invalid) {
    const error = await errorOf(
      prepare(r, {
        write: false,
        fetcher: counting,
        corrections: correctionsText(r, [
          redate(r, { sourcePublishedOn: value }),
        ]),
      }),
    );
    assert.equal(error.code, "CORRECTIONS_INVALID", String(value));
    assert.match(error.message, /sourcePublishedOn/, String(value));
  }
  const same = await errorOf(
    prepare(r, {
      write: false,
      fetcher: counting,
      corrections: correctionsText(r, [
        redate(r, {
          sourcePublishedOn: UTC_DAY,
          evidence: [DATE_EVIDENCE(r, "October 23, 2026")],
        }),
      ]),
    }),
  );
  assert.equal(same.code, "CORRECTION_NOOP");
  assert.equal(fetches, 0);
});

test("an in-window date the publisher's metadata does not support is refused (DATE_MISMATCH)", async () => {
  // The page states the wrong day visibly, but its metadata says otherwise.
  const r = result({ visible: "October 21, 2026" });
  const error = await check(r, [
    redate(r, {
      sourcePublishedOn: "2026-10-21",
      evidence: [DATE_EVIDENCE(r, "October 21, 2026")],
    }),
  ]);
  assert.equal(error.code, "CORRECTION_UNSUPPORTED");
  assert.match(error.message, /DATE_MISMATCH/);
});

// --- Insufficient evidence --------------------------------------------------------------------

test("a date correction needs SOURCE_DATE, and a quote from the story's own page stating the date", async () => {
  const r = result();
  const other = r.draft.stories[1].url;
  const cases = [
    // [name, correction, expected code]
    [
      "no SOURCE_DATE reason",
      redate(r, { reasons: ["FACTUAL_ACCURACY"] }),
      "CORRECTIONS_INVALID",
    ],
    [
      "SOURCE_DATE without a date",
      (({ sourcePublishedOn, ...c }) => ({ ...c, text: reviseWhy(r).text }))(
        redate(r),
      ),
      "CORRECTIONS_INVALID",
    ],
    [
      "SOURCE_DATE on an exclusion",
      { ...redate(r, { action: "exclude" }) },
      "CORRECTIONS_INVALID",
    ],
    ["no evidence", redate(r, { evidence: [] }), "CORRECTIONS_INVALID"],
    [
      "a quote without the date",
      redate(r, {
        evidence: [
          DATE_EVIDENCE(
            r,
            "The company said the decoder now refuses to emit tokens",
          ),
        ],
      }),
      "CORRECTION_DATE_EVIDENCE",
    ],
    [
      "a quote stating another date",
      redate(r, { evidence: [DATE_EVIDENCE(r, "October 23, 2026")] }),
      "CORRECTION_DATE_EVIDENCE",
    ],
    [
      "the date quoted from another page",
      redate(r, { evidence: [DATE_EVIDENCE(r, VISIBLE, other)] }),
      "CORRECTION_DATE_EVIDENCE",
    ],
    [
      "an update date",
      redate(r, { evidence: [DATE_EVIDENCE(r, `Updated ${VISIBLE}`)] }),
      "CORRECTION_DATE_EVIDENCE",
    ],
  ];
  for (const [name, correction, code] of cases)
    assert.equal((await check(r, [correction])).code, code, name);
});

test("the quoted date must be on the live page, and the page's metadata must be authoritative", async () => {
  // The quote is not on the page.
  const missing = result({ visible: "" });
  const notFound = await check(missing, [redate(missing)]);
  assert.equal(notFound.code, "CORRECTION_UNSUPPORTED");
  assert.match(
    notFound.message,
    /CORRECTION_QUOTE_NOT_FOUND:s1\.evidence\[0\]/,
  );

  // A visible date alone cannot override the metadata (no offset instant).
  const bare = result({ meta: "" });
  const mismatch = await check(bare, [redate(bare)]);
  assert.equal(mismatch.code, "CORRECTION_UNSUPPORTED");
  assert.match(mismatch.message, /DATE_MISMATCH/);

  // A page with no date metadata: a visible <time> date is weak evidence. It
  // passes the recheck (with DATE_WEAK_SOURCE) but cannot justify a correction.
  const weak = result({ jsonLd: "", meta: "", tag: "time" });
  const weakPage = extractArticle(weak.pages.get(weak.draft.stories[0].url));
  assert.equal(resolvePublishedDate(weakPage).weak, true);
  const weakError = await check(weak, [redate(weak)]);
  assert.equal(weakError.code, "CORRECTION_UNSUPPORTED");
  assert.deepEqual(weakError.details.dropped, []);
  assert.match(
    weakError.message,
    /CORRECTION_DATE_UNSUPPORTED:s1\.sourcePublishedOn/,
  );

  // A time without a zone is ambiguous evidence.
  const ambiguous = result({
    jsonLd: "",
    meta: `<meta name="published_time" content="${LOCAL_DAY}T20:00:17">`,
  });
  const ambiguousError = await check(ambiguous, [redate(ambiguous)]);
  assert.equal(ambiguousError.code, "CORRECTION_UNSUPPORTED");
  assert.match(ambiguousError.message, /CORRECTION_DATE_UNSUPPORTED/);

  // Conflicting dates on the page (DATE_CONFLICT) are never accepted.
  const conflict = result({ jsonLd: "2026-10-19" });
  const conflictError = await check(conflict, [redate(conflict)]);
  assert.equal(conflictError.code, "CORRECTION_UNSUPPORTED");
  assert.match(conflictError.message, /CORRECTION_DATE_UNSUPPORTED/);
  assert.deepEqual(
    conflictError.details.dropped.map((d) => [d.id, d.reasons]),
    [["s1", ["DATE_CONFLICT"]]],
  );

  // The story's page is unavailable at publication.
  const gone = result();
  gone.pages.delete(gone.draft.stories[0].url);
  const goneError = await check(gone, [redate(gone)]);
  assert.equal(goneError.code, "CORRECTION_UNSUPPORTED");
  assert.match(goneError.message, /CORRECTION_DATE_UNSUPPORTED/);
});

// --- Tampering -------------------------------------------------------------------------------

test("a date correction is bound to the research, the reviewed content and the approved preview", async () => {
  const r = result();
  const text = correctionsText(r, [redate(r)]);
  const preview = await prepare(r, { write: false, corrections: text });
  const dir = contentDir();
  const untouched = snapshot(dir);
  const publish = (corrections, approvedDigest = preview.contentDigest) =>
    errorOf(
      prepare(r, {
        contentDir: dir,
        corrections,
        approvedDigest,
        requireApproval: true,
      }),
    );

  // A document changed after the preview: different content, needs a new review.
  const edited = correctionsText(r, [redate(r), reviseWhy(r)]);
  assert.notEqual(correctionsDigest(edited), correctionsDigest(text));
  assert.equal((await publish(edited)).code, "APPROVAL_MISMATCH");
  // Without the corrections, the corrected digest does not match.
  assert.equal((await publish(null)).code, "APPROVAL_MISMATCH");
  // The corrections need an approved digest, whatever automation says.
  assert.equal(
    (
      await errorOf(
        prepare(r, {
          contentDir: dir,
          corrections: text,
          approvedDigest: null,
        }),
      )
    ).code,
    "APPROVAL_REQUIRED",
  );
  // Bound to the research result and the uncorrected content.
  for (const basis of [
    { originalDigest: "ef".repeat(32) },
    { bundleDigest: "cd".repeat(32) },
    { researchRunId: "run-00000000" },
  ])
    assert.equal(
      (await publish(correctionsText(r, [redate(r)], { basis }))).code,
      "CORRECTION_BASIS",
    );
  // Research whose recorded date differs from what was reviewed is refused.
  const changed = result();
  changed.draft.stories[0].sourcePublishedOn = LOCAL_DAY;
  assert.equal(
    (await errorOf(prepare(changed, { write: false, corrections: text }))).code,
    "CORRECTION_BASIS",
  );
  assert.deepEqual(snapshot(dir), untouched);

  // A preview whose audit and content disagree about the date is refused.
  const payload = buildPreview({
    outcome: preview,
    handoff: HANDOFF,
    now: NOW,
  });
  const tamper = (f) => {
    const p = structuredClone(payload);
    f(p.corrections.stories[0]);
    return previewProblems(p);
  };
  assert.deepEqual(
    tamper(() => {}),
    [],
  );
  assert.deepEqual(
    tamper((e) => (e.after.sourcePublishedOn = "2026-10-21")),
    ["corrections"],
  );
  assert.deepEqual(
    tamper((e) => delete e.before.sourcePublishedOn),
    ["corrections"],
  );
  assert.deepEqual(
    tamper((e) => (e.before.sourcePublishedOn = LOCAL_DAY)),
    ["corrections"],
  );
});

// --- Unchanged behaviour and unauthorised metadata ----------------------------------------

test("no other metadata can be corrected, in any position", async () => {
  const r = result();
  const s1 = r.draft.stories[0];
  const extras = {
    url: `${s1.url}?x=1`,
    publisher: "Another Publisher",
    category: "applied-ai",
    sourceHeadline: "Another headline",
    sourceHeadlineLang: "fr",
    id: "s9",
    publishedOn: "2026-10-26",
    edition: "2026-10-31",
    sourcePublishedOnTime: INSTANT,
  };
  for (const [key, value] of Object.entries(extras)) {
    for (const base of [redate(r), reviseWhy(r)])
      assert.equal(
        (await check(r, [{ ...base, [key]: value }])).code,
        "CORRECTIONS_INVALID",
        key,
      );
    // Not inside the bilingual text either.
    const t = reviseWhy(r);
    t.text.en[key] = String(value);
    t.text.fr[key] = String(value);
    assert.equal(
      (await check(r, [t])).code,
      "CORRECTIONS_INVALID",
      `text.${key}`,
    );
  }
  // The date cannot be smuggled into the text block.
  const inText = reviseWhy(r);
  inText.text.en.sourcePublishedOn = LOCAL_DAY;
  inText.text.fr.sourcePublishedOn = LOCAL_DAY;
  assert.equal((await check(r, [inText])).code, "CORRECTIONS_INVALID");
  // One entry per story: a second entry for s1 is a duplicate.
  assert.equal(
    (await check(r, [redate(r), { ...reviseWhy(r), storyId: "s1" }])).code,
    "CORRECTIONS_INVALID",
  );
  // A revision must change something.
  const { sourcePublishedOn, ...nothing } = redate(r, { reasons: ["CLARITY"] });
  assert.equal((await check(r, [nothing])).code, "CORRECTIONS_INVALID");
});

test("existing text-only and exclusion documents parse and apply exactly as before", async () => {
  const r = result();
  const textOnly = correctionsText(r, [reviseWhy(r)]);
  const doc = parseCorrections(textOnly);
  assert.equal(Object.hasOwn(doc.corrections[0], "sourcePublishedOn"), false);
  const out = await prepare(r, { write: false, corrections: textOnly });
  assert.equal(out.status, "checked");
  assert.deepEqual(Object.keys(out.correctionReview[0].before), ["en", "fr"]);
  assert.doesNotMatch(
    renderCorrections(out.corrections, out.correctionReview),
    /Source published on/,
  );
  const pub = JSON.parse(out.text);
  assert.deepEqual(
    pub.stories.map((s) => s.sourcePublishedOn),
    r.draft.stories.map((s) => s.sourcePublishedOn),
  );
  const exclude = correctionsText(r, [
    {
      storyId: "s2",
      action: "exclude",
      reasons: ["EDITORIAL_JUDGMENT"],
      note: "Out of scope for this edition.",
      evidence: [],
    },
  ]);
  // Exclusions parse unchanged and the story-count rule still applies
  // (three rehearsal stories, minimum three).
  assert.equal(parseCorrections(exclude).corrections[0].action, "exclude");
  assert.equal(
    (await errorOf(prepare(r, { write: false, corrections: exclude }))).code,
    "INSUFFICIENT_STORIES",
  );
});
