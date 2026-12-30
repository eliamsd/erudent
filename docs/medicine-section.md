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
