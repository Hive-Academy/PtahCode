# PR 4 local inference and settings default

## Files changed

- `libs/backend/memory-curator/src/lib/embedder/embedder-worker-protocol.ts` — shared model descriptor and tagged progress
- `libs/backend/memory-curator/src/lib/embedder/embedder-worker-client.ts` — fixed provider identity, deadlines, cancellation and idle lifecycle
- `libs/backend/memory-curator/src/lib/embedder/embedder-worker.ts` — shared loader logic, watchdogs, validation, warmup and pair scoring
- `libs/backend/memory-curator/src/lib/embedder/embed-batches.ts` — normalized CLS default and explicit pooling parameter
- `libs/backend/memory-curator/src/lib/embedder/embed-batches.spec.ts` — pooling and ordering tests
- `libs/backend/memory-curator/src/lib/embedder/embedder-worker-client.spec.ts` — worker and client lifecycle, model, progress, retry and deadline tests
- `libs/backend/platform-core/src/file-settings-keys.ts` — local embedding model default
- `libs/backend/platform-core/src/file-settings-keys.spec.ts` — default and slash-bearing ID coverage

No edits to persistence, DI, graph readers, status service, host adapters or barrel exports. Used the worktree's typescript-advanced-types skill.

## Exported signatures

- Worker protocol exports `LOCAL_INFERENCE` as a const object. Its embedder has `modelId`, `dim: 768`, `dtype: 'q8'`, `pooling: 'cls'`, `normalize: true`. Its reranker has `modelId`, `dtype: 'q8'`, `maxLength: 512`. Both roles use unprefixed text. Cache-directory init stays unchanged.
- `PipelineProgressInfo.target?: 'embedder' | 'reranker'` remains optional for existing event producers. Both worker loaders tag every event.
- `DEFAULT_EMBEDDER_IDLE_MS = 1_800_000`. `EmbedderWorkerClient implements IEmbeddingProvider, IReranker`, with readonly `space`, `modelId`, `dim`, `embed(texts: readonly string[], call?: Call | number): Promise<Float32Array[]>` and `rerank(query: string, candidates: ReadonlyArray<{ id: string, text: string }>, topK: number, deadlineMs?: number): Promise<ReadonlyArray<{ id: string, score: number }>>`. Numeric deadlines use the existing monotonic search clock. Warmup, progress subscription and disposal signatures are unchanged.
- `embedInBatches(extract: FeatureExtractor, texts: readonly string[], batchSize?: number, pooling?: 'cls' | 'mean'): Promise<number[][]>` defaults to 32 texts and CLS. FeatureExtractor options constrain pooling to those two values.
- `FILE_BASED_SETTINGS_DEFAULTS['memory.embeddingModel']` now matches the embedder ID. No new dependency or settings migration.

## Model verification

The installed @huggingface/transformers 3.8.1 maps q8 to `onnx/model_quantized.onnx`. I downloaded both files, matched their SHA-256 digests against the Hugging Face LFS records and exercised both in the worker with the actual installed runtime.

| Model and repository revision | Bytes | SHA-256 |
| --- | ---: | --- |
| [Alibaba-NLP/gte-modernbert-base](https://huggingface.co/Alibaba-NLP/gte-modernbert-base/blob/e7f32e3c00f91d699e8c43b53106206bcc72bb22/onnx/model_quantized.onnx) | 150218016 | bae96b276d342bf86eeee07c1bdbc0c75bb82bf4033941aab7fabc1e33ee3b44 |
| [Alibaba-NLP/gte-reranker-modernbert-base](https://huggingface.co/Alibaba-NLP/gte-reranker-modernbert-base/blob/f7481e6055501a30fb19d090657df9ec1f79ab2c/onnx/model_quantized.onnx) | 150871837 | ecc6a0ae67cee3d898167802383112d9185ca9250e07bd5d1fa65019b050179d |

A temporary focused Jest case used local artifacts, remote fetching disabled and a mock message port. The first run hit a Jest VM Float32Array identity mismatch. Using the native constructor in the temporary harness resolved it. Paris and London produced two unit vectors with 768 columns. For a question about France's capital, the Paris answer scored above 0.5 and an unrelated dog sentence below 0.5. Removed the temporary case and cache. The retained tests run offline. No packaged Electron or CLI run.

## Decisions

- Kept the text-classification pipeline and used its tokenizer with text_pair, truncation, padding and max_length 512, then applied sigmoid to each model logit. The installed pipeline helper only accepts top_k, ignores the pair options and applies softmax to the lone label, producing a constant score. Revisit the helper if the runtime gains equivalent pair and single-logit handling.
- Chose `providerId: 'local'`, `endpointId: 'local'`, `formatRevision: 'q8-cls-normalized-v1'` for the fixed space. This distinguishes the output format without using the cache path. Coordinate these values with registry consumers. Changing the identity after publication requires rebuilding vectors.
- A caller can time out or abort independently while other callers share the same load. The worker bounds each load with a 120 s inactivity watchdog and a 10 min absolute cap. Transformers.js 3.8.1 exposes no pipeline cancellation handle. Late events are ignored and late pipeline instances disposed, though underlying I/O can continue. Reranker warmup failure leaves embeddings available and the next rerank retries.

## Verification

- `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/embedder/embed-batches.spec.ts libs/backend/memory-curator/src/lib/embedder/embedder-worker-client.spec.ts` — passed 36 tests across two suites
- `npx jest --config libs/backend/platform-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/platform-core/src/file-settings-keys.spec.ts` — passed 159 tests, with temporary settings ENOENT warnings and a Node config warning
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json` — passed
- `npx tsc --noEmit --project libs/backend/platform-core/tsconfig.lib.json` — passed
- `npx eslint libs/backend/memory-curator/src/lib/embedder/embedder-worker-protocol.ts libs/backend/memory-curator/src/lib/embedder/embedder-worker-client.ts libs/backend/memory-curator/src/lib/embedder/embedder-worker.ts libs/backend/memory-curator/src/lib/embedder/embed-batches.ts libs/backend/memory-curator/src/lib/embedder/embed-batches.spec.ts libs/backend/memory-curator/src/lib/embedder/embedder-worker-client.spec.ts libs/backend/platform-core/src/file-settings-keys.ts libs/backend/platform-core/src/file-settings-keys.spec.ts` — passed
- Ptah diagnostics on all eight files — no errors or warnings.

## Deviations

The installed classification helper required the direct tokenizer and model calls described above. No write-set changes. Other PR 4 units still own vector schema migration, graph dimensions and status handling.
