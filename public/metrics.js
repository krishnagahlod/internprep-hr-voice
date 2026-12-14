// Counted in code from what was transcribed, so these numbers are evidence, not the model's opinion.
// "like" is left out on purpose: it is a filler only sometimes ("I would like to") and would inflate the count.
const FILLERS = ['um', 'umm', 'uh', 'uhh', 'hmm', 'basically', 'actually', 'you know', 'i mean', 'kind of', 'sort of', 'matlab', 'मतलब'];

export function speechStats(answers, seconds) {
  const text = answers.join(' ');
  const words = text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  const hindi = words.filter((w) => /[ऀ-ॿ]/.test(w)).length;
  const lower = text.toLowerCase();
  const fillers = {};
  for (const f of FILLERS) {
    const n = (lower.match(new RegExp(`(?<![\\p{L}\\p{M}])${f}(?![\\p{L}\\p{M}])`, 'gu')) || []).length;
    if (n) fillers[f] = n;
  }
  return {
    words: words.length,
    minutes: Math.round((seconds / 60) * 10) / 10,
    wpm: seconds >= 10 ? Math.round(words.length / (seconds / 60)) : null,
    hindiShare: words.length ? Math.round((100 * hindi) / words.length) : 0,
    fillers,
    fillerTotal: Object.values(fillers).reduce((a, b) => a + b, 0),
  };
}
