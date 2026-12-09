// 毎朝動くスクリプト：テーマを1つ選び、AIに記事一式を書かせて、ファイルを作る
// 使い方（ローカルで試す）: MOCK_AI=1 node automation/scripts/generate.mjs
import fs from 'node:fs';
import path from 'node:path';
import {
  AUTO,
  ARTICLES_DIR,
  DRAFTS_DIR,
  COLUMN_DIR,
  loadConfig,
  loadArticles,
  loadTopics,
  todayJST,
  readText,
  writeText,
  writeJSON,
  sanitizeHtml,
  isValidSlug,
  htmlToReadable,
  setOutput,
} from './lib/util.mjs';
import { fetchNotes, pickNotes, describeUsedNotes } from './lib/notion.mjs';
import { buildUserMessage, generateWithClaude, validateArticle } from './lib/claude.mjs';
import { renderArticle, articleUrl } from './lib/render.mjs';

function fail(msg) {
  console.error(`エラー：${msg}`);
  process.exit(1);
}

const config = loadConfig();
const today = todayJST();
const articles = loadArticles();
const topics = loadTopics();
const used = new Set(articles.map((a) => a.id));
const excluded = new Set(
  (process.env.EXCLUDE_TOPICS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
);

// 1. テーマを選ぶ
let topic;
const forced = (process.env.TOPIC_ID || '').trim();
if (forced) {
  topic = topics.find((t) => t.id === forced);
  if (!topic) fail(`テーマ番号 ${forced} が topics.csv にありません。`);
  if (used.has(forced) && process.env.FORCE !== '1') fail(`${forced} はすでに記事になっています。`);
} else {
  topic = topics.find((t) => !used.has(t.id) && !excluded.has(t.id) && (t.状態 || '') !== '保留');
}
if (!topic) {
  console.log('使えるテーマが残っていません。topics.csv にテーマを追加してください。');
  setOutput('created', 'false');
  process.exit(0);
}
console.log(`テーマ：${topic.id}「${topic.検索キーワード}」`);

// 2. SUGURU脳DBから材料を集める
let notes = [];
let notesStatus = '';
if (process.env.NOTION_TOKEN) {
  try {
    const all = await fetchNotes(process.env.NOTION_TOKEN, config.notion);
    const keywords = [...topic.検索キーワード.split(/\s+/), ...(topic.材料キーワード || '').split(/[,、，]/)];
    notes = pickNotes(all, keywords, { excludeTypes: config.notion.exclude_types, max: config.notion.max_notes });
    notesStatus = `SUGURU脳DBの${all.length}件のメモから、${notes.length}件を材料の候補にしました。`;
  } catch (e) {
    notesStatus = `SUGURU脳DBを読めませんでした（${e.message}）。材料なしで書いています。`;
    console.warn(notesStatus);
  }
} else {
  notesStatus = 'NOTION_TOKEN が未設定のため、SUGURU脳DBは使っていません。';
}
console.log(notesStatus);

// 3. AIに書いてもらう
const system = readText(path.join(AUTO, 'prompt.md'));
const user = buildUserMessage({ topic, notes, config, today, existingTitles: articles.map((a) => a.title) });
let raw;
let modelUsed = 'mock';
if (process.env.MOCK_AI === '1') {
  raw = JSON.parse(readText(path.join(AUTO, 'scripts', 'fixtures', 'sample-article.json')));
} else {
  if (!process.env.ANTHROPIC_API_KEY) fail('ANTHROPIC_API_KEY が設定されていません。GitHubのSecretsに登録してください。');
  modelUsed = process.env.CLAUDE_MODEL || config.ai.model;
  const { article, usage } = await generateWithClaude({
    apiKey: process.env.ANTHROPIC_API_KEY,
    model: modelUsed,
    maxTokens: config.ai.max_tokens,
    system,
    user,
  });
  raw = article;
  console.log(`AIの使用量：入力${usage?.input_tokens}トークン／出力${usage?.output_tokens}トークン`);
}
const a = validateArticle(raw);

// 4. 整えて保存する
let slug = isValidSlug(a.slug) ? a.slug : topic.id.toLowerCase();
const taken = (s) => fs.existsSync(path.join(ARTICLES_DIR, `${s}.json`)) || fs.existsSync(path.join(COLUMN_DIR, `${s}.html`));
if (taken(slug)) {
  let i = 2;
  while (taken(`${slug}-${i}`)) i++;
  slug = `${slug}-${i}`;
}
const body = sanitizeHtml(a.body_html);
const warnings = [];
if (!/<h2>/.test(body)) warnings.push('本文に見出し（h2）がありません。');
const missingWords = topic.検索キーワード.split(/\s+/).filter((w) => w && !a.title.includes(w));
if (missingWords.length) warnings.push(`タイトルに検索キーワードの一部（${missingWords.join('・')}）が入っていません。`);

const usedNotes = describeUsedNotes(a.used_notes, notes);

const article = {
  id: topic.id,
  slug,
  title: a.title.trim(),
  description: a.description.trim(),
  lead: a.lead.trim(),
  body_html: body,
  theme: topic.テーマ,
  keyword: topic.検索キーワード,
  date: today,
  updated: today,
  fact_check: a.fact_check,
  used_notes: usedNotes,
  model: modelUsed,
  x: { status: 'pending' },
};
const url = articleUrl(config, slug);
writeJSON(path.join(ARTICLES_DIR, `${slug}.json`), article);
writeJSON(path.join(DRAFTS_DIR, slug, 'x.json'), {
  title: a.x_article.title,
  blocks: a.x_article.blocks,
  link: { lead: config.x.link_text, url },
});
const noteText = `${a.note_post.title}\n\n${a.note_post.body.trim()}\n\n${config.note.link_text}\n${url}\n`;
writeText(path.join(DRAFTS_DIR, slug, 'note.md'), noteText);
writeText(path.join(COLUMN_DIR, `${slug}.html`), renderArticle(article, config));
console.log(`作成：column/${slug}.html`);

// 5. PR（確認画面）の説明文を作る
const xText = a.x_article.blocks
  .map((b) => ({ heading: '■ ', subheading: '▼ ', bullet: '・', numbered: '・' }[b.type] || '') + b.text)
  .join('\n\n');
const fence = '````';
// 自動公開するか（制度のテーマは手動）と、公開が今日か明日か
const ap = config.auto_publish || {};
const autoOn = ap.enabled !== false && !(ap.manual_themes || []).includes(article.theme);
const [hh, mm] = String(ap.publish_time_jst || '18:13').split(':').map(Number);
const nowMs = process.env.NOW ? new Date(process.env.NOW).getTime() : Date.now();
const jst = new Date(nowMs + 9 * 3600000);
const publishMs = Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate(), hh, mm) - 9 * 3600000;
const day = nowMs + (ap.min_age_hours ?? 3) * 3600000 <= publishMs ? '今日' : '明日';

const pr = [];
// 代表あてにメンションして、GitHubから通知メールが届くようにする
const notifyUser = (config.notify_github_user || '').trim();
if (notifyUser) {
  pr.push(
    autoOn
      ? `@${notifyUser} 今日のコラムの下書きです。何もしなければ${day}の${ap.time_label || '夕方'}に自動で公開されます。`
      : `@${notifyUser} 【確認が必要です】今日の下書きは制度のテーマのため、自動では公開されません。中身を確認して、問題なければマージしてください。`
  );
  pr.push('');
}
pr.push(`## 今日のコラム下書き`);
pr.push('');
pr.push(`**${article.title}**`);
pr.push('');
pr.push(`- 狙う検索キーワード：${article.keyword}`);
pr.push(`- 分野：${article.theme}（テーマ番号 ${article.id}）`);
pr.push(`- 公開されるURL：${url}`);
pr.push('');
pr.push('### 公開のしかた');
if (autoOn) {
  pr.push(`- **何もしなければ、${day}の${ap.time_label || '夕方'}に自動で公開されます**`);
  pr.push('- 公開したくない場合は、それまでにこの画面の下の **Close pull request** を押してください。翌日は次のテーマで作ります');
  pr.push('- すぐに公開したい場合は **Merge pull request** を押してください');
} else {
  pr.push(`- **このテーマ（${article.theme}）は制度の内容を含むため、自動では公開されません**`);
  pr.push('- 下の「公開前に確認してほしい事実」を確かめて、問題なければ **Merge pull request** を押すと公開されます');
  pr.push('- 出したくない場合は **Close pull request** を押してください。翌日は次のテーマで作ります');
}
pr.push('- 見た目を確認したい場合は、Vercelのプレビューが付いたら、そのURLの末尾に `/column/' + slug + '` を付けて開いてください');
pr.push('');
if (warnings.length) {
  pr.push('### 自動チェックで気になった点');
  for (const w of warnings) pr.push(`- ${w}`);
  pr.push('');
}
pr.push('### 公開前に確認してほしい事実');
if (a.fact_check.length) for (const f of a.fact_check) pr.push(`- [ ] ${f}`);
else pr.push('- 特になし');
pr.push('');
pr.push('### 材料にしたSUGURU脳DBのメモ');
pr.push(notesStatus);
if (usedNotes.length) {
  pr.push(`このうち${usedNotes.length}件を記事に使いました（公開リポジトリのため題名は載せていません。リンクはNotionにログインすると開けます）。`);
  for (const n of usedNotes) pr.push(`- [メモ${n.no}](${n.link})（${n.type || '種別なし'}・${n.date || '日付なし'}）`);
}
pr.push('');
pr.push('<details><summary>本文（テキスト版）</summary>');
pr.push('');
pr.push(fence);
pr.push(`${article.lead}\n\n${htmlToReadable(body)}`);
pr.push(fence);
pr.push('</details>');
pr.push('');
pr.push('<details><summary>X記事の原稿（公開後に自動で下書きを作ります）</summary>');
pr.push('');
pr.push(fence);
pr.push(`${a.x_article.title}\n\n${xText}\n\n${config.x.link_text}\n${url}`);
pr.push(fence);
pr.push('</details>');
pr.push('');
pr.push('<details><summary>note用の原稿（コピーして貼り付けてください）</summary>');
pr.push('');
pr.push(fence);
pr.push(noteText.trim());
pr.push(fence);
pr.push('</details>');
pr.push('');
pr.push(`<sub>作成：${modelUsed}／${today}</sub>`);
const prBody = pr.join('\n');
if (process.env.PR_BODY_PATH) writeText(process.env.PR_BODY_PATH, prBody);
else console.log('\n----- PRの説明文 -----\n' + prBody);

setOutput('created', 'true');
setOutput('topic_id', topic.id);
setOutput('slug', slug);
setOutput('title', article.title.slice(0, 80));
setOutput('pr_title', `${autoOn ? '【コラム下書き】' : '【要確認・コラム下書き】'}${article.title.slice(0, 80)}`);
