function normalizePhone(input) {
  if (!input) return null;
  let p = String(input).replace(/[\s\-().]/g, '');
  if (p.startsWith('+251')) {
    // already international
  } else if (p.startsWith('251')) {
    p = '+' + p;
  } else if (p.startsWith('0')) {
    p = '+251' + p.slice(1);
  } else if (/^[79]\d{8}$/.test(p)) {
    p = '+251' + p;
  }
  return /^\+251[79]\d{8}$/.test(p) ? p : null; // +2519XXXXXXXX or +2517XXXXXXXX
}

module.exports = { normalizePhone };