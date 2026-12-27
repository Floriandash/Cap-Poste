/** Années d'expérience cumulées (union des périodes, à l'année près ; une période d'une seule année compte 0). */
export function yearsOfExperience(experiences, nowYear = new Date().getFullYear()) {
  const spans = experiences
    .map((e) => [e.start, e.end ?? e.start])
    .filter(([s]) => Number.isFinite(s))
    .map(([s, e]) => [s, Math.min(e ?? s, nowYear)])
    .sort((a, b) => a[0] - b[0]);
  let total = 0;
  let curEnd = -Infinity;
  for (const [s, e] of spans) {
    const start = Math.max(s, curEnd);
    if (e > start) total += e - start;
    curEnd = Math.max(curEnd, e);
  }
  return total;
}
