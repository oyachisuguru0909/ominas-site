// 共通の小さな道具（ファイル操作・CSV・日付・HTMLの整形）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '../../..');
export const AUTO = path.join(ROOT, 'automation');
export const ARTICLES_DIR = path.join(AUTO, 'articles');
export const DRAFTS_DIR = path.join(AUTO, 'drafts');
export const COLUMN_DIR = path.join(ROOT, 'column');

export function readText(p) {
  return fs.readFileSync(p, 'utf8');
}

export function writeText(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text, 'utf8');
}

export function readJSON(p) {
  return JSON.parse(readText(p));
}

export function writeJSON(p, obj) {
  writeText(p, JSON.stringify(obj, null, 2) + '\n');
}

export function loadConfig() {
  return readJSON(path.join(AUTO, 'config.json'));
}

// 公開済み（またはPRで追加される）記事のデータを全部読む
export function loadArticles() {
  if (!fs.existsSync(ARTICLES_DIR)) return [];
  return fs
    .readdirSync(ARTICLES_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => readJSON(path.join(ARTICLES_DIR, f)))
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.id || '').localeCompare(a.id || ''));
}

// ダブルクォート・改行入りにも対応した簡易CSVパーサー
export function parseCSV(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((v) => v.trim() !== '')) rows.push(row);
      row = [];
    } else {
      field += c;
    }
  }
  row.push(field);
  if (row.some((v) => v.trim() !== '')) rows.push(row);
  const header = rows.shift().map((h) => h.trim());
  return rows.map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] || '').trim()])));
}

export function loadTopics() {
  return parseCSV(readText(path.join(AUTO, 'topics.csv')));
}

// 日本時間の日付（YYYY-MM-DD）
export function todayJST() {
  const d = new Date(Date.now() + 9 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

export function dateJP(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return `${y}年${m}月${d}日`;
}

export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// AIが書いた本文HTMLを、許可したタグだけに絞る（属性はすべて外す）
const ALLOWED = new Set(['h2', 'h3', 'p', 'ul', 'ol', 'li', 'strong', 'em', 'br', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'blockquote']);
export function sanitizeHtml(html) {
  let s = String(html || '');
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  s = s.replace(/<(script|style|iframe|object|embed|form|svg)[\s\S]*?<\/\1>/gi, '');
  s = s.replace(/<h1(\s[^>]*)?>/gi, '<h2>').replace(/<\/h1>/gi, '</h2>');
  s = s.replace(/<b(\s[^>]*)?>/gi, '<strong>').replace(/<\/b>/gi, '</strong>');
  s = s.replace(/<\/?([a-zA-Z0-9]+)(\s[^>]*)?\/?>/g, (m, tag) => {
    const t = tag.toLowerCase();
    if (!ALLOWED.has(t)) return '';
    if (t === 'br') return '<br>';
    return m.startsWith('</') ? `</${t}>` : `<${t}>`;
  });
  return s.trim();
}

export function stripTags(html) {
  return String(html || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

// h2に番号付きのidを振り、目次用の一覧を返す。表は横スクロールできる箱で包む
export function decorateBody(html) {
  const toc = [];
  let n = 0;
  let out = html.replace(/<h2>([\s\S]*?)<\/h2>/g, (m, inner) => {
    n += 1;
    const id = `sec-${n}`;
    toc.push({ id, text: stripTags(inner) });
    return `<h2 id="${id}">${inner}</h2>`;
  });
  out = out.replace(/<table>/g, '<div class="table-scroll"><table>').replace(/<\/table>/g, '</table></div>');
  return { html: out, toc };
}

// HTML本文を、PRで読みやすいプレーンテキストにする
export function htmlToReadable(html) {
  return String(html || '')
    .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/g, '\n\n■ $1\n')
    .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/g, '\n\n▼ $1\n')
    .replace(/<li>([\s\S]*?)<\/li>/g, '・$1\n')
    .replace(/<\/p>/g, '\n\n')
    .replace(/<br>/g, '\n')
    .replace(/<\/tr>/g, '\n')
    .replace(/<\/t[hd]>/g, ' ｜ ')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function isValidSlug(slug) {
  return typeof slug === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) && slug.length >= 3 && slug.length <= 60;
}

// <script type="application/ld+json"> に安全に埋め込むためのJSON
export function jsonForScript(obj) {
  return JSON.stringify(obj).replace(/</g, '\\u003c');
}

// GitHub Actionsの出力に値を渡す
export function setOutput(name, value) {
  const v = String(value ?? '').replace(/[\r\n]+/g, ' ');
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${v}\n`);
  } else {
    console.log(`[output] ${name}=${v}`);
  }
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
