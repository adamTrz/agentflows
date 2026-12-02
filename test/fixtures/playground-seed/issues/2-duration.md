# Durations with hours and minutes are parsed wrong

Steps to reproduce:
1. `import { parseDuration } from './duration.js'`
2. Call `parseDuration('1h30m')`

Expected: `90`

Actual: `60`

`parseDuration('45m')` and `parseDuration('2h')` look right.
