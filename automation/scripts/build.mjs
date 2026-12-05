// 公開（マージ）後に動くスクリプト：全記事のHTML・コラム一覧・サイトマップを作り直す
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, COLUMN_DIR, loadConfig, loadArticles, todayJST, writeText } from './lib/util.mjs';
import { renderArticle, renderIndex, renderSitemap } from './lib/render.mjs';

const config = loadConfig();
const articles = loadArticles();
const today = todayJST();

for (const a of articles) {
  writeText(path.join(COLUMN_DIR, `${a.slug}.html`), renderArticle(a, config));
}
writeText(path.join(COLUMN_DIR, 'index.html'), renderIndex(articles, config));
writeText(path.join(ROOT, 'sitemap.xml'), renderSitemap(articles, config, today));

const robotsPath = path.join(ROOT, 'robots.txt');
const sitemapLine = `Sitemap: ${config.site_url}/sitemap.xml`;
if (!fs.existsSync(robotsPath)) {
  writeText(robotsPath, `User-agent: *\nAllow: /\n\n${sitemapLine}\n`);
} else if (!fs.readFileSync(robotsPath, 'utf8').includes(sitemapLine)) {
  fs.appendFileSync(robotsPath, `\n${sitemapLine}\n`);
}

console.log(`記事${articles.length}本・コラム一覧・サイトマップを更新しました。`);
