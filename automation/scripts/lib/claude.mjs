// Claude（AI）に記事を書いてもらう。
// - 決まった形（JSON）で受け取るために「構造化出力」（output_config.format）を使う
// - 長い記事でも接続が切れないように、ストリーミングで少しずつ受け取る
import http from 'node:http';
import https from 'node:https';
import { sleep } from './util.mjs';

// AIに返してもらう記事一式の形。オブジェクトはすべて additionalProperties: false にする（APIの決まり）
const ARTICLE_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', description: 'ホームページ記事のタイトル。狙う検索キーワードを自然に含め、28〜40文字。' },
    description: { type: 'string', description: '検索結果に出る説明文。80〜120文字。' },
    slug: { type: 'string', description: 'URLに使う英小文字・数字・ハイフンだけの文字列。3〜60文字。例: houday-oubo-konai' },
    lead: { type: 'string', description: '記事冒頭の要約。最初に結論（答え）を書く。2〜4文。' },
    body_html: {
      type: 'string',
      description: '本文のHTML。使えるタグは h2 h3 p ul ol li strong table thead tbody tr th td だけ。属性・リンク・画像は使わない。h2から始め、最後のh2は「まとめ」。',
    },
    x_article: {
      type: 'object',
      description: 'X記事（長文記事）用の原稿。ホームページ記事とは切り口を変える。',
      properties: {
        title: { type: 'string', description: 'X記事のタイトル。思わず開きたくなる具体的な一文。40文字以内。' },
        blocks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              type: { type: 'string', enum: ['heading', 'subheading', 'paragraph', 'bullet', 'numbered'] },
              text: { type: 'string' },
            },
            required: ['type', 'text'],
            additionalProperties: false,
          },
        },
      },
      required: ['title', 'blocks'],
      additionalProperties: false,
    },
    note_post: {
      type: 'object',
      description: 'note用の原稿。ホームページ記事の丸写しにせず、切り口を変えた短い読み物にする。',
      properties: {
        title: { type: 'string' },
        body: { type: 'string', description: 'プレーンテキスト。見出しは行頭に「■」を付ける。800〜1,500字。' },
      },
      required: ['title', 'body'],
      additionalProperties: false,
    },
    fact_check: {
      type: 'array',
      items: { type: 'string' },
      description: '公開前に人が確認すべき事実（制度の要件・数字・日付など）。なければ空の配列。',
    },
    used_notes: {
      type: 'array',
      items: { type: 'integer' },
      description: '実際に使った材料メモの番号（「メモ2」なら 2）。使っていなければ空の配列。',
    },
  },
  required: ['title', 'description', 'slug', 'lead', 'body_html', 'x_article', 'note_post', 'fact_check', 'used_notes'],
  additionalProperties: false,
};

export function buildUserMessage({ topic, notes, config, today, existingTitles }) {
  const lines = [];
  lines.push(`今日の日付：${today}`);
  lines.push('');
  lines.push('# 書くテーマ');
  lines.push(`- テーマ番号：${topic.id}`);
  lines.push(`- 分野：${topic.テーマ}`);
  lines.push(`- 狙う検索キーワード：${topic.検索キーワード}`);
  if (topic.記事タイトル案) lines.push(`- タイトル案（参考）：${topic.記事タイトル案}`);
  if (topic.メモ) lines.push(`- 補足：${topic.メモ}`);
  lines.push('');
  lines.push('# OMINASについて（事実として書いてよい情報）');
  for (const f of config.service_facts) lines.push(`- ${f}`);
  lines.push('');
  lines.push('# 材料メモ（代表・大矢知のメモ帳「SUGURU脳DB」から）');
  if (notes.length) {
    lines.push('OMINASにしかない体験・考え方として使ってよい。ただし、取引先の会社名・個人名・金額などの内部情報は書かず、一般化して使うこと。テーマに関係しないメモは使わないこと。');
    notes.forEach((n, i) => {
      lines.push('');
      lines.push(`## メモ${i + 1}：${n.title}（${n.type || '種別なし'}／${n.date || '日付なし'}）`);
      if (n.learning) lines.push(n.learning);
      if (n.action) lines.push(`アクション：${n.action}`);
    });
  } else {
    lines.push('今回は材料メモがありません。体験談・事例・具体的な数字は作らず、一般的に正しい内容と、すぐ実行できる手順で書くこと。');
  }
  if (existingTitles.length) {
    lines.push('');
    lines.push('# 公開済みの記事（内容が重ならないようにする）');
    for (const t of existingTitles.slice(0, 60)) lines.push(`- ${t}`);
  }
  lines.push('');
  lines.push('上の指示とルールに従って、記事一式を決められたJSONの形で返してください。');
  return lines.join('\n');
}

class ApiError extends Error {
  constructor(message, { status, retriable = false, body = '' } = {}) {
    super(message);
    this.status = status;
    this.retriable = retriable;
    this.body = body;
  }
}

const RETRIABLE_STATUS = [408, 409, 429, 500, 502, 503, 504, 529];
const RETRIABLE_STREAM_ERRORS = ['overloaded_error', 'api_error', 'rate_limit_error', 'timeout_error'];

// 1回分のリクエスト。ストリーミングで受け取り、本文のテキスト・停止理由・使用量を返す
function streamOnce({ baseUrl, apiKey, version, body, idleMs, progress }) {
  return new Promise((resolve, reject) => {
    const url = new URL('/v1/messages', baseUrl);
    const lib = url.protocol === 'http:' ? http : https;
    const payload = JSON.stringify({ ...body, stream: true });
    let idleTimedOut = false;
    const idleError = () =>
      new ApiError(`${Math.round(idleMs / 60000)}分間、AIから応答がありませんでした。`, { retriable: true });

    const req = lib.request(
      url,
      {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'anthropic-version': version,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
          accept: 'text/event-stream',
        },
      },
      (res) => {
        res.setEncoding('utf8'); // 日本語の文字が途中で分かれても正しくつなぐ
        if (res.statusCode !== 200) {
          let text = '';
          res.on('data', (c) => (text += c));
          res.on('end', () =>
            reject(
              new ApiError(`Claude API ${res.statusCode}: ${text.slice(0, 500)}`, {
                status: res.statusCode,
                retriable: RETRIABLE_STATUS.includes(res.statusCode),
                body: text,
              }),
            ),
          );
          res.on('error', (e) => reject(idleTimedOut ? idleError() : new ApiError(`応答の受信に失敗しました：${e.message}`, { retriable: true })));
          return;
        }

        const state = { text: '', stopReason: null, usage: {}, error: null, done: false };
        const handle = (data) => {
          switch (data.type) {
            case 'message_start':
              state.usage.input_tokens = data.message?.usage?.input_tokens;
              break;
            case 'content_block_delta':
              if (data.delta?.type === 'text_delta') {
                state.text += data.delta.text;
                progress.chars = state.text.length;
              }
              break;
            case 'message_delta':
              if (data.delta?.stop_reason) state.stopReason = data.delta.stop_reason;
              if (data.usage?.output_tokens != null) state.usage.output_tokens = data.usage.output_tokens;
              if (data.usage?.input_tokens != null) state.usage.input_tokens = data.usage.input_tokens;
              break;
            case 'message_stop':
              state.done = true;
              break;
            case 'error': {
              const type = data.error?.type || 'error';
              state.error = new ApiError(`Claude API（受信中のエラー）${type}: ${data.error?.message || ''}`, {
                retriable: RETRIABLE_STREAM_ERRORS.includes(type),
              });
              break;
            }
            default:
              break; // ping、考え中（thinking）などは使わない
          }
        };

        let buf = '';
        res.on('data', (chunk) => {
          buf = (buf + chunk).replace(/\r\n/g, '\n');
          let idx;
          while ((idx = buf.indexOf('\n\n')) !== -1) {
            const raw = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            const dataLines = raw
              .split('\n')
              .filter((l) => l.startsWith('data:'))
              .map((l) => l.slice(5).replace(/^ /, ''));
            if (!dataLines.length) continue;
            try {
              handle(JSON.parse(dataLines.join('\n')));
            } catch {
              // 読めない行は飛ばす
            }
          }
        });
        res.on('end', () => {
          if (idleTimedOut) return reject(idleError());
          if (state.error) return reject(state.error);
          if (!state.done) return reject(new ApiError('AIの応答が途中で途切れました。', { retriable: true }));
          resolve(state);
        });
        res.on('error', (e) =>
          reject(idleTimedOut ? idleError() : new ApiError(`受信中に接続が切れました：${e.message}`, { retriable: true })),
        );
      },
    );
    // 長い「考え中」の間も、途中の回線に切られないようにする
    req.on('socket', (s) => s.setKeepAlive(true, 30000));
    req.setTimeout(idleMs, () => {
      idleTimedOut = true;
      req.destroy(idleError());
    });
    req.on('error', (e) =>
      reject(e instanceof ApiError ? e : idleTimedOut ? idleError() : new ApiError(`AIに接続できませんでした：${e.message}`, { retriable: true })),
    );
    req.end(payload);
  });
}

export async function generateWithClaude({
  apiKey,
  model,
  maxTokens,
  system,
  user,
  baseUrl = process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com',
  waits = [20000, 45000, 90000],
  idleMs = 10 * 60 * 1000,
}) {
  const body = {
    model,
    max_tokens: maxTokens,
    system,
    messages: [{ role: 'user', content: user }],
    output_config: { format: { type: 'json_schema', schema: ARTICLE_SCHEMA } },
  };
  let version = '2023-06-01';
  let triedNewVersion = false;
  let attempt = 0;
  for (;;) {
    const started = Date.now();
    const progress = { chars: 0 };
    const timer = setInterval(() => {
      const sec = Math.round((Date.now() - started) / 1000);
      console.log(`AIが執筆中です（${sec}秒経過・受信${progress.chars}文字）`);
    }, 60000);
    let result;
    try {
      result = await streamOnce({ baseUrl, apiKey, version, body, idleMs, progress });
    } catch (e) {
      // 構造化出力の指定がこのAPIバージョンで通らない場合は、新しいバージョンで1回だけ試す
      if (e.status === 400 && !triedNewVersion && /output_config/.test(e.body || '')) {
        triedNewVersion = true;
        version = '2026-10-21';
        console.warn('新しいAPIバージョンで再試行します。');
        continue;
      }
      if (!e.retriable || attempt >= waits.length) throw e;
      console.warn(`${e.message}\n${waits[attempt] / 1000}秒待って再試行します。`);
      await sleep(waits[attempt]);
      attempt++;
      continue;
    } finally {
      clearInterval(timer);
    }

    if (result.stopReason === 'max_tokens') {
      throw new Error('AIの出力が上限に達して途中で切れました。automation/config.json の ai.max_tokens を増やしてください。');
    }
    if (result.stopReason === 'refusal') {
      throw new Error('AIがこのテーマの執筆を断りました。topics.csv でこのテーマの状態を「保留」にしてください。');
    }
    try {
      return { article: JSON.parse(result.text), usage: result.usage };
    } catch {
      throw new Error(`AIの返答をJSONとして読めませんでした（停止理由：${result.stopReason}）：${result.text.slice(0, 300)}`);
    }
  }
}

export function validateArticle(a) {
  const missing = ['title', 'description', 'slug', 'lead', 'body_html'].filter((k) => !a?.[k] || typeof a[k] !== 'string');
  if (missing.length) throw new Error(`記事データに不足があります：${missing.join(', ')}`);
  if (!a.x_article?.blocks?.length) throw new Error('X記事の原稿がありません。');
  if (!a.note_post?.body) throw new Error('note用の原稿がありません。');
  if (!Array.isArray(a.fact_check)) a.fact_check = [];
  if (!Array.isArray(a.used_notes)) a.used_notes = [];
  return a;
}
