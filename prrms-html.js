// Render stored text and inline handler arguments without interpreting them as page markup.
function escapeHtml(value) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value ?? '').replace(/[&<>"']/g, character => entities[character]);
}

function htmlStringArg(value) {
  return escapeHtml(JSON.stringify(String(value)));
}
