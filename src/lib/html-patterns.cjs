/* global module */
"use strict";

// HTML input patterns use the Unicode-sets (v) flag. Keep literals valid in that grammar.
const htmlPatterns = Object.freeze({
  recordStatus: String.raw`[A-Za-z0-9 _\-]+`,
  username: String.raw`[a-z0-9._\-]{3,32}`,
  pageSlug: String.raw`[a-z][a-z0-9\-]{0,79}`,
});

module.exports = { htmlPatterns };
