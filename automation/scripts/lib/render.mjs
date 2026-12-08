// テンプレートに記事データを流し込んで、HTML・サイトマップを作る
import path from 'node:path';
import { AUTO, readText, escapeHtml, decorateBody, dateJP, jsonForScript } from './util.mjs';

function fill(template, values) {
  return template.replace(/\{\{([A-Z0-9_]+)\}\}/g, (m, key) => (key in values ? values[key] : m));
}

function ga4Snippet(id) {
  if (!id) return '';
  const safe = escapeHtml(id);
  return `<script async src="https://www.googletagmanager.com/gtag/js?id=${safe}"></script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','${safe}');</script>`;
}

function commonValues(config) {
  const c = config.cta;
  return {
    COLUMN_NAME: escapeHtml(config.column.name),
    COLUMN_PATH: escapeHtml(config.column.path),
    COLUMN_DESCRIPTION: escapeHtml(config.column.description),
    CTA_HEADING: escapeHtml(c.heading),
    CTA_TEXT: escapeHtml(c.text),
    CTA_BUTTON_LABEL: escapeHtml(c.button_label),
    CTA_BUTTON_URL: escapeHtml(c.button_url),
    CTA_SUB_LABEL: escapeHtml(c.sub_label),
    CTA_SUB_URL: escapeHtml(c.sub_url),
    GA4: ga4Snippet(config.ga4_measurement_id),
    YEAR: String(new Date().getFullYear()),
  };
}

export function articleUrl(config, slug) {
  return `${config.site_url}${config.column.path}/${slug}`;
}

export function renderArticle(article, config) {
  const tpl = readText(path.join(AUTO, 'templates', 'article.html'));
  const { html: body, toc } = decorateBody(article.body_html);
  const url = articleUrl(config, article.slug);
  const tocHtml = toc.length
    ? `<nav class="toc" aria-label="目次"><p class="toc-label">目次</p><ol>${toc
        .map((t) => `<li><a href="#${t.id}">${escapeHtml(t.text)}</a></li>`)
        .join('')}</ol></nav>`
    : '';
  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Article',
        headline: article.title,
        description: article.description,
        datePublished: article.date,
        dateModified: article.updated || article.date,
        mainEntityOfPage: url,
        author: {
          '@type': 'Person',
          name: config.author.name,
          jobTitle: config.author.title,
          sameAs: [config.author.x_url, config.author.facebook_url].filter(Boolean),
        },
        publisher: { '@type': 'Organization', name: config.site_name, url: config.site_url },
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'ホーム', item: `${config.site_url}/` },
          { '@type': 'ListItem', position: 2, name: config.column.name, item: `${config.site_url}${config.column.path}` },
          { '@type': 'ListItem', position: 3, name: article.title, item: url },
        ],
      },
    ],
  };
  return fill(tpl, {
    ...commonValues(config),
    TITLE: escapeHtml(article.title),
    DESCRIPTION: escapeHtml(article.description),
    CANONICAL: escapeHtml(url),
    DATE: escapeHtml(article.date),
    DATE_JP: escapeHtml(dateJP(article.date)),
    THEME: escapeHtml(article.theme || ''),
    LEAD: escapeHtml(article.lead),
    TOC: tocHtml,
    BODY: body,
    AUTHOR_NAME: escapeHtml(config.author.name),
    AUTHOR_TITLE: escapeHtml(config.author.title),
    AUTHOR_PROFILE: escapeHtml(config.author.profile),
    AUTHOR_X: escapeHtml(config.author.x_url),
    AUTHOR_FB: escapeHtml(config.author.facebook_url),
    // 空欄なら何も表示しない。文を入れると、書き手の紹介の下に小さく表示する
    AI_DISCLOSURE_HTML: config.ai_disclosure ? `<p class="ai">${escapeHtml(config.ai_disclosure)}</p>` : '',
    JSON_LD: jsonForScript(jsonLd),
  });
}

export function renderIndex(articles, config) {
  const tpl = readText(path.join(AUTO, 'templates', 'index.html'));
  const list = articles.length
    ? `    <ul class="idx-list">\n${articles
        .map(
          (a) => `      <li><a href="${escapeHtml(config.column.path)}/${escapeHtml(a.slug)}">
        <div class="idx-meta"><time datetime="${escapeHtml(a.date)}">${escapeHtml(dateJP(a.date))}</time><span class="theme">${escapeHtml(a.theme || '')}</span></div>
        <h2>${escapeHtml(a.title)}</h2>
        <p>${escapeHtml(a.description)}</p>
      </a></li>`
        )
        .join('\n')}\n    </ul>`
    : '    <p class="idx-empty">記事を準備しています。もうしばらくお待ちください。</p>';
  const url = `${config.site_url}${config.column.path}`;
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: config.column.name,
    description: config.column.description,
    url,
    publisher: { '@type': 'Organization', name: config.site_name, url: config.site_url },
  };
  return fill(tpl, {
    ...commonValues(config),
    CANONICAL: escapeHtml(url),
    LIST: list,
    JSON_LD: jsonForScript(jsonLd),
  });
}

export function renderSitemap(articles, config, today) {
  const urls = [];
  for (const p of config.static_pages) urls.push({ loc: `${config.site_url}${p === '/' ? '/' : p}` });
  const latest = articles.reduce((m, a) => ((a.updated || a.date) > m ? a.updated || a.date : m), '');
  urls.push({ loc: `${config.site_url}${config.column.path}`, lastmod: latest || today });
  for (const a of articles) urls.push({ loc: articleUrl(config, a.slug), lastmod: a.updated || a.date });
  const body = urls
    .map((u) => `  <url>\n    <loc>${escapeHtml(u.loc)}</loc>${u.lastmod ? `\n    <lastmod>${u.lastmod}</lastmod>` : ''}\n  </url>`)
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
}
