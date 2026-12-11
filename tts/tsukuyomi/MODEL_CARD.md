---
license: other
license_name: tsukuyomi-chan-corpus
license_link: https://tyc.rei-yumesaki.net/material/corpus/#terms3
language:
- ja
- en
- zh
- es
- fr
- pt
pipeline_tag: text-to-speech
tags:
- tts
- vits
- multilingual
- japanese
- piper
- prosody
- mb-istft
base_model:
- ayousanz/piper-plus-base
---

## 利用規約・クレジット表記（ご利用前に必ずお読みください）

### 「Piper Plus つくよみちゃん」について

- 「Piper Plus つくよみちゃん」の開発には、フリー素材キャラクター「つくよみちゃん」（© Rei Yumesaki）が無料公開している音声データセット「[つくよみちゃんコーパス](https://tyc.rei-yumesaki.net/material/corpus/)（CV.夢前黎）」を使用しています。
- 「Piper Plus つくよみちゃん」は、つくよみちゃん側から見ると非公式の作品ですが、つくよみちゃんコーパスの利用規約に基づいて制作・配布しています。つくよみちゃんの権利者である夢前黎様にも、存在を認知していただいています。
- **夢前黎様は「Piper Plus つくよみちゃん」の開発・サポートには携わっていらっしゃいません。** 「Piper Plus つくよみちゃん」についてのお問い合わせは、夢前黎様ではなく、開発者のようさんへお願いいたします。
  - [Hugging Face の Community（Discussions）](https://huggingface.co/ayousanz/piper-plus-tsukuyomi-chan/discussions)
  - [GitHub Issues](https://github.com/ayutaz/piper-plus/issues)
  - [X: @ayousanz](https://x.com/ayousanz)

### 使用している音声データ

本モデルの音声合成には、フリー素材キャラクター「つくよみちゃん」（© Rei Yumesaki）が無料公開している音声データを使用しています。

■つくよみちゃんコーパス（CV.夢前黎）
https://tyc.rei-yumesaki.net/material/corpus/

### 禁止事項

出力した音声を次の目的で使用することを禁止します。

- 人を批判・攻撃すること。（「批判・攻撃」の定義は、つくよみちゃんキャラクターライセンス https://tyc.rei-yumesaki.net/about/terms/#condition3 に準じます）
- 特定の政治的立場・宗教・思想への賛同または反対を呼びかけること。
- 刺激の強い表現をゾーニングなしで公開すること。
- 他者に対して二次利用を許可する形で公開すること。（出力した音声を素材として配布・販売する、出力した音声を用いて新たな音声合成ソフト類を作り他者に使用させるなど、つくよみちゃん（CV.夢前黎）の声質を他者が利用できるようにする行為全般を含みます）

鑑賞用の作品として配布・販売することは問題ありません。

### クレジット表記について（必須）

ご利用の際には、次のようにクレジット表記をお願いいたします。

■Piper Plus:つくよみちゃん

音声だけでなく、つくよみちゃんのキャラクターデザインや商標をご利用になりたい場合は、つくよみちゃんキャラクターライセンスに従ってクレジット表記をお願いいたします。
https://tyc.rei-yumesaki.net/about/terms/

### 商用利用について

個人・法人問わず、商用利用に制限はありません。

### 生成した音声を動画・配信・講演などで公開する場合

- 動画の説明欄など、視聴者が確認できる場所に「Piper Plus:つくよみちゃん」と記載してください。つくよみちゃんコーパスのクレジットを別に書く必要はありません（書いていただいても構いません）。
- 上記の禁止事項を守ってください。

### モデルを改変・再配布する場合、ソフトウェアに組み込んで公開する場合

- つくよみちゃんコーパスの利用規約「③声質を使用した音声合成ソフト等を公開する」（ https://tyc.rei-yumesaki.net/material/corpus/#terms3 ）に従ってください。公式のクレジット表記テンプレートと禁止事項を、ソフトウェアの利用者が必ず目にする場所に掲載する必要があります。
- 改変・再配布を行う場合も、つくよみちゃんコーパスに由来する部分の取り扱いについては、つくよみちゃんコーパスの利用規約に従ってください。この条件は、派生物や再配布物にも引き継がれます。
- 本モデルを使用していることを、モデル名「Piper Plus つくよみちゃん」と本ページへのリンクで記載してください。
- ソフトウェアの名称は、つくよみちゃんの声が使える既存のソフトウェアの名称や「つくよみちゃんボイス」と被らないようにしてください。

### ベースモデル・プログラムのライセンス

| ファイル | ベースモデル | ベースモデルのライセンス |
|---|---|---|
| ルートの旧版（`tsukuyomi-chan-6lang-fp16.onnx` など） | [piper-plus-base](https://huggingface.co/ayousanz/piper-plus-base) の旧 root モデル | CC BY 4.0 |
| [`releases/zs-v1/`](releases/zs-v1/README.md) | [piper-plus-base `releases/zs-v1`](https://huggingface.co/ayousanz/piper-plus-base/tree/3620ed788667cb76f08bd6cf2db8152c1f4c8bd1/releases/zs-v1) | MIT |

- ベースモデルの学習データの出典と条件は、各ベースモデルのページを参照してください。
- 推論プログラム [piper-plus](https://github.com/ayutaz/piper-plus) は MIT License です。
- これらのライセンスは、つくよみちゃんの声質の利用条件を置き換えるものではありません。声質の利用には、上記の利用規約が適用されます。
- ベースモデルやプログラムについてのお問い合わせも、つくよみちゃん公式ではなく、ようさんへお願いいたします。

## Public-base fine-tune: zs-v1

The [zs-v1 release](releases/zs-v1/README.md) is the existing 500 epoch
Tsukuyomi-chan fine-tune from the same v7 epoch32 generation as
[the public base](https://huggingface.co/ayousanz/piper-plus-base/tree/3620ed788667cb76f08bd6cf2db8152c1f4c8bd1/releases/zs-v1).
Use its ONNX and config together. This fixed voice requires no reference WAV
or speaker encoder. The release includes a fine-tuning checkpoint, exact
hashes, synthetic samples, credits and observed training provenance.

It is an experimental baseline. Listening review status: **recorded**.
Fresh three-text CAM++ mean SECS was 0.6617 (FT), 0.6538 (legacy) and 0.6956
(public-base Zero-Shot); these results do not establish improved voice quality.
See the release card and verification record for the review scope and limits.

The original root model files, configuration, samples and description below
remain available for existing consumers and package aliases. Downloading
through an older package alias still selects those original files.

## Original root release


# Piper Plus つくよみちゃん (Multilingual 6-Language + MB-iSTFT-VITS2)

[つくよみちゃんコーパス](https://tyc.rei-yumesaki.net/material/corpus/) を使用して 6 言語マルチリンガルベースモデルからファインチューニングした多言語 TTS モデルです。

Decoder は **MB-iSTFT (Multi-Band inverse STFT) + PQMF** で、HiFi-GAN ベースの旧モデルから置き換えられています。prosody features (A1/A2/A3) に対応し、日本語・英語・中国語・スペイン語・フランス語・ポルトガル語の 6 言語でつくよみちゃんの声質で音声合成が可能です。

> ⚠️ **Breaking change (2026-05)**: このモデルは MB-iSTFT-VITS2 アーキテクチャの新世代版です。**piper-plus PR #320 以降のランタイム**で動作します。出力形状 `[B, 1, T]` は維持されているため、C++/Rust/C#/Go/WASM ランタイムは修正不要で本モデルを推論できます。

## Sample Audio

| テキスト | 言語 | 音声 |
|----------|------|------|
| こんにちは、つくよみちゃんです。 | JA | [sample_ja](samples/sample_ja.wav) |
| Hello, how are you today? | EN | [sample_en](samples/sample_en.wav) |
| 你好，今天天气很好。 | ZH | [sample_zh](samples/sample_zh.wav) |
| Hola, como estas hoy? | ES | [sample_es](samples/sample_es.wav) |
| Bonjour, comment allez-vous? | FR | [sample_fr](samples/sample_fr.wav) |
| Ola, como voce esta hoje? | PT | [sample_pt](samples/sample_pt.wav) |

> サンプルは `--length-scale 1.5 --noise-scale 0.667` で生成。MB-iSTFT 版はデフォルト DP が旧 HiFi-GAN 版より速い発話傾向のため、自然な発話速度に整えるために length-scale を上げています。

## Model Details

| 項目 | 値 |
|------|-----|
| アーキテクチャ | VITS (Decoder: **MB-iSTFT + PQMF**) |
| 言語 | 日本語 (ja), 英語 (en), 中国語 (zh), スペイン語 (es), フランス語 (fr), ポルトガル語 (pt) |
| サンプルレート | 22050 Hz |
| 品質 | medium |
| 音素タイプ | multilingual |
| 音素数 | 173 |
| prosody_dim | 16 |
| 話者数 | 1 (つくよみちゃん) |
| 言語数 | 6 |
| ベースモデル | [ayousanz/piper-plus-base](https://huggingface.co/ayousanz/piper-plus-base) (MB-iSTFT 版、571話者、75 epoch スクラッチ) |
| ファインチューニング | 500 epochs, lr=2e-5, freeze-dp |
| 学習データ | つくよみちゃんコーパス (100発話, ~11分) |
| ONNX エクスポート | stochastic + EMA + emb_lang 後処理 + FP16 (38MB) |
| Decoder upsample | `(4, 4) × iSTFT(4) × PQMF(4) = 256x` |

## MB-iSTFT-VITS2 Decoder の利点

| メトリック | 旧 HiFi-GAN | **MB-iSTFT (本モデル)** | 改善 |
|-----------|-----------|----------------------|------|
| CPU ONNX p50 (100 phoneme) | 168.2 ms | **76.2 ms** | **2.21x 高速化** |
| つくよみちゃん FT 推論 | — | **61.9 ms (RTF 0.046)** | — |
| Decoder 単体 | — | — | **~3.6x** (論文値と同等) |
| 出力形状 | `[B, 1, T]` | `[B, 1, T]` | 変化なし (ランタイム互換) |

## Inference Results (length_scale=1.5)

| テキスト | 言語 | 音声長 |
|---------|------|--------|
| こんにちは、つくよみちゃんです。 | JA | 2.31s |
| Hello, how are you today? | EN | 1.16s |
| 你好，今天天气很好。 | ZH | 1.85s |
| Hola, como estas hoy? | ES | 1.09s |
| Bonjour, comment allez-vous? | FR | 1.38s |
| Ola, como voce esta hoje? | PT | 1.67s |

## Usage

### 推論 (テキスト直接入力)

```bash
# 日本語
CUDA_VISIBLE_DEVICES="" uv run python -m piper_train.infer_onnx \
  --model tsukuyomi-chan-6lang-fp16.onnx \
  --config config.json \
  --output-dir ./output \
  --text "こんにちは、今日は良い天気ですね。" \
  --language ja-en-zh-es-fr-pt \
  --speaker-id 0 \
  --noise-scale 0.667 \
  --length-scale 1.5

# 英語
CUDA_VISIBLE_DEVICES="" uv run python -m piper_train.infer_onnx \
  --model tsukuyomi-chan-6lang-fp16.onnx \
  --config config.json \
  --output-dir ./output \
  --text "Hello, how are you today?" \
  --language ja-en-zh-es-fr-pt \
  --speaker-id 0 \
  --noise-scale 0.667 \
  --length-scale 1.5

# 混合テキスト (コードスイッチング)
CUDA_VISIBLE_DEVICES="" uv run python -m piper_train.infer_onnx \
  --model tsukuyomi-chan-6lang-fp16.onnx \
  --config config.json \
  --output-dir ./output \
  --text "今日はgood morningですね" \
  --language ja-en-zh-es-fr-pt \
  --speaker-id 0 \
  --noise-scale 0.667 \
  --length-scale 1.5
```

### 推奨推論パラメータ

| パラメータ | 値 | 説明 |
|-----------|-----|------|
| `--noise-scale` | 0.667 | デフォルト推奨値 |
| `--length-scale` | 1.5 | MB-iSTFT 版の自然な発話速度 (1.0 だと早口) |
| `--speaker-id` | 0 | 単一話者 |
| `--language` | ja-en-zh-es-fr-pt | 6 言語自動検出 |

## Training

### ベースモデル

[ayousanz/piper-plus-base](https://huggingface.co/ayousanz/piper-plus-base) の MB-iSTFT-VITS2 ベースモデル (571 話者、508,187 発話、75 epoch スクラッチ学習) からファインチューニング。

### 転移学習方式

1. `--resume-from-multispeaker-checkpoint` でベースモデルからロード
   - `emb_g` (571 話者分の話者埋め込み) を自動除去
   - `emb_lang` に conditioning 分布補正を適用
   - `--freeze-dp` を自動有効化 (Duration Predictor の catastrophic forgetting 防止)
2. 500 epoch ファインチューニング (100発話、lr=2e-5)
3. ONNX エクスポート前に `emb_lang[0]` (JA) → `emb_lang[1:5]` (EN/ZH/ES/FR/PT) にコピーして声質統一 (`--unify-emb-lang` 自動実行)

### 学習コマンド

```bash
uv run python -m piper_train \
  --dataset-dir /path/to/tsukuyomi-dataset \
  --prosody-dim 16 \
  --accelerator gpu --devices 1 --precision 32-true \
  --max_epochs 500 --batch-size 4 --samples-per-speaker 4 \
  --checkpoint-epochs 50 --quality medium \
  --base_lr 2e-5 --disable_auto_lr_scaling \
  --ema-decay 0.9995 \
  --max-phoneme-ids 400 \
  --no-wavlm \
  --resume-from-multispeaker-checkpoint /path/to/base_model.ckpt \
  --default_root_dir /path/to/output
```

## Files

- `tsukuyomi-chan-6lang-fp16.onnx` - ONNX モデル (38MB, FP16, MB-iSTFT-VITS2, emb_lang 後処理済み)
- `config.json` - モデル設定 (173 音素マップ、6 言語)
- `samples/` - サンプル音声 (length_scale=1.5)

## Credits

- **音声データ**: [つくよみちゃんコーパス](https://tyc.rei-yumesaki.net/material/corpus/)（CV.夢前黎）。フリー素材キャラクター「つくよみちゃん」（© Rei Yumesaki）が無料公開している音声データです。夢前黎様は本モデルの開発・サポートには携わっていません（ページ冒頭の「利用規約・クレジット表記」を参照）。
- **Piper TTS**: [rhasspy/piper](https://github.com/rhasspy/piper)
- **MB-iSTFT-VITS**: [Kawamura et al., 2023](https://arxiv.org/abs/2210.15975)
- **Piper Plus**: [ayutaz/piper-plus](https://github.com/ayutaz/piper-plus) (PR #320 で MB-iSTFT 統一)

## License

声質の利用条件は、ページ冒頭の「利用規約・クレジット表記」のとおりです（つくよみちゃんコーパスの利用規約 https://tyc.rei-yumesaki.net/material/corpus/#terms3 に基づきます）。生成した音声を使用する際は「Piper Plus:つくよみちゃん」のクレジット表記が必須です。
