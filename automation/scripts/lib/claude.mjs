// Claude（AI）に記事を書いてもらう。決まった形（JSON）で受け取るために「構造化出力」を使う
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
      items: { type: 'string' },
      description: '実際に使った材料メモのタイトル。使っていなければ空の配列。',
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

async function request(body, apiKey, version) {
  return fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': version,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15 * 60 * 1000),
  });
}

export async function generateWithClaude({ apiKey, model, maxTokens, system, user }) {
  const body = {
    model,
    max_tokens: maxTokens,
    system,
    messages: [{ role: 'user', content: user }],
    output_config: { format: { type: 'json_schema', schema: ARTICLE_SCHEMA } },
  };
  let version = '2023-06-01';
  const waits = [20000, 45000, 90000];
  for (let attempt = 0; ; attempt++) {
    const res = await request(body, apiKey, version);
    if (res.ok) {
      const data = await res.json();
      if (data.stop_reason === 'max_tokens') {
        throw new Error('AIの出力が途中で切れました。automation/config.json の ai.max_tokens を増やしてください。');
      }
      if (data.stop_reason === 'refusal') {
        throw new Error('AIがこのテーマの執筆を断りました。topics.csv でこのテーマを「保留」にしてください。');
      }
      const text = (data.content || [])
        .filter((c) => c.type === 'text')
        .map((c) => c.text)
        .join('');
      let article;
      try {
        article = JSON.parse(text);
      } catch {
        throw new Error(`AIの返答をJSONとして読めませんでした：${text.slice(0, 300)}`);
      }
      return { article, usage: data.usage };
    }
    const text = await res.text();
    // 構造化出力の指定がこのAPIバージョンで通らない場合は、新しいバージョンで1回だけ試す
    if (res.status === 400 && version === '2023-06-01' && /output_config/.test(text)) {
      console.warn('新しいAPIバージョンで再試行します。');
      version = '2026-10-21';
      continue;
    }
    const retriable = [429, 500, 502, 503, 529].includes(res.status);
    if (!retriable || attempt >= waits.length) {
      throw new Error(`Claude API ${res.status}: ${text.slice(0, 500)}`);
    }
    console.warn(`Claude API ${res.status}。${waits[attempt] / 1000}秒待って再試行します。`);
    await sleep(waits[attempt]);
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
