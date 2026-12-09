# 採用コラムの自動作成のしくみ

毎朝6時過ぎ（日本時間）に、AIがコラムの下書きを1本作り、GitHubに確認用のPR（プルリクエスト）を開きます。
何もしなければ、その日の18時過ぎに自動で ominas.net/column に公開されます（作られてから3時間たっていない場合は翌日の18時過ぎ）。
ただし「人員基準と資格」のテーマは制度の内容を含むため自動では公開せず、**Merge pull request** を押したときだけ公開されます。
自動公開の設定は `config.json` の `auto_publish` で変えられます（`enabled` を `false` にすると、すべて手動に戻ります。公開の時刻を変えるときは、`publish_time_jst` と `.github/workflows/column-auto-publish.yml` の時刻を両方変えてください）。

## 全体の流れ

1. `topics.csv` から、まだ記事にしていないテーマを上から1つ選ぶ
2. SUGURU脳DB（Notion）から、テーマに関係するメモを最大6件拾う（「商談」「面談」のメモは使わない）
3. AI（Claude）が3種類を書く：ホームページの記事／X記事の原稿／note用の原稿
4. 記事のページ（`column/〇〇.html`）を作り、確認用のPRを開く
5. PRをマージすると、コラム一覧（`/column`）とサイトマップ（`/sitemap.xml`）を自動で更新し、X記事の下書きを作る
6. 公開（Vercelへの反映）が終わったら、IndexNowで新しいページをBingなどにすぐ知らせる（Bingを使うAI検索に早く載りやすくするため。Googleは対象外）

PRを **Close**（閉じる）すると、そのテーマは飛ばして、翌朝は次のテーマで作ります。

## 最初に1回だけやる設定

### 1. GitHub Actionsに書き込みを許可する
リポジトリの **Settings → Actions → General → Workflow permissions** で、
- 「Read and write permissions」を選ぶ
- 「Allow GitHub Actions to create and approve pull requests」にチェックを入れる
- Save を押す

### 2. 鍵（シークレット）を登録する
**Settings → Secrets and variables → Actions → New repository secret** で、次を登録します。鍵はチャットやファイルに書かず、必ずここに入れてください。

| 名前 | 必須か | 取り方 |
|---|---|---|
| `ANTHROPIC_API_KEY` | 必須 | Anthropicのコンソール（console.anthropic.com）でAPIキーを発行。Claudeの月額プランとは別の従量課金です。使いすぎ防止に、コンソールで月の上限額を決めておくと安心です |
| `NOTION_TOKEN` | 推奨 | Notionで内部インテグレーションを作り、シークレットをコピー。次に、SUGURU脳DBのページ右上の「…」→「接続」から、作ったインテグレーションを追加 |
| `X_API_KEY` / `X_API_SECRET` / `X_ACCESS_TOKEN` / `X_ACCESS_TOKEN_SECRET` | 任意 | X Developer Portal のアプリ（読み書きの権限付き）のキー。設定しなければ、X記事は作らずPRに原稿を載せるだけになります |

### 3. 動きを決める（任意）
**Settings → Secrets and variables → Actions → Variables** で設定できます。

| 名前 | 値 | 意味 |
|---|---|---|
| `X_ARTICLE_MODE` | `draft`（既定） | マージ後にX記事の**下書き**まで作る。Xのアプリで見て公開する |
| | `publish` | マージ後にX記事を**公開**まで自動で行う |
| | `off` | X記事は作らない |
| `CLAUDE_MODEL` | 例：`claude-sonnet-5-5` | 使うAIのモデル。空欄なら `config.json` の設定 |

### 4. 試しに1本作る
**Actions → コラム下書きの自動作成 → Run workflow** を押すと、すぐに1本作ります。数分でPRが開きます。

### 5. Googleに知らせる
Googleサーチコンソールに ominas.net を登録し、サイトマップ `https://ominas.net/sitemap.xml` を送信してください。新しい記事は、サイトマップから見つけてもらえます。

## 毎日の使い方

1. 朝、下書きのPRが届き、GitHubからメールで通知が来る（PRの説明で代表にメンションしているため。宛先は `config.json` の `notify_github_user`）。制度のテーマの日は、件名に【要確認】が付く
2. 気になるときだけ、PRの説明にある「本文」「公開前に確認してほしい事実」を確認する
3. 何もしなければ18時過ぎに自動で公開。出したくなければ、それまでに **Close pull request**
4. 「人員基準と資格」のテーマだけは、確認して **Merge pull request** を押す
5. note用の原稿はPRの説明に載っているので、コピーしてnoteに貼る

PRにVercelのプレビューが付いたら、そのURLの末尾に `/column/〇〇` を付けると、公開前の見た目も確認できます。

## よくある調整

- **会社・著者の情報（構造化データ）**：`config.json` の `organization` と `author`。記事とコラム一覧のページに、AIや検索エンジンが読み取りやすい形で入ります
- **IndexNowをやめる**：`config.json` の `indexnow.enabled` を `false` にします。鍵ファイル（サイト直下の `<鍵>.txt`）は消さないでください

- **テーマを足す・並べ替える**：`topics.csv` に行を追加します。上の行から順に使います
- **テーマを飛ばす**：`topics.csv` の「状態」の列に `保留` と書きます
- **特定のテーマで今すぐ作る**：Run workflow の「テーマ番号」に `T012` のように入れます
- **書き方を変える**：`prompt.md`（AIへの指示文）を直します
- **相談の案内文・書き手の紹介を変える**：`config.json` の `cta` と `author` を直します。マージすると全記事に反映されます
- **記事の作り方を書き添える**：`config.json` の `ai_disclosure` に文を入れると、書き手の紹介の下に小さく表示します（空欄なら表示しません）
- **Googleアナリティクスを入れる**：`config.json` の `ga4_measurement_id` に `G-` から始まるIDを入れます
- **自動作成を止める**：Actions → コラム下書きの自動作成 → 右上の「…」→ Disable workflow

## 注意

- AIは事実を間違えることがあります。人員基準・加算・媒体の料金などは、PRの「公開前に確認してほしい事実」を必ず見てください
- 取引先の名前など内部の情報が入っていないかも、公開前に確認してください
- XのAPIでX記事を作れるかどうかは、XのAPIの契約内容によります。うまくいかない場合でも、PRに載っている原稿を貼れば使えます

## ファイル

| 場所 | 中身 |
|---|---|
| `automation/topics.csv` | テーマ表（100本） |
| `automation/prompt.md` | AIへの指示文 |
| `automation/config.json` | サイト情報・相談の案内・書き手の紹介・使うAIなど |
| `automation/templates/` | 記事ページとコラム一覧のデザイン |
| `automation/scripts/` | 記事を作る・一覧を作る・X記事を作るプログラム |
| `automation/articles/` | 公開した記事のデータ（ここが元データ） |
| `automation/drafts/` | X記事とnote用の原稿 |
| `column/` | 公開される記事のページ（自動で作られるので直接は直さない） |
| `.github/workflows/` | 毎朝の自動作成と、マージ後の更新の設定 |
