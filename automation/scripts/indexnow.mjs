// 新しく公開した・更新したページを、IndexNowで検索エンジン（Bingなど）にすぐ知らせる。
// - Bingに早く登録されると、Bingを使うAI検索（Copilot、一部のChatGPT検索など）にも早く載りやすくなる。Googleは対象外
// - サイトマップのページのうち、まだ知らせていないもの・更新日（lastmod）が変わったものだけを知らせる
// - 公開（Vercelへの反映）が終わってから知らせるため、ページが開けるようになるまで待つ
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, AUTO, loadConfig, readJSON, writeJSON, sleep } from './lib/util.mjs';

const config = loadConfig();
const inx = config.indexnow || {};
if (!inx.enabled || !inx.key) {
  console.log('IndexNowはオフです（config.json の indexnow）。');
  process.exit(0);
}
const site = config.site_url.replace(/\/$/, '');
const host = new URL(site).host;
const keyUrl = `${site}/${inx.key}.txt`;
const statePath = path.join(AUTO, 'state', 'indexnow.json');
const state = fs.existsSync(statePath) ? readJSON(statePath) : { sent: {} };
state.sent ||= {};

const xml = fs.readFileSync(path.join(ROOT, 'sitemap.xml'), 'utf8');
const entries = [...xml.matchAll(/<url>\s*<loc>([^<]+)<\/loc>(?:\s*<lastmod>([^<]+)<\/lastmod>)?/g)].map((m) => ({
  url: m[1].trim(),
  lastmod: (m[2] || '').trim(),
}));
const targets = entries.filter((e) => e.url.startsWith(site) && state.sent[e.url] !== e.lastmod);
if (!targets.length) {
  console.log('新しく知らせるページはありません。');
  process.exit(0);
}

// 公開が終わるまで待つ（鍵ファイルとページが開けるようになったら知らせる）
const checkBase = (process.env.SITE_CHECK_BASE || site).replace(/\/$/, '');
const live = async (url, expect) => {
  try {
    const res = await fetch(url.replace(site, checkBase), { redirect: 'follow', headers: { 'cache-control': 'no-cache' } });
    if (!res.ok) return false;
    return expect ? (await res.text()).trim() === expect : true;
  } catch {
    return false;
  }
};
const deadline = Date.now() + Number(process.env.WAIT_MS ?? 6 * 60 * 1000);
const pollMs = Number(process.env.POLL_MS ?? 15000);
let waiting = [{ url: keyUrl, expect: inx.key }, ...targets.map((e) => ({ url: e.url }))];
for (;;) {
  const still = [];
  for (const w of waiting) if (!(await live(w.url, w.expect))) still.push(w);
  waiting = still;
  if (!waiting.length || Date.now() >= deadline) break;
  await sleep(pollMs);
}
if (waiting.some((w) => w.url === keyUrl)) {
  console.warn('IndexNowの鍵ファイルがまだ公開されていないため、今回は知らせません（次の公開のときに知らせます）。');
  process.exit(0);
}
const ready = targets.filter((e) => !waiting.some((w) => w.url === e.url));
for (const w of waiting) console.warn(`まだ開けないページのため、今回は知らせません：${w.url}`);
if (!ready.length) process.exit(0);

const endpoint = process.env.INDEXNOW_ENDPOINT || 'https://api.indexnow.org/indexnow';
let res;
try {
  res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ host, key: inx.key, keyLocation: keyUrl, urlList: ready.map((e) => e.url) }),
  });
} catch (e) {
  console.warn(`IndexNowに接続できませんでした（${e.message}）。次の公開のときにもう一度知らせます。`);
  process.exit(0);
}
if (res.status === 200 || res.status === 202) {
  for (const e of ready) state.sent[e.url] = e.lastmod;
  writeJSON(statePath, state);
  console.log(`IndexNowで${ready.length}件のページを知らせました。`);
  for (const e of ready) console.log(`- ${e.url}`);
} else {
  console.warn(`IndexNowへの通知が受け付けられませんでした（${res.status}：${(await res.text()).slice(0, 200)}）。次の公開のときにもう一度知らせます。`);
}
