// Minimal, dependency-free Markdown → HTML renderer for chat messages.
// Supports: fenced code blocks (``` and ~~~, with language + copy button),
// headings, paragraphs, bold/italic/strikethrough, inline code, links and
// bare URLs, ordered/unordered/task/nested lists, blockquotes, tables, rules.

import { escapeHtml } from './util.js';
import { icon } from './icons.js';

let codeSeq = 0;

function codeBlockHtml({ lang, code }) {
  const id = `code-${++codeSeq}`;
  const safeLang = escapeHtml(lang || 'text');
  return (
    `<div class="code-card">` +
    `<div class="code-head"><span class="code-lang">${safeLang}</span>` +
    `<button class="code-copy" type="button" data-copy-code="${id}">${icon('copy', 13)}<span>Copy</span></button></div>` +
    `<pre class="code-pre"><code id="${id}">${escapeHtml(code)}</code></pre>` +
    `</div>`
  );
}

function inline(raw) {
  const stash = [];
  const keep = (html) => {
    stash.push(html);
    return `\u0001${stash.length - 1}\u0001`;
  };

  let str = escapeHtml(raw);

  // inline code first so its contents are not formatted
  str = str.replace(/`([^`\n]+)`/g, (_, code) => keep(`<code>${code}</code>`));

  // markdown links [label](url)
  str = str.replace(
    /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+|\/[^\s)]*|#[^\s)]*)\)/g,
    (_, label, url) => keep(`<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`),
  );

  // bare URLs
  str = str.replace(/(^|[\s(])(https?:\/\/[^\s<>\u0001]+)/g, (match, pre, url) => {
    let clean = url;
    let trail = '';
    while (/[.,;:!?)]$/.test(clean)) {
      trail = clean.slice(-1) + trail;
      clean = clean.slice(0, -1);
    }
    if (!clean) return match;
    return `${pre}${keep(`<a href="${clean}" target="_blank" rel="noopener noreferrer">${clean}</a>`)}${trail}`;
  });

  // emphasis
  str = str.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  str = str.replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
  str = str.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  str = str.replace(/(^|[\s(])_([^_\n]+)_(?=$|[\s).,;:!?])/g, '$1<em>$2</em>');
  str = str.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');

  return str.replace(/\u0001(\d+)\u0001/g, (_, n) => stash[Number(n)] ?? '');
}

const LIST_ITEM_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/;
const HR_RE = /^(-{3,}|\*{3,}|_{3,})$/;

function buildList(lines, start) {
  const first = lines[start].match(LIST_ITEM_RE);
  const baseIndent = first[1].length;
  const ordered = /\d/.test(first[2]);
  let html = ordered ? '<ol>' : '<ul>';
  let i = start;

  while (i < lines.length) {
    const line = lines[i];
    const m = line.match(LIST_ITEM_RE);
    if (!m) {
      // loose list: skip blank lines only if the list continues
      if (!line.trim()) {
        let j = i + 1;
        while (j < lines.length && !lines[j].trim()) j++;
        const nm = lines[j]?.match(LIST_ITEM_RE);
        if (nm && nm[1].length >= baseIndent) {
          i = j;
          continue;
        }
      }
      break;
    }
    const indent = m[1].length;
    if (indent < baseIndent) break;
    if (indent > baseIndent) {
      const sub = buildList(lines, i);
      html = html.replace(/<\/li>$/, `${sub.html}</li>`);
      i = sub.next;
      continue;
    }
    const content = m[3];
    const task = content.match(/^\[([ xX])\]\s+(.*)$/);
    if (task) {
      const done = task[1].toLowerCase() === 'x';
      html += `<li><span class="task ${done ? 'done' : ''}">${done ? '☑' : '☐'}</span>${inline(task[2])}</li>`;
    } else {
      html += `<li>${inline(content)}</li>`;
    }
    i++;
  }
  html += ordered ? '</ol>' : '</ul>';
  return { html, next: i };
}

function startsBlock(line, nextLine) {
  const t = line.trim();
  if (!t) return true;
  if (/^\u0000BLOCK\d+\u0000$/.test(t)) return true;
  if (/^#{1,6}\s+/.test(t)) return true;
  if (/^>/.test(t)) return true;
  if (LIST_ITEM_RE.test(line)) return true;
  if (HR_RE.test(t)) return true;
  if (t.includes('|') && nextLine && TABLE_SEP_RE.test(nextLine)) return true;
  return false;
}

export function renderMarkdown(src) {
  if (!src) return '';
  const blocks = [];
  let text = String(src).replace(/\r\n?/g, '\n');

  // complete fenced code blocks
  text = text.replace(
    /^[ \t]*(`{3,}|~{3,})[ \t]*([\w+#.-]*)[ \t]*\n([\s\S]*?)^[ \t]*\1[ \t]*$/gm,
    (_, fence, lang, code) => {
      blocks.push({ lang: lang || 'text', code: code.replace(/\n$/, '') });
      return `\n\u0000BLOCK${blocks.length - 1}\u0000\n`;
    },
  );
  // an unterminated fence (happens while a reply is still streaming)
  text = text.replace(
    /^[ \t]*(`{3,}|~{3,})[ \t]*([\w+#.-]*)[ \t]*\n([\s\S]*)$/m,
    (_, fence, lang, code) => {
      blocks.push({ lang: lang || 'text', code: code.replace(/\n$/, '') });
      return `\n\u0000BLOCK${blocks.length - 1}\u0000\n`;
    },
  );

  const lines = text.split('\n');
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const t = line.trim();
    if (!t) {
      i++;
      continue;
    }

    const bm = t.match(/^\u0000BLOCK(\d+)\u0000$/);
    if (bm) {
      out.push(codeBlockHtml(blocks[Number(bm[1])]));
      i++;
      continue;
    }

    const hm = t.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (hm) {
      const level = hm[1].length;
      out.push(`<h${level}>${inline(hm[2])}</h${level}>`);
      i++;
      continue;
    }

    if (HR_RE.test(t)) {
      out.push('<hr />');
      i++;
      continue;
    }

    if (/^>/.test(t)) {
      const quote = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) {
        quote.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      out.push(`<blockquote>${quote.map((q) => `<p>${inline(q)}</p>`).join('')}</blockquote>`);
      continue;
    }

    if (LIST_ITEM_RE.test(line)) {
      const res = buildList(lines, i);
      out.push(res.html);
      i = res.next;
      continue;
    }

    if (t.includes('|') && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1])) {
      const splitRow = (row) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = splitRow(lines[i]);
      const aligns = splitRow(lines[i + 1]).map((c) =>
        /^:.*:$/.test(c) ? 'center' : /^:/.test(c) ? 'left' : /:$/.test(c) ? 'right' : '',
      );
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitRow(lines[i]));
        i++;
      }
      const cell = (tag, text, idx) =>
        `<${tag}${aligns[idx] ? ` style="text-align:${aligns[idx]}"` : ''}>${inline(text)}</${tag}>`;
      out.push(
        `<div class="table-wrap"><table><thead><tr>${headers.map((h, idx) => cell('th', h, idx)).join('')}</tr></thead>` +
          `<tbody>${rows
            .map((r) => `<tr>${headers.map((_, idx) => cell('td', r[idx] ?? '', idx)).join('')}</tr>`)
            .join('')}</tbody></table></div>`,
      );
      continue;
    }

    // paragraph: gather until blank line or next block starter
    const para = [t];
    i++;
    while (i < lines.length && lines[i].trim() && !startsBlock(lines[i], lines[i + 1])) {
      para.push(lines[i].trim());
      i++;
    }
    out.push(`<p>${inline(para.join(' '))}</p>`);
  }

  return out.join('\n');
}
