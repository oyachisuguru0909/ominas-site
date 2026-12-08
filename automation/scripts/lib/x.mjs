// X（旧Twitter）のAPIで、X記事（Articles）の下書き作成と公開を行う
import crypto from 'node:crypto';

const API = 'https://api.x.com/2';

function enc(s) {
  return encodeURIComponent(String(s)).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

// OAuth 1.0a（ユーザー認証）の署名ヘッダーを作る。JSONの本文は署名に含めない仕様
function oauthHeader(method, url, creds) {
  const params = {
    oauth_consumer_key: creds.apiKey,
    oauth_nonce: crypto.randomBytes(16).toString('hex'),
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: Math.floor(Date.now() / 1000).toString(),
    oauth_token: creds.accessToken,
    oauth_version: '1.0',
  };
  const paramString = Object.keys(params)
    .sort()
    .map((k) => `${enc(k)}=${enc(params[k])}`)
    .join('&');
  const base = `${method.toUpperCase()}&${enc(url)}&${enc(paramString)}`;
  const key = `${enc(creds.apiSecret)}&${enc(creds.accessSecret)}`;
  params.oauth_signature = crypto.createHmac('sha1', key).update(base).digest('base64');
  return (
    'OAuth ' +
    Object.keys(params)
      .sort()
      .map((k) => `${enc(k)}="${enc(params[k])}"`)
      .join(', ')
  );
}

async function call(method, url, creds, body) {
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: oauthHeader(method, url, creds),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const err = new Error(`X API ${res.status}: ${text.slice(0, 400)}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

const RICH_TYPES = {
  heading: 'header-one',
  subheading: 'header-two',
  paragraph: 'unstyled',
  bullet: 'unordered-list-item',
  numbered: 'ordered-list-item',
};
const PLAIN_PREFIX = { heading: '■ ', subheading: '▼ ', bullet: '・', numbered: '', paragraph: '' };

// 原稿をX記事の本文形式（DraftJSのcontent state）にする
// variant: 'rich-link'（見出し・箇条書き・リンク付き）→ 'rich'（リンクなし）→ 'plain'（全部ふつうの段落）
export function buildContentState(xArticle, link, variant) {
  const blocks = [];
  const entities = [];
  let n = 0;
  for (const b of xArticle.blocks || []) {
    const text = String(b.text || '').trim();
    if (!text) continue;
    n += 1;
    if (variant === 'plain') {
      blocks.push({ text: (PLAIN_PREFIX[b.type] ?? '') + text, type: 'unstyled' });
    } else {
      blocks.push({ text, type: RICH_TYPES[b.type] || 'unstyled' });
    }
  }
  blocks.push({ text: link.lead, type: 'unstyled' });
  if (variant === 'rich-link') {
    blocks.push({ text: link.url, type: 'unstyled', entityRanges: [{ offset: 0, length: link.url.length, key: 0 }] });
    entities.push({ key: 0, type: 'LINK', mutability: 'MUTABLE', data: { url: link.url } });
  } else {
    blocks.push({ text: link.url, type: 'unstyled' });
  }
  return { blocks, entities };
}

// 下書きを作る。形式がはじかれた（400）場合は、より単純な形式で作り直す
export async function createArticleDraft(creds, xArticle, link) {
  const title = String(xArticle.title || '').slice(0, 100);
  let lastErr;
  for (const variant of ['rich-link', 'rich', 'plain']) {
    try {
      const data = await call('POST', `${API}/articles/draft`, creds, {
        title,
        content_state: buildContentState(xArticle, link, variant),
      });
      const id = data?.data?.id;
      if (!id) throw new Error(`X APIの返答に記事IDがありません：${JSON.stringify(data).slice(0, 200)}`);
      return { id, variant };
    } catch (e) {
      lastErr = e;
      if (e.status !== 400) throw e;
      console.warn(`形式「${variant}」ははじかれたため、より単純な形式で再試行します：${e.message}`);
    }
  }
  throw lastErr;
}

export async function publishArticle(creds, articleId) {
  const data = await call('POST', `${API}/articles/${articleId}/publish`, creds);
  return data?.data?.post_id || null;
}
