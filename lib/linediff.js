// A line diff of two texts for the Skills view: [{ t: ' ' | '+' | '-', s }]. Pure.
const MAX = 1500;
function diff(a, b) {
  const x = String(a || '').split('\n'); const y = String(b || '').split('\n'); const out = [];
  let i = 0; while (i < x.length && i < y.length && x[i] === y[i]) out.push({ t: ' ', s: x[i++] });
  let ex = x.length; let ey = y.length; const tail = []; while (ex > i && ey > i && x[ex - 1] === y[ey - 1]) { tail.unshift({ t: ' ', s: x[--ex] }); ey--; }
  const p = x.slice(i, ex); const q = y.slice(i, ey);
  if (p.length > MAX || q.length > MAX) return [...out, ...p.map((s) => ({ t: '-', s })), ...q.map((s) => ({ t: '+', s })), ...tail];
  const n = p.length; const m = q.length; const w = m + 1; const l = new Uint16Array((n + 1) * w);
  for (let k = n - 1; k >= 0; k--) for (let j = m - 1; j >= 0; j--) l[k * w + j] = p[k] === q[j] ? l[(k + 1) * w + j + 1] + 1 : Math.max(l[(k + 1) * w + j], l[k * w + j + 1]);
  let k = 0; let j = 0;
  while (k < n || j < m) {
    if (k < n && j < m && p[k] === q[j]) { out.push({ t: ' ', s: p[k++] }); j++; } else if (k < n && (j >= m || l[(k + 1) * w + j] >= l[k * w + j + 1])) out.push({ t: '-', s: p[k++] }); else out.push({ t: '+', s: q[j++] });
  }
  return [...out, ...tail];
}
module.exports = { diff };
