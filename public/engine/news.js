// Scores a headline from -1 (bad for the share price) to +1 (good).
// This is a word list, not language understanding: it misses sarcasm and nuance.
const WORDS = {
  bankruptcy: -1, fraud: -1, bankrupt: -1, crash: -1, crashes: -1, plunge: -0.9, plunges: -0.9, plummets: -0.9,
  investigation: -0.7, probe: -0.6, recall: -0.7, recalls: -0.7, lawsuit: -0.6, sues: -0.5, sued: -0.6, breach: -0.7,
  tumbles: -0.7, tumble: -0.7, slumps: -0.7, misses: -0.7, miss: -0.6, downgrade: -0.6, downgraded: -0.6,
  downgrades: -0.6, layoffs: -0.4, warns: -0.6, warning: -0.6, halts: -0.6, delays: -0.5, delay: -0.5,
  falls: -0.5, drops: -0.5, weak: -0.5, loss: -0.5, losses: -0.5, selloff: -0.8, tariffs: -0.4, recession: -0.7,
  soars: 0.9, surges: 0.8, surge: 0.8, beats: 0.7, record: 0.5, upgrade: 0.6, upgraded: 0.6, upgrades: 0.6,
  raises: 0.5, wins: 0.6, approval: 0.6, approved: 0.6, jumps: 0.6, rises: 0.4, gains: 0.4, strong: 0.5,
  growth: 0.4, partnership: 0.4, buyback: 0.5, profit: 0.3, expands: 0.4, rally: 0.6, rallies: 0.6,
};
const NEGATE = new Set(['no', 'not', 'without', 'denies', 'avoids', 'dismisses', 'dismissed']);

export function scoreHeadline(text) {
  const words = text.toLowerCase().replace(/sell-off/g, 'selloff').match(/[a-z']+/g) ?? [];
  let sum = 0;
  words.forEach((w, i) => {
    if (!Object.hasOwn(WORDS, w)) return;
    const flipped = words.slice(Math.max(0, i - 3), i).some((x) => NEGATE.has(x));
    sum += flipped ? -WORDS[w] / 2 : WORDS[w];
  });
  return Math.max(-1, Math.min(1, sum));
}
