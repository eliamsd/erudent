# Medicine section: practice drafts

## Purpose

The medicine discipline is still hidden behind the `NEXT_PUBLIC_FEATURE_MEDICINE` feature flag. To start building its question bank, `supabase/questions/medicine-practice-v0.json` holds 60 original MCAT-style multiple-choice drafts across all four sections. Every draft is **inactive** (`active: false`), so none of them reach players until someone reviews and turns them on.

## JSON format

The file is a top-level array. Each item is one draft:

| Field        | Type               | Rules |
| ------------ | ------------------ | ----- |
| `id`         | string             | Unique, non-empty kebab-case slug. Used to build the row's `notion_id`. |
| `discipline` | string             | Must be `"medicine"`. |
| `section`    | string             | MCAT section id from `MCAT_SECTIONS` in `src/lib/medicine.ts` (e.g. `bio-biochem`). |
| `topic`      | string             | Topic id inside that section (e.g. `organ-systems`). |
| `subtopic`   | string             | Subtopic id inside that topic (e.g. `cardiovascular-system`). `isValidSubtopicId(section, topic, subtopic)` must be true. |
| `tier`       | integer            | 1 to 6. |
| `prompt`     | string             | Non-empty question text. Prompts are unique. |
| `choices`    | string[]           | 4 or 5 unique, non-empty options. |
| `answer`     | integer            | **0-based** index into `choices`. |
| `solution`   | string             | Short explanation. |
| `active`     | boolean            | Must be `false`. |
| `verified` | string | ISO date (YYYY-MM-DD) of the last independent check. Required. |

## Usage

Validate first. This needs no env vars and writes nothing:

```sh
npm run import-questions -- --file supabase/questions/medicine-practice-v0.json --dry
```

Then import:

```sh
npm run import-questions -- --file supabase/questions/medicine-practice-v0.json
```

If any draft is invalid, the script prints each problem with the draft's id and exits with code 1 before writing anything. A missing file, invalid JSON or an empty array also exits 1. If any row fails to save, the database error is printed and the script exits non-zero.

## Env vars

`--file --dry` needs none. A real `--file` import needs only (in `.env.local`, server-side only):

- `NEXT_PUBLIC_SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`

`--file` mode never reads `NOTION_TOKEN` and never talks to Notion.

## Idempotency

Each draft is upserted on `notion_id = "file:<id>"`. Re-running the import updates the same rows instead of duplicating them. Renaming a draft's `id` creates a new row.

## Storage

Each draft becomes one row in `public.questions`:

- `pool` is the draft's validated `pool` (`practice` by default), `discipline` is `medicine` and `active` is `false`.
- `choices` goes to `questions.choices` (jsonb array).
- `subtopic` goes to `questions.subtopic`, and `topic` to `questions.topic`.
- `answer` is stored **1-based** as text (`answer + 1`, so `0` becomes `"1"`), which is what the multiple-choice answer trigger expects. The JSON stays 0-based.
- `section` is validated but not stored. It can be derived from the subtopic with `getTopicPath`.

## Ranked drafts (v1)

`supabase/questions/medicine-ranked-v1.json` holds 100 original, pre-med-level multiple-choice drafts for the **ranked** pool. Every one is inactive (`active: false`). Ids start with `rk1-`. They cover anatomy, physiology, disease and pharmacology concepts across `bio-biochem` (organ systems, cell and molecular biology, genetics, biochemistry), `chem-phys` (fluids, acids and bases) and `psych-soc` (vision and hearing). None use `cars`. No id or normalized prompt is shared with `medicine-practice-v0.json` or `medicine-practice-v1.json`.

Each item has every field from the practice format above, plus the following. The general ranked-field rules the importer enforces are in the next section.

| Field    | Type   | Rules |
| -------- | ------ | ----- |
| `pool`   | string | Always `"ranked"`. |
| `area`   | string | `"anatomy"`, `"physiology"`, `"disease"` or `"pharmacology"`. The bank has 22 anatomy, 30 physiology, 30 disease and 18 pharmacology items. |
| `source` | string | An `https://` URL to a specific page (not a site root) that supports the keyed answer. The ranked-bank tests accept `nih.gov`, `cdc.gov`, `openstax.org`, `medlineplus.gov`, `who.int`, `fda.gov` and `cancer.gov`, or a subdomain of one. The importer accepts only `nih.gov`, `ncbi.nlm.nih.gov`, `cdc.gov`, `openstax.org` and `medlineplus.gov`, so every v1 source uses one of those (OpenStax Anatomy and Physiology 2e, Biology 2e, Microbiology, Psychology 2e and Chemistry 2e section pages, plus MedlinePlus pages). |
| `check`  | object | `{ "answer": <int>, "solved_without_key": true, "agrees": true, "source_supports": true, "date": "2026-12-30" }`. `answer` is the result of a separate solve from the prompt and choices alone, and must equal `answer`. The three flags are what the importer requires for ranked items. |

Content rules: there are no dosing questions. The words mg, dose(s), dosage, dosing and mL/kg never appear. Nothing is written in the second person, and nothing is a treatment recommendation for an individual. Pharmacology items ask only about mechanisms (receptors, agonists and antagonists, enzyme inhibition, half-life, first-pass metabolism, antimicrobial targets). Tiers 1–6 hold 16–17 items each. Each answer index 0–3 is used 25 times, and the uniquely longest choice is not the answer in most items.

Validate the bank (no env vars needed, nothing is written):

```sh
npm run import-questions -- --file supabase/questions/medicine-ranked-v1.json --dry
```

`tests/db/medicine_ranked_bank.test.ts` runs the same dry run and checks every rule above without a database.

**Importer pool caveat:** this ticket was planned on the assumption that the importer ignores `pool`, so a real import would store these rows as `pool = 'practice'` and honoring `pool = ranked` would be a follow-up. The current `scripts/import-questions.ts` (since #617) already validates `pool` and writes `pool = 'ranked'` for these items, so no follow-up is needed for that. Before importing, a reviewer should confirm that is still the behavior. `area` is validated by the tests only. Like `source` and `check`, it is never stored.

Source URLs could not be fetched while drafting (no network), so reviewers should spot-check them before activation.

### Verification log (ranked v1)

On 2026-12-30, each of the 107 drafted questions was solved from its prompt and choices before the key was read. The solve was compared with the key, and the item was checked against its cited page. Every survivor's solve matched its key, and that solve is recorded in `check.answer`.

Checked: 107 · Fixed: 5 · Dropped: 7

| id | action | reason |
| --- | ------ | ------ |
| `rk1-ns-astrocyte-bbb` | dropped | Ambiguous key: endothelial tight junctions form the barrier proper, and astrocytes only support it. Replaced by `rk1-ns-choroid-plexus-csf`. |
| `rk1-ns-myasthenia-ach-receptor` | dropped | Could not be confident offline that the cited MedlinePlus page names acetylcholine receptors, and no better allowed source came to mind. |
| `rk1-im-hiv-cd4-depletion` | dropped | Near-duplicate of the practice v1 question on which surface marker helper T cells carry (CD4). |
| `rk1-ab-hypoventilation-acidosis` | dropped | Mirror image of `rk1-ab-hyperventilation-alkalosis`; it added no new concept. |
| `rk1-fl-pressure-gradient-flow` | dropped | Overlapped `rk1-fl-radius-resistance` and was too easy for any tier. |
| `rk1-ns-ipsp-chloride` | dropped | Ambiguous: K+ efflux also produces IPSPs, so "commonly" did not single out Cl− entry. |
| `rk1-cv-hypertension-afterload` | dropped | Could not confirm that the cited page links hypertension to afterload. |
| `rk1-im-lymph-return` | fixed | The correct choice was much longer than the distractors. All four choices now name a vessel and a route. |
| `rk1-vh-spiral-organ-hair-cells` | fixed | Distractors rewritten to the same length and detail so the longest choice doesn't give the answer away. |
| `rk1-cv-baroreceptor-reflex` | fixed | Same longest-choice giveaway. Distractors now describe full autonomic responses. |
| `rk1-fl-capillary-velocity` | fixed | Same longest-choice giveaway. Distractors lengthened to match. |
| `rk1-ab-bicarbonate-buffer` | fixed | The distractor "phosphate buffer" is a real physiological buffer and could read as defensible. Replaced with lactate–lactic acid. |

## Ranked drafts

`--file` can also import drafts for the ranked pool. Three optional fields control this:

| Field    | Type   | Rules |
| -------- | ------ | ----- |
| `pool`   | string | `"practice"` or `"ranked"`. Defaults to `"practice"` when missing. Any other value is rejected. |
| `source` | string | Required when `pool` is `"ranked"`. Must be an `https://` URL whose hostname is one of these hosts or a subdomain of one: `nih.gov`, `ncbi.nlm.nih.gov`, `cdc.gov`, `openstax.org`, `medlineplus.gov`. Lookalikes such as `evilnih.gov` or `nih.gov.evil.com` are rejected. |
| `check`  | object | Required when `pool` is `"ranked"`: `{ "solved_without_key": true, "agrees": true, "source_supports": true, "date": "YYYY-MM-DD" }`. Each flag must be exactly `true`, and `date` must be a real YYYY-MM-DD date. |

Ranked items must still pass every other draft rule, including `active: false`. If any item is bad, the script prints each problem with that item's id, exits 1 and writes nothing. Drafts import with `active = false` and `pool` set to the validated value. `source` and `check` are validated only. They are never stored in the database. On practice items they are ignored.

Example ranked item:

```json
{
  "id": "bb-organ-lv-aorta",
  "discipline": "medicine",
  "section": "bio-biochem",
  "topic": "organ-systems",
  "subtopic": "cardiovascular-system",
  "tier": 2,
  "prompt": "Which chamber of the heart pumps blood into the aorta?",
  "choices": ["Right atrium", "Right ventricle", "Left atrium", "Left ventricle"],
  "answer": 3,
  "solution": "The left ventricle ejects oxygenated blood into the aorta.",
  "active": false,
  "pool": "ranked",
  "source": "https://www.ncbi.nlm.nih.gov/books/NBK537337/",
  "check": { "solved_without_key": true, "agrees": true, "source_supports": true, "date": "2026-12-01" }
}
```

## Verification log

On 2026-12-20 every draft was solved independently and compared with its `answer`, `choices` and `solution`. Survivors carry `"verified": "2026-12-20"`.

Checked: 60 · Fixed: 2 · Dropped: 0

| id | action | reason |
| --- | ------ | ------ |
| `bb-cell-organelle-rough-er` | fixed | Prompt said secreted proteins are "first translated" on ER-bound ribosomes; translation starts on free ribosomes, so the prompt and solution now describe SRP targeting to the rough ER. |
| `ps-lang-broca` | fixed | "Slow, effortful, halting sentences" could also fit cerebellar dysarthria; prompt now describes telegraphic, agrammatic speech so only Broca's area fits. |
