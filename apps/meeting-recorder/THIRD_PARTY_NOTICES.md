# Third-party notices

## Source code

- `src/track.rs` is based on the recording code of [Tingo](https://github.com/tancheng33/tingo) (MIT, `licenses/tingo.txt`).
- The Rust crates and npm packages built into the app are listed with their licences in `rust-crates.md` and `npm-packages.md`, which the installers put into the `notices` folder of the app.
- The app shows its text in [Geist](https://github.com/vercel/geist-font), which is under the SIL Open Font License 1.1. Its licence is in `npm-packages.md` too.

## Sample audio

`samples/*.wav` joins Japanese and English utterances from [FLEURS](https://huggingface.co/datasets/google/fleurs) (Google, CC BY 4.0) with one second of silence after each.

## The app

| Component                                                                 | Origin                                                                                                                      | Licence                                                                            |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| haas-gguf                                                                 | [Third Intelligence](https://github.com/third-intelligence/Haas-ASR), built by `scripts/haas.sh`                            | Apache-2.0, `licenses/Haas-ASR.txt`                                                |
| ggml, part of haas-gguf                                                   | [ggml-org](https://github.com/ggml-org/ggml)                                                                                | MIT, `licenses/ggml.txt`                                                           |
| Haas-ja-v1.5, 4 bits, downloaded at the first start                       | [Third Intelligence](https://huggingface.co/third-intelligence/Haas-ja-v1.5-GGUF)                                           | Apache-2.0, `licenses/Haas-ASR.txt`                                                |
| NeMo-Speech.cpp 0.3.1, on Windows with `packaging/utf8.manifest` built in | [NVIDIA/NeMo-Speech.cpp](https://github.com/NVIDIA/NeMo-Speech.cpp)                                                         | Apache-2.0, see `licenses` next to the program in the `speakers` folder of the app |
| Nemotron-3-Diarization, 8 bits, downloaded at the first start             | [NVIDIA](https://huggingface.co/nvidia/Nemotron-3-Diarization)                                                              | OpenMDW-1.1, `licenses/OpenMDW-1.1.txt`                                            |
| Whisper tiny, 8 bits, downloaded at the first start                       | [OpenAI](https://github.com/openai/whisper), converted by the author of [candle](https://huggingface.co/lmz/candle-whisper) | MIT, `licenses/whisper.txt`                                                        |
| Parakeet TDT 0.6B v3, 8 bits, downloaded when a meeting has English       | [NVIDIA](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)                                                                | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)                          |

## Downloaded by the kit that checks a PC

| Component                                   | Origin                                                                                                                   | Licence                                                   |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------- |
| NeMo-Speech.cpp 0.3.1                       | [NVIDIA/NeMo-Speech.cpp](https://github.com/NVIDIA/NeMo-Speech.cpp)                                                      | Apache-2.0, see `share/licenses` in the download          |
| nemotron-3.5-asr-streaming-0.6b-ja-dialogue | [DeNA](https://huggingface.co/dena-ai/nemotron-3.5-asr-streaming-0.6b-ja-dialogue), based on NVIDIA Nemotron 3.5 ASR     | OpenMDW-1.1, `licenses/OpenMDW-1.1.txt`                   |
| parakeet-tdt_ctc-0.6b-ja-dialogue           | [DeNA](https://huggingface.co/dena-ai/parakeet-tdt_ctc-0.6b-ja-dialogue), based on NVIDIA Parakeet TDT-CTC 0.6B Japanese | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| Nemotron-3-Diarization                      | [NVIDIA](https://huggingface.co/nvidia/Nemotron-3-Diarization)                                                           | OpenMDW-1.1, `licenses/OpenMDW-1.1.txt`                   |

The two DeNA models were converted from `.nemo` to GGUF and quantized to 8 bits by `.github/workflows/meeting-recorder-models.yml` of [artifactshare/artifactshare](https://github.com/artifactshare/artifactshare). Nothing else was changed.
