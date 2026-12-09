// 夕方に、開いているコラムの下書きPRを自動で公開（マージ）する。
// - 「制度」のテーマ（config.json の auto_publish.manual_themes）は自動では公開しない
// - 作られてから min_age_hours 時間たっていないPRは、翌日に回す
// - 公開をやめたいPRは、それまでに Close しておく
import { loadConfig, loadTopics, setOutput } from './lib/util.mjs';

const API = process.env.GITHUB_API_URL || 'https://api.github.com';
const repo = process.env.GITHUB_REPOSITORY;
const token = process.env.GH_TOKEN;
const now = process.env.NOW ? new Date(process.env.NOW) : new Date();

async function gh(method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { ok: res.ok, status: res.status, data };
}

const config = loadConfig();
const ap = config.auto_publish || {};
if (ap.enabled === false) {
  console.log('自動公開はオフです（config.json の auto_publish.enabled）。');
  setOutput('merged_count', '0');
  process.exit(0);
}
const manualThemes = ap.manual_themes || [];
const minAgeHours = ap.min_age_hours ?? 3;
const topics = loadTopics();

const list = await gh('GET', `/repos/${repo}/pulls?state=open&base=main&per_page=100`);
if (!list.ok) throw new Error(`PRの一覧を取れませんでした（${list.status}）`);
const drafts = list.data.filter((p) => p.head?.ref?.startsWith('column/') && !p.draft);
console.log(`開いているコラムの下書き：${drafts.length}件`);

let merged = 0;
for (const pr of drafts.sort((a, b) => a.number - b.number)) {
  const id = pr.head.ref.slice('column/'.length);
  const topic = topics.find((t) => t.id === id);
  const theme = topic?.テーマ || '';
  const label = `#${pr.number}「${pr.title}」`;
  if (manualThemes.includes(theme)) {
    console.log(`${label}：制度のテーマ（${theme}）のため、自動では公開しません。`);
    continue;
  }
  const ageHours = (now - new Date(pr.created_at)) / 3600000;
  if (ageHours < minAgeHours) {
    console.log(`${label}：作られてから${ageHours.toFixed(1)}時間のため、次の回に公開します。`);
    continue;
  }
  let res = await gh('PUT', `/repos/${repo}/pulls/${pr.number}/merge`, { merge_method: 'merge' });
  if (!res.ok && [405, 409].includes(res.status)) {
    // マージできるかの計算が終わっていないことがあるので、少し待ってもう一度
    await new Promise((r) => setTimeout(r, Number(process.env.RETRY_WAIT_MS ?? 15000)));
    res = await gh('PUT', `/repos/${repo}/pulls/${pr.number}/merge`, { merge_method: 'merge' });
  }
  if (!res.ok) {
    console.warn(`${label}：公開できませんでした（${res.status}：${res.data?.message || ''}）。手でマージしてください。`);
    continue;
  }
  merged++;
  console.log(`${label}：公開しました。`);
  await gh('DELETE', `/repos/${repo}/git/refs/heads/${pr.head.ref}`); // 使い終わったブランチを片付ける（失敗しても問題なし）
}
console.log(`公開した記事：${merged}件`);
setOutput('merged_count', String(merged));
