import { performance } from 'node:perf_hooks';

import { stepActivation, ACTIVATION_DEFAULTS } from '../dist/index.js';

const BODY = '01JQ8Z3K5M7P9R2T4V6X8Z';
const PERSONA = `psn_${BODY}P001`;
const EPOCH = 1;
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function suffix(index) {
  return `${ALPHABET[Math.floor(index / 32768) % 32]}${ALPHABET[Math.floor(index / 1024) % 32]}${ALPHABET[Math.floor(index / 32) % 32]}${ALPHABET[index % 32]}`;
}

// Deterministic xorshift32 generator; benchmark data is fixed and not persisted.
let state = 0x9e3779b9;
function nextRandom() {
  state ^= state << 13;
  state ^= state >>> 17;
  state ^= state << 5;
  return (state >>> 0) / 0x1_0000_0000;
}

function nodeId(index) {
  return `mem_${BODY}${suffix(index)}`;
}
function edgeId(index) {
  return `edg_${BODY}${suffix(index)}`;
}

const NODE_COUNT = 1000;
const EDGE_COUNT = 5000;

const nodes = Array.from({ length: NODE_COUNT }, (_, index) => ({
  nodeId: nodeId(index),
  personaId: PERSONA,
  lifecycle: 'ACTIVE',
  contentEpoch: 1,
}));

const edges = [];
for (let index = 0; index < EDGE_COUNT; index += 1) {
  const src = index % NODE_COUNT;
  let dst = Math.floor(nextRandom() * NODE_COUNT);
  if (dst === src) dst = (dst + 1) % NODE_COUNT;
  edges.push({
    edgeId: edgeId(index),
    personaId: PERSONA,
    srcId: nodeId(src),
    dstId: nodeId(dst),
    relation: 'Episodic',
    weight: 0.5 + nextRandom() * 0.5,
    gain: 1,
    decay: 0.1,
    confidence: 0.5 + nextRandom() * 0.5,
    directional: true,
  });
}

const seeds = Array.from({ length: 20 }, (_, index) => ({
  nodeId: nodeId(index),
  activation: 1 - index * 0.02,
}));

const input = {
  personaId: PERSONA,
  baseEpoch: EPOCH,
  now: 1_000,
  dtMs: 0,
  seeds,
  graph: { personaId: PERSONA, nodes, edges },
  params: ACTIVATION_DEFAULTS,
};

for (let i = 0; i < 100; i += 1) stepActivation(input);
const samples = [];
let last;
for (let i = 0; i < 1000; i += 1) {
  const start = performance.now();
  last = stepActivation(input);
  samples.push(performance.now() - start);
}
samples.sort((a, b) => a - b);
const percentile = (p) => samples[Math.min(samples.length - 1, Math.floor(samples.length * p))];
const report = {
  nodeCount: NODE_COUNT,
  edgeCount: EDGE_COUNT,
  seedCount: seeds.length,
  activeNodes: last.nodes.length,
  activeEdges: last.edges.length,
  iterations: samples.length,
  p50: percentile(0.5),
  p95: percentile(0.95),
  p99: percentile(0.99),
  max: samples[samples.length - 1],
  node: process.version,
};
console.log(JSON.stringify(report, null, 2));
if (last.nodes.length > 20) {
  console.error('benchmark failed: active node cap exceeded');
  process.exit(1);
}
if (report.p95 >= 10) {
  console.error(`benchmark failed: p95 ${report.p95.toFixed(3)}ms >= 10ms`);
  process.exit(1);
}
