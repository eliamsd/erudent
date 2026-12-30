# Ghost pool report

`public.ghost_pool_report(p_min int default 5)` shows, per 100-Elo band, how many recorded runs the
ghost fallback (`private.find_ghost_source`, from `20261209230000_ghost_search.sql`) could use. It is
read-only: it changes no data and seeds nothing.

## How to call it

Service role only. `anon` and `authenticated` get `permission denied`. Run it from the Supabase SQL
editor or any service-role connection:

```sql
select * from public.ghost_pool_report(5);
```

`p_min` (default 5) is the run count below which a band is flagged `thin`.

## Columns

| column             | meaning                                                                 |
| ------------------ | ----------------------------------------------------------------------- |
| `band_low`         | Lower Elo bound of the band (800, 900, ... 1500; 8 rows).               |
| `band_high`        | `band_low + 100`.                                                       |
| `usable_runs`      | Usable (match, player) runs whose `elo_before` is within 400 of the band middle. |
| `distinct_players` | Distinct users behind those runs.                                       |
| `thin`             | `usable_runs < p_min`.                                                  |

A usable run matches `find_ghost_source`: a non-ghost player row in a finished, unforfeited ranked or
async match, where that player submitted at least one answer and every match question is in the
active ranked pool.

## Overlapping bands

The band middle is `band_low + 50`. A run counts in every band whose middle is within 400 Elo of the
run's `elo_before` (inclusive), the same window the fallback uses. So bands overlap and one run is
counted in up to 8 bands; summing `usable_runs` across bands double-counts.

## `thin` is advisory

The report doesn't model:

- the per-player `seen_questions` filter (a player who has seen a run's questions can't get it),
- the excluded caller (a player never gets their own run),
- `find_ghost_source`'s 200-candidate cap (nearest Elo first, before the question filters).

So a band that isn't thin can still leave a specific player without a ghost.

## Seeding

The report only measures the pool. Whether to seed ghost runs for thin bands is a separate decision
for the owner.
