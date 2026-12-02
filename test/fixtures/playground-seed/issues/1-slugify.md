# slugify should strip punctuation and trim dashes

Acceptance:
- `slugify("  Hello, World!  ")` returns `hello-world`
- Repeated separators collapse to one dash
- Existing test keeps passing
