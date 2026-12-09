// SUGURU脳DB（Notion）から、記事の材料になるメモを集める
const API = 'https://api.notion.com/v1';

function plain(richArray) {
  return (richArray || []).map((r) => r.plain_text || '').join('');
}

function toNote(page) {
  const p = page.properties || {};
  return {
    id: page.id || '',
    title: plain(p['名前']?.title),
    learning: plain(p['学び']?.rich_text),
    action: plain(p['アクション']?.rich_text),
    type: p['種別']?.select?.name || '',
    date: p['日付']?.date?.start || '',
    url: page.url || '',
  };
}

async function queryAll(url, version, token, maxPages) {
  const results = [];
  let cursor;
  while (results.length < maxPages) {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Notion-Version': version,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        page_size: 100,
        ...(cursor ? { start_cursor: cursor } : {}),
        sorts: [{ timestamp: 'created_time', direction: 'descending' }],
      }),
    });
    if (!res.ok) {
      const text = await res.text();
      const err = new Error(`Notion API ${res.status}: ${text.slice(0, 300)}`);
      err.status = res.status;
      throw err;
    }
    const data = await res.json();
    results.push(...(data.results || []));
    if (!data.has_more || !data.next_cursor) break;
    cursor = data.next_cursor;
  }
  return results;
}

// データベースの中にあるデータソースのIDを調べる（設定のIDが合わないときの予備）
async function findDataSourceId(token, databaseId) {
  const res = await fetch(`${API}/databases/${databaseId}`, {
    headers: { Authorization: `Bearer ${token}`, 'Notion-Version': '2025-09-03' },
  });
  if (!res.ok) {
    const text = await res.text();
    const err = new Error(`Notion API ${res.status}: ${text.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  const id = data.data_sources?.[0]?.id;
  if (!id) throw new Error('データベースの中にデータソースが見つかりません。');
  return id;
}

export async function fetchNotes(token, notionConfig) {
  const max = notionConfig.max_pages_to_scan || 500;
  const errors = [];
  // 1. 設定にあるデータソースIDで読む
  try {
    const pages = await queryAll(`${API}/data_sources/${notionConfig.data_source_id}/query`, '2025-09-03', token, max);
    return pages.map(toNote);
  } catch (e) {
    if (e.status === 401) throw new Error(`NOTION_TOKEN が正しくありません（${e.message}）`);
    errors.push(`データソース：${e.message}`);
  }
  // 2. データベースIDからデータソースIDを調べ直して読む
  try {
    const dsId = await findDataSourceId(token, notionConfig.database_id);
    const pages = await queryAll(`${API}/data_sources/${dsId}/query`, '2025-09-03', token, max);
    return pages.map(toNote);
  } catch (e) {
    errors.push(`データベース：${e.message}`);
  }
  // 3. 古いAPIで読む
  try {
    const pages = await queryAll(`${API}/databases/${notionConfig.database_id}/query`, '2022-06-28', token, max);
    return pages.map(toNote);
  } catch (e) {
    errors.push(`旧API：${e.message}`);
  }
  throw new Error(errors.join(' ／ '));
}

// テーマのキーワードに近いメモを、点数の高い順に選ぶ
export function pickNotes(notes, keywords, { excludeTypes = [], max = 6 } = {}) {
  const words = [...new Set(keywords.map((w) => w.trim()).filter((w) => w.length >= 2))];
  const scored = notes
    .filter((n) => n.title || n.learning)
    .filter((n) => !excludeTypes.includes(n.type))
    .map((n) => {
      let score = 0;
      for (const w of words) {
        if (n.title.includes(w)) score += 3;
        if (n.learning.includes(w)) score += 1;
        if (n.action.includes(w)) score += 1;
      }
      return { ...n, score };
    })
    .filter((n) => n.score > 0)
    .sort((a, b) => b.score - a.score || (b.date || '').localeCompare(a.date || ''));
  return scored.slice(0, max);
}

// AIが使ったと答えたメモ（番号）を、公開しても問題のない情報（種別・日付・Notionのリンク）にする。
// このリポジトリは公開されているため、メモの題名や中身は残さない。
export function describeUsedNotes(usedNumbers, notes) {
  const seen = new Set();
  const out = [];
  for (const raw of Array.isArray(usedNumbers) ? usedNumbers : []) {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > notes.length || seen.has(n)) continue;
    seen.add(n);
    const note = notes[n - 1];
    const id = (note.id || '').replace(/-/g, '');
    out.push({ no: n, type: note.type || '', date: note.date || '', link: id ? `https://www.notion.so/${id}` : '' });
  }
  return out;
}
