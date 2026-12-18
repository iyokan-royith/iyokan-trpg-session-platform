# 公開向け設定の負荷試験

公開サーバと同じ設定（`SERVER_PROFILE=public`）のサーバを、メモリ上限を付けた Docker コンテナで起動し、上限いっぱいまで使ったときのメモリ使用量を測ります。公開サーバを置く VPS のメモリが足りるかを、公開前に確かめるための道具です。

## 試験の内容

1. サーバを起動し、BCDice の全ゲームシステムを読み込んで、それぞれ 1 回ずつダイスを振ります。
2. 部屋を 20 作り、各部屋に WebSocket で接続します。
3. 画像の総量上限（既定 1 GiB）に達するまで、JPEG を各部屋へ均等にアップロードします。
4. 運営者用の削除 API で全部屋を削除し、サーバが応答することを確かめます。
5. 2〜4 をもう 1 回繰り返し、最後に 30 秒待ってから応答を確かめます。

試験のあいだ、サーバとコンテナのメモリ使用量を 0.5 秒ごとに記録します。

## 必要なもの

- Linux の bash（WSL でも可）、Docker、Node.js 22 以上（26 系は 26.15.1 以上）、Python 3
- このフォルダでの `npm ci`（画像の生成に `sharp`、接続に `ws` を使います）

## 実行

リポジトリのルートで次を実行します。

```sh
cd tools/load-public && npm ci && cd ../..
bash tools/load-public/scripts/load-public.sh
```

コンテナは `127.0.0.1` の空いているポートにだけ公開します。終了時（失敗時も）にコンテナとイメージを削除します。

主な環境変数:

| 変数 | 既定 | 内容 |
|---|---|---|
| `LOAD_MEMORY_BYTES` | 2147483648（2 GiB） | コンテナのメモリ上限。VPS のメモリに合わせます |
| `LOAD_SWAP_BYTES` | `LOAD_MEMORY_BYTES` と同じ | メモリとスワップの合計上限 |
| `LOAD_MAX_TOTAL_IMAGE_BYTES` | 1073741824（1 GiB） | サーバの画像総量上限と、試験でアップロードする量 |
| `LOAD_CLIENT_TIMEOUT_SECONDS` | 600 | 負荷をかける側の制限時間（秒） |
| `LOAD_RUN_ID` | 実行日時 | 結果フォルダとコンテナの名前に使う ID |
| `LOAD_BCDICE_SYSTEMS` | 全システム | 読み込むゲームシステムの数（短く試すとき） |

部屋の作成・接続・アップロードの回数制限は、1 つの接続元から試験できるよう 500 回に緩めています。それ以外は公開向けの既定値のままです。

## 結果

結果は `tools/load-public/measurements/run-<ID>/` に出ます（git の対象外）。

- `failure-classification.json`: 結果の判定。`success` は全工程が完了したことを表します。失敗時は `container-oom`（メモリ不足でコンテナが停止）、`http-rejection`（サーバが要求を拒否）などに分類します。
- `server.jsonl`・`client.jsonl`: メモリ使用量と進行状況の記録
- `environment.txt`: 実行した環境と設定

記録をまとめて 1 つの JSON にするには、次を実行します。`measurement.json` が同じフォルダにでき、ラウンドごとのメモリのピークや削除後の値が分かります。

```sh
python3 tools/load-public/scripts/summarize-two-round.py tools/load-public/measurements/run-<ID>
```

コンテナのメモリ上限は、VPS 全体のメモリとは異なります。OS や前段のプロキシが使う分を差し引いて、余裕があるかを判断してください。
