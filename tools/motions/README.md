# モーション生成ツール（`tools/motions/`）

`tools/motions/defs/*.json` に書いたキーフレーム表（骨ごとのオイラー角・腰の位置）から、
VRM Animation 1.0（`.vrma`）を自動生成する Node.js スクリプトです。

- **依存なし**：Node.js 標準モジュールと `core/vrma.js` だけで動きます（`npm install` 不要）。
- **補間**：周期的単調 3 次エルミート補間（PCHIP）。折り返し点（`t = 0.5` など）でオーバーシュートせず、ループの継ぎ目（`t = 0` ↔ `t = 1`）も滑らかにつながります。
- **自動検証**：生成時に ① glTF / VRMC_vrm_animation 1.0 ラウンドトリップ、② NaN・単位クォータニオン、③ ループ端の姿勢差（1° 以内）、④ 床貫通チェック（FK）、⑤ カメラ姿勢判定（`core/pose.js` の `exemplarCycle`）を検証します。

---

## 使い方

```bash
# defs/ 内の全モーションを生成し assets/motions/*.vrma へ書き出す
node tools/motions/make.js

# 特定のモーションだけ生成する
node tools/motions/make.js squat lunge

# 書き出さずに検証だけ行う
node tools/motions/make.js --check

# カメラ判定で使われる特徴名まで表示する
node tools/motions/make.js --report
```

---

## 定義ファイル（`defs/<name>.json`）の書き方

```json
{
  "name": "squat",
  "duration": 2.0,
  "fps": 30,
  "ground": "feet",
  "finger_grip": 0.35,
  "keyframes": [
    {
      "t": 0.0,
      "hips": [0, 0.95, 0],
      "sym": {
        "UpperArm": [0, 0, -72],
        "LowerArm": [0, -14, 0],
        "UpperLeg": [-3, 6, 7],
        "LowerLeg": [6, 0, 0],
        "Foot": [-3, 0, -7]
      },
      "rot": {
        "spine": [3, 0, 0]
      }
    },
    {
      "t": 0.5,
      "hips": [0, 0.95, -0.14],
      "sym": {
        "UpperArm": [-82, 0, -70],
        "LowerArm": [0, -18, 0],
        "UpperLeg": [-92, 10, 12],
        "LowerLeg": [98, 0, 0],
        "Foot": [-10, 0, -12]
      },
      "rot": {
        "spine": [18, 0, 0],
        "chest": [10, 0, 0],
        "neck": [-10, 0, 0],
        "head": [-12, 0, 0]
      }
    }
  ]
}
```

### トップレベル項目

| 項目 | 既定値 | 説明 |
|---|---|---|
| `name` | ファイル名 | アニメーション名 |
| `duration` | `2.0` | クリップ長（秒）。アプリ側で拍に合わせて伸縮される |
| `fps` | `30` | フレームレート |
| `ground` | `"feet"` | 床（`y = 0`）への自動接地モード：`"feet"`（両足裏）／`"toes"`（つま先）／`"floor"`（全身の最低点）／骨名の配列／`"none"`（自動調整なし） |
| `finger_grip` | `0.35` | 指の自然な握り具合（`0`＝開く、`0.35`＝自然な脱力、`0.85`〜`1.0`＝こぶし） |
| `expr` | なし | 既定の VRM 1.0 プリセット表情（例：`{ "happy": 0.82 }`）。キーフレーム側 `expr` で上書き可 |
| `mirror_from` | なし | 指定した定義ファイルを左右反転して生成する（例：`lunge_right` → `"mirror_from": "lunge"`） |

### キーフレーム項目

| 項目 | 説明 |
|---|---|
| `t` | 時刻の位置（`0.0`〜`1.0`）。`t = 0` は必須。`t = 1` を省略すると `t = 0` が自動でコピーされる |
| `hips` | 腰の位置 `[x, y, z]`（m）。`ground` が有効なとき、`y` は接地計算で自動補正される |
| `lift` | `ground` が有効なときの床からの浮き高さ（m）。ジャンプ系種目で使う |
| `sym` | 左右対称な骨の角度（`left` 側の `[rx, ry, rz]` を書くと、`right` 側は `[rx, -ry, -rz]` で自動展開） |
| `rot` | 骨名 → オイラー角 `[rx, ry, rz]`（度）。`sym` より優先される |
| `grip` / `gripL` / `gripR` | このキーフレームでの指の握り（`finger_grip` を上書き） |
| `expr` | VRM 1.0 プリセット表情名 → 重み（`0.0`〜`1.0`、例：`{ "happy": 0.95 }`）。`VRMC_vrm_animation.expressions.preset` として書き出される |

### 座標系と回転の目安（T ポーズ基準・右手系・回転順 `R = Rx · Ry · Rz`）

- 座標軸：左 `+X`、上 `+Y`、前（カメラ側）`+Z`
- **左上腕**（`leftUpperArm`）：`rz` マイナスで下ろす（`-75` で体側）、`rx` マイナスで前へ上げる（`-90` で正面）
- **左前腕**（`leftLowerArm`）：`ry` マイナスでひじを曲げる（`-90` で直角）
- **左太もも**（`leftUpperLeg`）：`rx` マイナスで前へ上げる、`rz` プラスで外へ開く、`ry` プラスで外旋（つま先を外向き）
- **左すね**（`leftLowerLeg`）：`rx` プラスでひざを曲げる（負にしないこと）
- **背骨・胸**（`spine` / `chest`）：`rx` プラスで前屈、`ry` プラスで左へひねる、`rz` プラスで右へ傾ける
- **右側の骨**は `ry` と `rz` の符号が逆（`sym` を使えば自動で反転）
