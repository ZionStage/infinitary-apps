# Dictation keeps the person's own words

The dictation settings of `inf:settings:dictation:get`, `inf:settings:dictation:set` and `inf:settings:dictation` gain two optional fields: `words`, the person's names and terms, and `replace`, whether near misses are respelled after decoding.
An older side reads and writes the settings without them, and dictation decodes as with an empty list.
