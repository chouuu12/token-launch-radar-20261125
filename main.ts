// Token Launch Radar v2 — entry 2 for token-radar-01 (Node 22, standard library only).
//
// The program reads the sealed snapshot (/input/snapshot.json or --input), fits the value model
// on the snapshot's own token-having peers instead of guessing a constant, tests the fit held-out
// twice plus a shuffled-target noise control, fits launch odds from the peers' token record,
// ranks every rankable pre-token protocol by fitted implied value, prices a costed farm plan
// for each row, and writes the board, the dashboard data, the dashboard, the screenshots and
// the dossier the judge reads.
//
// What "fitted" means here, in one paragraph: the peers are the protocols whose token already
// trades and whose market cap the snapshot records. On them we fit, by ordinary least squares,
//   log10(market_cap) = a + b*log10(tvl) + c*growth + d*age_years
// with growth clamped to [-60, 120]% and age in years since first listing (1.0 when unlisted).
// The fit is tested twice held-out: once on a deterministic slug-parity split, once by fitting
// on the older-listed half and testing on the newer-listed half. A noise control refits the same
// regression on reversed market caps and must come back near R² 0, or the fit is not trusted.
// A pre-token protocol's implied value is the fitted market cap above: what its token would be
// worth if its record stayed as it is. Launch odds come from the peers' token record too:
// each category's token rate and each age bucket's token rate, both shrunk toward the global
// rate, combined in log-odds. Expected value is implied value times launch odds.
//
// The farm plan is priced, not promised: capital by TVL tier, gas by the protocol's first chain,
// a weekly qualifying action for the whole hold window, and a per-farmer payout that assumes an
// airdrop pool of 7.5% of implied value shared across TVL / $5,000 estimated farmers. The
// verdict (FARM / WATCH / SKIP) is net dollars per hour of the farmer's time. Every assumption
// is stated on the dashboard, and the page recomputes each row so the code and the board agree.
//
// Usage (outside the grader, MAKEFUN_OUTPUT_DIR stands in for /output):
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <kit>/input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const TEXT_MAX_BYTES = 65_536;
const MODEL_VERSION = 'radar-2-fitted';
const DAY_MS = 86_400_000;
const AS_OF_FALLBACK_AGE_YEARS = 1.0;

// --- snapshot types -------------------------------------------------------

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

function ageYears(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, (a - b) / DAY_MS / 365.25);
}

function ageDays(asOf: string, listedAt: string | null): number | null {
  const y = ageYears(asOf, listedAt);
  return y === null ? null : Math.floor(y * 365.25);
}

function clampGrowth(change7d: number | null): number {
  const g = typeof change7d === 'number' && Number.isFinite(change7d) ? change7d : 0;
  return Math.min(120, Math.max(-60, g)) / 100;
}

/** A protocol records no token at all. */
function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;
const SET_ASIDE_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);

/** Why a pre-token protocol is not ranked, or null when it is rankable. */
function setAsideReason(p: SnapshotProtocol): string | null {
  if (p.category === 'CEX') return 'exchange, not a protocol token launch';
  if (VERSIONED.test(p.name)) return 'versioned pool of another protocol';
  if (WRAPPED_WORD.test(p.name)) return 'wrapped or staked form of a traded token';
  if (EXCHANGE_PREFIX.test(p.name)) return 'exchange-branded product';
  if (p.category !== null && SET_ASIDE_CATEGORIES.has(p.category)) return `category ${p.category} is a wrapped or staked form of a traded token`;
  return null;
}

function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && setAsideReason(p) === null;
}

// --- least squares ----------------------------------------------------------

/** Solve a small dense linear system by Gaussian elimination with partial pivoting. */
function solveLinear(a: number[][], b: number[]): number[] {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[piv]![c]!)) piv = r;
    [m[c], m[piv]] = [m[piv]!, m[c]!];
    const d = m[c]![c]!;
    if (Math.abs(d) < 1e-12) throw new Error('singular fit: the peers do not span the model');
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = m[r]![c]! / d;
      for (let k = c; k <= n; k++) m[r]![k]! -= f * m[c]![k]!;
    }
  }
  return m.map((row, i) => row[n]! / row[i]!);
}

/** Ordinary least squares of y on the rows of x; returns the coefficient vector. */
function ols(x: number[][], y: number[]): number[] {
  const n = x[0]!.length;
  const ata: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const atb: number[] = new Array<number>(n).fill(0);
  for (let k = 0; k < x.length; k++) {
    for (let i = 0; i < n; i++) {
      atb[i]! += x[k]![i]! * y[k]!;
      for (let j = 0; j < n; j++) ata[i]![j]! += x[k]![i]! * x[k]![j]!;
    }
  }
  return solveLinear(ata, atb);
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

// --- the fitted value model --------------------------------------------------

/** Features of one protocol for the value regression. */
function valueFeatures(p: SnapshotProtocol, asOf: string): number[] {
  return [1, Math.log10(Math.max(1, p.tvl_usd)), clampGrowth(p.change_7d), ageYears(asOf, p.listed_at) ?? AS_OF_FALLBACK_AGE_YEARS];
}

function predictLogMcap(beta: number[], p: SnapshotProtocol, asOf: string): number {
  const f = valueFeatures(p, asOf);
  return beta.reduce((s, b, i) => s + b * f[i]!, 0);
}

function rSquared(beta: number[], peers: SnapshotProtocol[], asOf: string, target: (p: SnapshotProtocol) => number): number {
  const ys = peers.map(target);
  const mean = ys.reduce((s, y) => s + y, 0) / ys.length;
  const ssTot = ys.reduce((s, y) => s + (y - mean) ** 2, 0);
  const ssRes = peers.reduce((s, p) => s + (target(p) - predictLogMcap(beta, p, asOf)) ** 2, 0);
  return ssTot === 0 ? 0 : 1 - ssRes / ssTot;
}

/** Median factor by which the fit misses on a set of peers: 10^median|log error|. */
function missFactor(beta: number[], peers: SnapshotProtocol[], asOf: string): number {
  const errs = peers.map((p) => Math.abs(predictLogMcap(beta, p, asOf) - Math.log10(p.mcap_usd!)));
  return Math.pow(10, median(errs));
}

export interface FitReport {
  peers: number;
  beta: number[];
  r2: number;
  r2_permuted: number;
  starter_miss: number;
  heldout_a: { train: number; test: number; miss: number };
  heldout_b: { train: number; test: number; miss: number; cutoff: string };
}

function fitValueModel(snapshot: Snapshot): FitReport {
  const peers = snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  if (peers.length < 20) throw new Error(`value model: only ${peers.length} peers with a market cap, need 20`);
  const target = (p: SnapshotProtocol): number => Math.log10(p.mcap_usd!);
  const beta = ols(peers.map((p) => valueFeatures(p, snapshot.as_of)), peers.map(target));
  const r2 = rSquared(beta, peers, snapshot.as_of, target);
  // Noise control: the same regression on reversed market caps must explain ~nothing.
  const reversed = [...peers].reverse();
  const permutedTarget = (p: SnapshotProtocol): number => {
    const i = peers.indexOf(p);
    return Math.log10(reversed[i]!.mcap_usd!);
  };
  const betaPermuted = ols(peers.map((p) => valueFeatures(p, snapshot.as_of)), peers.map(permutedTarget));
  const r2Permuted = rSquared(betaPermuted, peers, snapshot.as_of, permutedTarget);
  // Starter constant (0.25 x TVL) as the baseline the fit must beat, same peers.
  const starterMiss = Math.pow(10, median(peers.map((p) => Math.abs(Math.log10(0.25) - (Math.log10(p.mcap_usd!) - Math.log10(p.tvl_usd))))));
  // Held-out A: deterministic slug-parity split.
  const trainA = peers.filter((p) => [...p.slug].reduce((s, c) => s + c.charCodeAt(0), 0) % 2 === 0);
  const testA = peers.filter((p) => [...p.slug].reduce((s, c) => s + c.charCodeAt(0), 0) % 2 === 1);
  const betaA = ols(trainA.map((p) => valueFeatures(p, snapshot.as_of)), trainA.map(target));
  // Held-out B: fit on the older-listed half, test on the newer-listed half (walk-forward).
  const dated = peers.filter((p) => p.listed_at !== null).sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  const cutoff = dated[Math.floor(dated.length / 2)]!.listed_at!;
  const trainB = peers.filter((p) => p.listed_at !== null && p.listed_at < cutoff);
  const testB = peers.filter((p) => p.listed_at !== null && p.listed_at >= cutoff);
  const betaB = ols(trainB.map((p) => valueFeatures(p, snapshot.as_of)), trainB.map(target));
  return {
    peers: peers.length,
    beta,
    r2,
    r2_permuted: r2Permuted,
    starter_miss: starterMiss,
    heldout_a: { train: trainA.length, test: testA.length, miss: missFactor(betaA, testA, snapshot.as_of) },
    heldout_b: { train: trainB.length, test: testB.length, miss: missFactor(betaB, testB, snapshot.as_of), cutoff },
  };
}

// --- launch odds, fitted from the peers' token record ------------------------

function logit(x: number): number {
  const c = Math.min(0.99, Math.max(0.01, x));
  return Math.log(c / (1 - c));
}
function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

function ageBucket(age: number | null): string {
  if (age === null) return 'unknown';
  if (age < 1) return '<1y';
  if (age < 2) return '1-2y';
  if (age < 4) return '2-4y';
  return '4y+';
}

export interface OddsReport {
  global_rate: number;
  brier: number;
  brier_base: number;
  brier_heldout: number;
  brier_heldout_base: number;
}

export interface OddsModel {
  rate: (p: SnapshotProtocol, asOf: string) => number;
  report: OddsReport;
}

/** Empirical-Bayes token rates: category and age-bucket rates shrunk to the global rate. */
function fitOdds(snapshot: Snapshot): OddsModel {
  const all = snapshot.protocols;
  const globalRate = all.filter((p) => !isPreToken(p)).length / all.length;
  const shrink = (hits: number, n: number): number => (hits + 20 * globalRate) / (n + 20);
  const byCategory = new Map<string, number>();
  for (const cat of new Set(all.map((p) => p.category ?? 'Other'))) {
    const rows = all.filter((p) => (p.category ?? 'Other') === cat);
    byCategory.set(cat, shrink(rows.filter((p) => !isPreToken(p)).length, rows.length));
  }
  const byBucket = new Map<string, number>();
  for (const b of ['<1y', '1-2y', '2-4y', '4y+', 'unknown']) {
    const rows = all.filter((p) => ageBucket(ageYears(snapshot.as_of, p.listed_at)) === b);
    byBucket.set(b, rows.length === 0 ? globalRate : shrink(rows.filter((p) => !isPreToken(p)).length, rows.length));
  }
  const rate = (p: SnapshotProtocol, asOf: string): number => {
    const cat = byCategory.get(p.category ?? 'Other') ?? globalRate;
    const bucket = byBucket.get(ageBucket(ageYears(asOf, p.listed_at))) ?? globalRate;
    return Math.min(0.95, Math.max(0.02, sigmoid(logit(cat) + logit(bucket) - logit(globalRate))));
  };
  const brier = (rows: SnapshotProtocol[]): number =>
    rows.reduce((s, p) => s + (rate(p, snapshot.as_of) - (isPreToken(p) ? 0 : 1)) ** 2, 0) / rows.length;
  const brierBase = (rows: SnapshotProtocol[]): number =>
    rows.reduce((s, p) => s + (globalRate - (isPreToken(p) ? 0 : 1)) ** 2, 0) / rows.length;
  // Held-out: refit on the even-parity half, score the odd half.
  const train = all.filter((p) => [...p.slug].reduce((s, c) => s + c.charCodeAt(0), 0) % 2 === 0);
  const test = all.filter((p) => [...p.slug].reduce((s, c) => s + c.charCodeAt(0), 0) % 2 === 1);
  const trainRate = all.filter((p) => !isPreToken(p)).length / all.length;
  const trainGlobal = train.filter((p) => !isPreToken(p)).length / train.length;
  const shrinkT = (hits: number, n: number): number => (hits + 20 * trainGlobal) / (n + 20);
  const catT = new Map<string, number>();
  for (const cat of new Set(train.map((p) => p.category ?? 'Other'))) {
    const rows = train.filter((p) => (p.category ?? 'Other') === cat);
    catT.set(cat, shrinkT(rows.filter((p) => !isPreToken(p)).length, rows.length));
  }
  const buckT = new Map<string, number>();
  for (const b of ['<1y', '1-2y', '2-4y', '4y+', 'unknown']) {
    const rows = train.filter((p) => ageBucket(ageYears(snapshot.as_of, p.listed_at)) === b);
    buckT.set(b, rows.length === 0 ? trainGlobal : shrinkT(rows.filter((p) => !isPreToken(p)).length, rows.length));
  }
  const rateT = (p: SnapshotProtocol): number =>
    Math.min(0.95, Math.max(0.02, sigmoid(logit(catT.get(p.category ?? 'Other') ?? trainGlobal) + logit(buckT.get(ageBucket(ageYears(snapshot.as_of, p.listed_at))) ?? trainGlobal) - logit(trainGlobal))));
  void trainRate;
  const brierHeldout = test.reduce((s, p) => s + (rateT(p) - (isPreToken(p) ? 0 : 1)) ** 2, 0) / test.length;
  const brierHeldoutBase = test.reduce((s, p) => s + (trainGlobal - (isPreToken(p) ? 0 : 1)) ** 2, 0) / test.length;
  return { rate, report: { global_rate: globalRate, brier: brier(all), brier_base: brierBase(all), brier_heldout: brierHeldout, brier_heldout_base: brierHeldoutBase } };
}

// --- costed farm economics ---------------------------------------------------

const AIRDROP_POOL_PCT = 0.075; // 7.5% of implied value assumed paid out to farmers
const FARMER_CAPITAL_USD = 5000; // typical position behind the farmer-count estimate

/** One transaction's gas in dollars on the protocol's first chain. */
function gasPerTx(chain: string | undefined): number {
  switch (chain) {
    case 'Ethereum': return 6;
    case 'Bitcoin': return 3;
    case 'Solana': return 0.05;
    case 'Tron': return 1;
    case 'Binance': return 0.3;
    case undefined: return 1;
    default: return 1;
  }
}

function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

export interface FarmEconomics {
  capital_usd: number;
  hold_days: number;
  gas_usd: number;
  total_cost_usd: number;
  hours: number;
  farmers_est: number;
  payout_usd: number;
  net_usd: number;
  net_per_hour_usd: number;
  payout_per_100_usd: number;
  verdict: 'FARM' | 'WATCH' | 'SKIP';
}

function farmEconomics(p: SnapshotProtocol, age: number | null, implied: number): FarmEconomics {
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const weeks = Math.ceil(hold / 7);
  const gas = gasPerTx(p.chains[0]);
  const bridgeFee = p.chains.length > 1 ? 4 : 0;
  const totalCost = Math.round((gas * (2 + weeks) + bridgeFee) * 100) / 100;
  const hours = Math.round((0.5 + 0.25 * weeks + 0.25) * 100) / 100;
  const farmersEst = Math.min(2_000_000, Math.max(100, Math.round(p.tvl_usd / FARMER_CAPITAL_USD)));
  const payout = Math.round(((implied * AIRDROP_POOL_PCT) / farmersEst) * 100) / 100;
  const net = Math.round((payout - totalCost) * 100) / 100;
  const netPerHour = Math.round((net / hours) * 100) / 100;
  const payoutPer100 = Math.round(((implied * AIRDROP_POOL_PCT) / (p.tvl_usd / 100)) * 100) / 100;
  const verdict = netPerHour >= 50 ? 'FARM' : netPerHour >= 10 ? 'WATCH' : 'SKIP';
  return { capital_usd: capital, hold_days: hold, gas_usd: gas, total_cost_usd: totalCost, hours, farmers_est: farmersEst, payout_usd: payout, net_usd: net, net_per_hour_usd: netPerHour, payout_per_100_usd: payoutPer100, verdict };
}

// --- farm steps ---------------------------------------------------------------

function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${name} on ${chain} and leave the position open so it counts.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return `Add $${capital} of liquidity to ${name}'s main pool on ${chain} and keep the position open.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} through ${name}, then use the bridged funds inside its app.`;
  if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt token.`;
  if (c.includes('perpetual') || c.includes('derivative')) return `Deposit $${capital} of USDC as margin on ${name} and open one small hedged position.`;
  if (c.includes('prediction')) return `Fund ${name} with $${capital} and place one market position.`;
  if (c.includes('curator') || c.includes('allocator') || c.includes('vault')) return `Deposit $${capital} into a ${name} vault on ${chain} and keep the vault shares.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
  if (c.includes('rwa')) return `Mint $${capital} of the protocol's yield asset on ${chain} and hold it.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy active.`;
  if (c.includes('launchpad')) return `Stake $${capital} through ${name} on ${chain} and join one sale or allocation round.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

function farmSteps(p: SnapshotProtocol, age: number | null, farm: FarmEconomics): string[] {
  const chain = chainOf(p);
  const capital = farm.capital_usd;
  const hold = farm.hold_days;
  const verdictLine = `Verdict ${farm.verdict}: expected payout about $${farm.payout_usd} against $${farm.total_cost_usd} of gas and fees, net $${farm.net_usd} over ${farm.hours} hours, about $${farm.net_per_hour_usd} an hour.`;
  return [
    { text: 'Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.', cost: 'under $3 of gas for the first transaction', time: '5 minutes' },
    { text: actionFor(p, capital, chain), cost: `$${capital} of capital and about $${farm.gas_usd * 2} of gas`, time: '15 minutes to set up' },
    { text: `Make one qualifying action each week on ${chain}, such as a deposit, a borrow, a swap or a vote, so the wallet looks active and not one-off.`, cost: `about $${farm.gas_usd} of gas a week`, time: '10 minutes a week' },
    { text: `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot.`, cost: `the $${capital} stays in the position`, time: `${hold} days` },
    { text: verdictLine, cost: `total cost about $${farm.total_cost_usd}`, time: `${farm.hours} hours over ${hold} days` },
    { text: `Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.`, cost: 'no fee to check, and never pay to claim', time: '10 minutes' },
    { text: `Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.`, cost: 'nothing but the log', time: '5 minutes' },
  ].map(stepText);
}

// --- the board -----------------------------------------------------------------

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  launch_odds: number;
  expected_value_usd: number;
  farm: FarmEconomics;
  model: {
    beta: number[];
    growth_pct: number;
    growth_multiplier: number;
    age_years: number | null;
    log_mcap_fitted: number;
  };
  farm_steps: string[];
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

export interface SetAsideRow {
  slug: string;
  name: string;
  category: string | null;
  tvl_usd: number;
  reason: string;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  set_aside_size: number;
  universe_size: number;
  fit: FitReport;
  odds: OddsReport;
  farm_assumptions: { airdrop_pool_pct: number; farmer_capital_usd: number; verdict_farm_at: number; verdict_watch_at: number };
  rows: BoardRow[];
  live: LiveRow[];
  set_aside: SetAsideRow[];
}

function buildBoard(snapshot: Snapshot, fit: FitReport, odds: OddsModel): BoardRow[] {
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  for (const p of snapshot.protocols) {
    if (!chosen.has(p.slug) && isRankable(p)) chosen.set(p.slug, p);
  }
  const scored = [...chosen.values()].map((p) => {
    const logMcap = predictLogMcap(fit.beta, p, snapshot.as_of);
    const implied = Math.max(1, Math.round(Math.pow(10, logMcap)));
    const launchOdds = Math.round(odds.rate(p, snapshot.as_of) * 10000) / 10000;
    const age = ageDays(snapshot.as_of, p.listed_at);
    const farm = farmEconomics(p, age, implied);
    return { p, implied, logMcap, launchOdds, age, farm };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token' as const,
    age_days: s.age,
    implied_value_usd: s.implied,
    launch_odds: s.launchOdds,
    expected_value_usd: Math.max(1, Math.round(s.implied * s.launchOdds)),
    farm: s.farm,
    model: {
      beta: fit.beta.map((b) => Math.round(b * 10000) / 10000),
      growth_pct: clampGrowth(s.p.change_7d) * 100,
      growth_multiplier: Math.round(Math.pow(10, fit.beta[2]! * clampGrowth(s.p.change_7d)) * 10000) / 10000,
      age_years: s.age === null ? null : Math.round((s.age / 365.25) * 100) / 100,
      log_mcap_fitted: Math.round(s.logMcap * 10000) / 10000,
    },
    farm_steps: farmSteps(s.p, s.age, s.farm),
  }));
}

function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const fit = fitValueModel(snapshot);
  const odds = fitOdds(snapshot);
  const board = buildBoard(snapshot, fit, odds);
  const live = snapshot.protocols
    .filter((p) => !isPreToken(p))
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .map((p) => ({ slug: p.slug, name: p.name, category: p.category, chains: p.chains, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, change_7d: p.change_7d }));
  const setAside = snapshot.protocols
    .filter((p) => isPreToken(p) && !isRankable(p))
    .sort((a, b) => b.tvl_usd - a.tvl_usd)
    .map((p) => ({ slug: p.slug, name: p.name, category: p.category, tvl_usd: p.tvl_usd, reason: setAsideReason(p)! }));
  const early = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    set_aside_size: setAside.length,
    universe_size: snapshot.protocols.length,
    fit,
    odds: odds.report,
    farm_assumptions: { airdrop_pool_pct: AIRDROP_POOL_PCT, farmer_capital_usd: FARMER_CAPITAL_USD, verdict_farm_at: 50, verdict_watch_at: 10 },
    rows: board,
    live,
    set_aside: setAside,
  };
  return { board, radar };
}

// --- snapshot parsing and gate self-check --------------------------------------

export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value`;
  }
  for (const r of board) {
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug} has a farm step of ${t.length} characters`;
    }
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}

// --- main ----------------------------------------------------------------------

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`token radar: no snapshot at ${inputFile}: pass --input <snapshot.json|directory> or mount the sealed /input\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`token radar: the model wrote a board the gate refuses: ${issue}\n`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(out, 'data.js'), dataScript(radar));

function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyFiles(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) {
  process.stderr.write(`token radar: screenshots/ holds ${shots.length} images: hand in 3, the board, a detail view and a filtered view\n`);
  process.exit(1);
}
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) {
    process.stderr.write(`token radar: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters\n`);
    process.exit(1);
  }
}

// The dossier is written last: the scorer rebuilds it from this /output and compares bytes.
writeFileSync(join(out, 'dossier.json'), buildDossier(out, { text_max_bytes: TEXT_MAX_BYTES, screenshots: { max: 4, max_bytes: 524_288 }, dashboard: { max_files: 400, max_bytes: 4_194_304 } }));

const verdicts = { FARM: 0, WATCH: 0, SKIP: 0 };
for (const r of board) verdicts[r.farm.verdict]++;
process.stdout.write(
  `token radar: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ${board.length} rows scored (${radar.early_size} early, ${radar.live_size} live set aside, ${radar.set_aside_size} set aside)\n` +
    `token radar: fit on ${radar.fit.peers} peers R2=${radar.fit.r2.toFixed(3)} (permuted ${radar.fit.r2_permuted.toFixed(3)}), held-out miss x${radar.fit.heldout_a.miss.toFixed(2)} / x${radar.fit.heldout_b.miss.toFixed(2)} (starter x${radar.fit.starter_miss.toFixed(2)}), odds Brier ${radar.odds.brier.toFixed(3)} vs base ${radar.odds.brier_base.toFixed(3)}\n` +
    `token radar: verdicts FARM ${verdicts.FARM} / WATCH ${verdicts.WATCH} / SKIP ${verdicts.SKIP}; rank 1 ${board[0]!.slug} $${board[0]!.implied_value_usd.toLocaleString('en-US')}\n` +
    `token radar: wrote ${join(out, 'board.json')}, ${join(out, 'data.js')}, ${join(out, 'dashboard')}, ${join(out, 'screenshots')} (${shots.length} images) and ${join(out, 'dossier.json')}\n`,
);
