// 公開（マージ）後に動くスクリプト：まだXに出していない記事を1本選び、X記事の下書きを作る
// X_ARTICLE_MODE: off（何もしない）／ draft（下書きまで。既定）／ publish（公開まで）
import fs from 'node:fs';
import path from 'node:path';
import { ARTICLES_DIR, DRAFTS_DIR, loadConfig, loadArticles, readJSON, writeJSON, sleep } from './lib/util.mjs';
import { articleUrl } from './lib/render.mjs';
import { createArticleDraft, publishArticle } from './lib/x.mjs';

const mode = (process.env.X_ARTICLE_MODE || 'draft').trim();
if (mode === 'off') {
  console.log('X記事の作成はオフになっています（X_ARTICLE_MODE=off）。');
  process.exit(0);
}
const creds = {
  apiKey: process.env.X_API_KEY,
  apiSecret: process.env.X_API_SECRET,
  accessToken: process.env.X_ACCESS_TOKEN,
  accessSecret: process.env.X_ACCESS_TOKEN_SECRET,
};
if (Object.values(creds).some((v) => !v)) {
  console.log('XのAPIキーが未設定のため、X記事の作成はスキップします。');
  process.exit(0);
}

const config = loadConfig();
const target = loadArticles().find(
  (a) => (a.x?.status || 'pending') === 'pending' && fs.existsSync(path.join(DRAFTS_DIR, a.slug, 'x.json'))
);
if (!target) {
  console.log('Xに出す記事はありません。');
  process.exit(0);
}

const articlePath = path.join(ARTICLES_DIR, `${target.slug}.json`);
const article = readJSON(articlePath);
const draft = readJSON(path.join(DRAFTS_DIR, target.slug, 'x.json'));
const url = articleUrl(config, target.slug);
const link = draft.link || { lead: config.x.link_text, url };

async function waitUntilLive(u) {
  for (let i = 0; i < 20; i++) {
    try {
      const res = await fetch(u, { method: 'GET', redirect: 'follow' });
      if (res.ok) return true;
    } catch {
      // まだ公開されていない
    }
    await sleep(15000);
  }
  return false;
}

try {
  const { id, variant } = await createArticleDraft(creds, draft, link);
  article.x = { status: 'draft', article_id: id, format: variant, drafted_at: new Date().toISOString() };
  console.log(`X記事の下書きを作りました（ID: ${id}／形式: ${variant}）。`);
  if (mode === 'publish') {
    const live = await waitUntilLive(url);
    if (!live) console.warn('ホームページの記事の公開を確認できませんでしたが、X記事を公開します。');
    const postId = await publishArticle(creds, id);
    article.x = { ...article.x, status: 'published', post_id: postId, published_at: new Date().toISOString() };
    console.log(`X記事を公開しました（投稿ID: ${postId}）。`);
  }
} catch (e) {
  if (e.status && e.status >= 400 && e.status < 500) {
    article.x = { status: 'error', error: e.message.slice(0, 500), failed_at: new Date().toISOString() };
    console.error(`X記事を作れませんでした。設定かAPIの利用プランを確認してください：${e.message}`);
  } else {
    console.error(`一時的なエラーのため、次回にもう一度試します：${e.message}`);
  }
}
writeJSON(articlePath, article);
