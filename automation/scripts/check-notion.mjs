// SUGURU脳DBを読めるかだけを確かめる（一時的な確認用。件数だけを表示し、メモの中身は表示しない）
import { loadConfig, loadTopics } from './lib/util.mjs';
import { fetchNotes, pickNotes } from './lib/notion.mjs';

const config = loadConfig();
const notes = await fetchNotes(process.env.NOTION_TOKEN, config.notion);
const byType = {};
for (const n of notes) byType[n.type || '種別なし'] = (byType[n.type || '種別なし'] || 0) + 1;
const usable = notes.filter((n) => !config.notion.exclude_types.includes(n.type));
console.log(`読めたメモ：${notes.length}件`);
console.log(`種別ごとの件数：${JSON.stringify(byType)}`);
console.log(`材料に使える（商談・面談を除く）：${usable.length}件（うち「学び」が入っているもの：${usable.filter((n) => n.learning).length}件）`);
const topics = loadTopics().slice(0, 10);
for (const t of topics) {
  const keywords = [...t.検索キーワード.split(/\s+/), ...(t.材料キーワード || '').split(/[、,\s]+/)];
  const picked = pickNotes(notes, keywords, { excludeTypes: config.notion.exclude_types, max: config.notion.max_notes });
  console.log(`${t.id}「${t.検索キーワード}」で材料の候補になるメモ：${picked.length}件`);
}
