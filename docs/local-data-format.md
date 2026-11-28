# Local data format

The local database (Settings, "Source: local database") exports and imports one JSON file. Field names are the column names of `private.feedback` and `private.obstacles` in `supabase/01_schema.sql`, so each row maps one to one to a table row.

```json
{
  "format": "vauban-cim-local-data",
  "version": 1,
  "exported_at": "2026-11-28T10:15:00.000Z",
  "tables": { "feedback": "private.feedback", "obstacles": "private.obstacles" },
  "feedback":  [ { ...row of private.feedback... } ],
  "obstacles": [ { ...row of private.obstacles... } ]
}
```

## feedback rows

`id` (uuid), `geom`, `age_group` (`under_18`, `18_25`, `26_plus`), `topic` (`safety`, `crowd`), `feeling`, `score` (1 bad, 2 medium, 3 good), `category`, `source` (`here_now`, `remembered`), `occurred_at`, `travel_mode`, `time_of_day`, `avoids_place`, `improvement` (comment, 300 characters at most), `accuracy_m`, `consent_version`, `session_id` (uuid), `status` (`approved`, `rejected`), `answers` (object, same content as the jsonb column), `comment_status` (`pending`, `approved`, `rejected`), `is_demo` (boolean), `created_at`.

## obstacles rows

`id`, `geom`, `emoji`, `age_group`, `source`, `occurred_at`, `time_of_day`, `accuracy_m`, `status` (`approved`, `pending`, `rejected`), `consent_version`, `session_id`, `is_demo`, `created_at`.

## Details

- `geom` is a GeoJSON Point `{"type":"Point","coordinates":[lon, lat]}` (WGS84). In SQL use `st_setsrid(st_geomfromgeojson(geom), 4326)`.
- Times are ISO 8601 strings in UTC (`timestamptz`).
- Unknown extra fields are dropped on import. Rows that fail the checks (bad enum, point outside the Lille area, bad uuid, comment too long) are skipped and counted.
- Import can merge (rows with an id already present are kept as they are) or replace everything.
- The demo file `public/data/demo-db.json` has the same format with a `t` field (0 to 1, how far into today the row is placed) instead of timestamps. The app replaces `t` by real timestamps when it seeds the local database.
- Map rules in local mode follow the server: 50 m squares on the Lambert-93 grid (EPSG:2154), a square shows from the first report, obstacles are rounded to 10 m, comments show right away. "Show only today's reports" (one Settings switch for both sources, off by default, passed as `p_today`) mirrors `private.settings.map_today_only`: when on, only reports with a `created_at` on today's Paris date appear on the map. When off, obstacles stay on the map for 30 days. Old rows stay stored either way.
