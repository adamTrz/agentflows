export function slugify(text) {
  // Lowercase the text, remove punctuation, trim it, then turn each space into a dash.
  return text.toLowerCase().replace(/[^a-z0-9\s-]/g, '').trim().replace(/\s/g, '-');
}
