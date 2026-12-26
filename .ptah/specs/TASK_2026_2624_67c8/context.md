# Context

The Linux `.deb` of the v2.1.5 dry run has 570 MB. Ubuntu shows "License unknown" and no description.

## Measured compressed cost

| Content | Size | Decision |
| --- | --- | --- |
| ONNX CUDA and TensorRT providers | 106 MB | Removed. No code selects a GPU device. |
| ONNX files of other systems | 10 MB | Removed |
| SQLite sources and other prebuilds | 9 MB | Removed |
| onnxruntime-web | 7 MB | Removed. The Node build does not load it. |
| Claude Code executable | 120 MB | Kept. The Claude agent needs it. |
| Electron | 65 MB | Kept |
| Sandbox Node runtime | 31 MB | Kept |
| ffmpeg | 20 MB | Kept |
| Second voice copy in `resources/voices` | 17 MB | Kept. Unused on Linux, not checked on Windows and macOS. |

Codex is not in the package.

## Update link

The updater took the first `.AppImage` or `.deb` of a release. It now reads `resources/package-type`, which electron-builder writes into the `.deb` only.
