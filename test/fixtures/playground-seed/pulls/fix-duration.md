# Add minutes to hours in parseDuration

`parseDuration` dropped the minutes whenever hours were present, so `1h30m` gave 60. It now adds both, with a test for the combined case.

Fixes #{{issue:2-duration}}
