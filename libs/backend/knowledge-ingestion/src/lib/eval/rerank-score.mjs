/**
 * Scores (query, passage) pairs with the REAL local cross-encoder.
 *
 * It is a separate process on purpose, and that is not an optimisation. Jest
 * runs test code in a sandboxed VM realm whose `Float32Array` is a different
 * constructor from the host's, and onnxruntime checks tensor data by
 * constructor identity: calling the model from inside a test fails with
 * "A float32 tensor's data must be type of function Float32Array()". The
 * retrieval half of the evaluation is ordinary JavaScript and runs fine in
 * Jest; only the ONNX call has to leave it. So the spec does the retrieval,
 * hands the pairs here, and keeps its assertions.
 *
 * Usage: node rerank-score.mjs <input.json> <output.json>
 *   input:  { "query": string, "candidates": [{ "id": string, "text": string }] }
 *   output: [{ "id": string, "score": number }]   (descending, raw logits)
 *
 * Reads only the model already in the user's local model directory, with
 * remote downloads disabled: a missing model must fail loudly, never fetch
 * 150 MB from a test.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const MODELS_DIR = path.join(os.homedir(), '.ptah', 'models');
const MODEL_ID = 'Alibaba-NLP/gte-reranker-modernbert-base';
const MAX_LENGTH = 512;

const [, , inputPath, outputPath] = process.argv;
if (!inputPath || !outputPath) {
  console.error('usage: node rerank-score.mjs <input.json> <output.json>');
  process.exit(64);
}

const { query, candidates } = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
if (!Array.isArray(candidates) || candidates.length === 0) {
  fs.writeFileSync(outputPath, '[]');
  process.exit(0);
}

const mod = await import('@huggingface/transformers');
mod.env.cacheDir = MODELS_DIR;
mod.env.allowRemoteModels = false;
mod.env.allowLocalModels = true;

const pipe = await mod.pipeline('text-classification', MODEL_ID, {
  dtype: 'q8',
});

// RAW LOGITS, not the pipeline's own output. This model has a single output
// label, so its softmax is identically 1 for every pair and says nothing.
// `embedder-worker.ts` reads `logits` directly for the same reason.
const inputs = pipe.tokenizer(
  candidates.map(() => query),
  {
    text_pair: candidates.map((candidate) => candidate.text),
    padding: true,
    truncation: true,
    max_length: MAX_LENGTH,
  },
);
const { logits } = await pipe.model(inputs);

const scored = candidates
  .map((candidate, index) => ({
    id: candidate.id,
    score: Number(logits.data[index]),
  }))
  .sort((a, b) => b.score - a.score);

fs.writeFileSync(outputPath, JSON.stringify(scored));
