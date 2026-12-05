// SUGURU脳DB（Notion）から、記事の材料になるメモを集める
const API = 'https://api.notion.com/v1';

function plain(richArray) {
  return (richArray || []).map((r) => r.plain_text || '').join('');
}

function toNote(page) {
  const p = page.properties || {};
  return {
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

export async function fetchNotes(token, notionConfig) {
  const max = notionConfig.max_pages_to_scan || 500;
  try {
    // 新しいAPI（データソース単位）
    const pages = await queryAll(`${API}/data_sources/${notionConfig.data_source_id}/query`, '2025-09-03', token, max);
    return pages.map(toNote);
  } catch (e) {
    if (e.status === 401) throw e;
    // 古いAPI（データベース単位）でもう一度
    const pages = await queryAll(`${API}/databases/${notionConfig.database_id}/query`, '2022-06-28', token, max);
    return pages.map(toNote);
  }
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
