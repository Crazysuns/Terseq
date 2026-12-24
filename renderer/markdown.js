/**
 * markdown.js — 纯函数 Markdown 引擎
 *
 * 职责：
 *  1. 把整篇 Markdown 文本切分为“块”（段落、标题、列表组、引用组、代码块、表格…）
 *  2. 把块数组序列化回 Markdown 文本（段落之间留空行，列表行保持紧凑）
 *  3. 渲染单个块为 HTML（marked + KaTeX + 脚注 + 目录 + Mermaid 占位）
 *  4. 为“编辑中的块”生成带行内样式与淡显语法标记的 HTML（textContent 与源码完全一致）
 */
(() => {
  'use strict';

  const hasMarked = typeof window.marked !== 'undefined';
  const hasKatex = typeof window.katex !== 'undefined';

  const HR_RE = /^ {0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;

  function escapeHTML(text) {
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function escapeAttr(text) {
    return escapeHTML(text).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /* ------------------------------------------------------------------ */
  /* marked 扩展：公式、高亮、脚注引用                                     */
  /* ------------------------------------------------------------------ */

  const inlineMath = {
    name: 'inlineMath',
    level: 'inline',
    start(src) {
      const index = src.indexOf('$');
      return index < 0 ? undefined : index;
    },
    tokenizer(src) {
      const match = /^\$(?!\s)((?:\\.|[^$\\])+?)\$(?!\d)/.exec(src);
      if (!match) return undefined;
      return { type: 'inlineMath', raw: match[0], text: match[1] };
    },
    renderer(token) {
      return window.katex.renderToString(token.text, { throwOnError: false });
    },
  };

  const highlightExt = {
    name: 'highlight',
    level: 'inline',
    start(src) {
      const index = src.indexOf('==');
      return index < 0 ? undefined : index;
    },
    tokenizer(src) {
      const match = /^==(?=\S)([\s\S]*?\S)==/.exec(src);
      if (!match) return undefined;
      return { type: 'highlight', raw: match[0], text: match[1] };
    },
    renderer(token) {
      return `<mark>${escapeHTML(token.text)}</mark>`;
    },
  };

  const footnoteRef = {
    name: 'footnoteRef',
    level: 'inline',
    start(src) {
      const index = src.indexOf('[^');
      return index < 0 ? undefined : index;
    },
    tokenizer(src) {
      const match = /^\[\^([^\]\n]+)\]/.exec(src);
      if (!match) return undefined;
      return { type: 'footnoteRef', raw: match[0], id: match[1] };
    },
    renderer(token) {
      return `<sup class="fn-ref"><a href="#fn-${escapeAttr(token.id)}">${escapeHTML(
        token.id
      )}</a></sup>`;
    },
  };

  if (hasMarked) {
    window.marked.setOptions({ gfm: true, breaks: false });
    const extensions = [highlightExt, footnoteRef];
    if (hasKatex) extensions.push(inlineMath);
    window.marked.use({ extensions });
  }

  /* ------------------------------------------------------------------ */
  /* 块识别                                                              */
  /* ------------------------------------------------------------------ */

  function isFence(line) {
    return /^\s*```/.test(line);
  }

  function isTable(line) {
    return /^\s*\|/.test(line);
  }

  function isMathStart(line) {
    return /^\s*\$\$/.test(line);
  }

  function isHeading(line) {
    return /^#{1,6}\s/.test(line);
  }

  function isQuote(line) {
    return /^\s*>/.test(line);
  }

  function isList(line) {
    return /^\s*([-*+]|\d+[.)])\s+/.test(line);
  }

  function isFootnoteDef(line) {
    return /^\[\^[^\]]+\]:/.test(line.trim());
  }

  function isToc(line) {
    return line.trim() === '[TOC]';
  }

  function startsBlock(line) {
    return (
      isFence(line) ||
      isTable(line) ||
      isMathStart(line) ||
      isHeading(line) ||
      isQuote(line) ||
      isList(line) ||
      isFootnoteDef(line) ||
      isToc(line) ||
      HR_RE.test(line)
    );
  }

  /* ------------------------------------------------------------------ */
  /* 切分 / 序列化                                                        */
  /* ------------------------------------------------------------------ */

  function splitBlocks(text) {
    const lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
    const blocks = [];
    let i = 0;

    if (lines.length > 0 && lines[0].trim() === '---') {
      let j = 1;
      while (j < lines.length && lines[j].trim() !== '---') j += 1;
      if (j < lines.length) {
        blocks.push(lines.slice(0, j + 1).join('\n'));
        i = j + 1;
      }
    }

    while (i < lines.length) {
      const line = lines[i];

      if (line.trim() === '') {
        i += 1;
        continue;
      }

      if (isFence(line)) {
        let j = i + 1;
        while (j < lines.length && !/^\s*```/.test(lines[j])) j += 1;
        const end = Math.min(j, lines.length - 1);
        blocks.push(lines.slice(i, end + 1).join('\n'));
        i = end + 1;
        continue;
      }

      if (isTable(line)) {
        let j = i;
        while (j + 1 < lines.length && isTable(lines[j + 1])) j += 1;
        blocks.push(lines.slice(i, j + 1).join('\n'));
        i = j + 1;
        continue;
      }

      if (isMathStart(line)) {
        const trimmed = line.trim();
        if (trimmed.length > 4 && trimmed.endsWith('$$')) {
          blocks.push(line);
          i += 1;
          continue;
        }
        let j = i + 1;
        while (j < lines.length && !/\$\$/.test(lines[j])) j += 1;
        if (j < lines.length) {
          blocks.push(lines.slice(i, j + 1).join('\n'));
          i = j + 1;
          continue;
        }
        blocks.push(line);
        i += 1;
        continue;
      }

      if (isHeading(line) || isToc(line)) {
        blocks.push(line);
        i += 1;
        continue;
      }

      if (HR_RE.test(line)) {
        blocks.push(line);
        i += 1;
        continue;
      }

      if (isFootnoteDef(line)) {
        let j = i + 1;
        while (j < lines.length && /^\s{2,}\S/.test(lines[j])) j += 1;
        blocks.push(lines.slice(i, j).join('\n'));
        i = j;
        continue;
      }

      if (isQuote(line)) {
        let j = i;
        while (j + 1 < lines.length && isQuote(lines[j + 1])) j += 1;
        blocks.push(lines.slice(i, j + 1).join('\n'));
        i = j + 1;
        continue;
      }

      if (isList(line)) {
        let j = i;
        while (j + 1 < lines.length) {
          const next = lines[j + 1];
          if (next.trim() === '') {
            let k = j + 1;
            while (k < lines.length && lines[k].trim() === '') k += 1;
            if (k < lines.length && (isList(lines[k]) || /^\s{2,}\S/.test(lines[k]))) {
              j = k - 1;
              continue;
            }
            break;
          }
          if (isList(next) || /^\s{2,}\S/.test(next) || isQuote(next)) {
            j += 1;
            continue;
          }
          break;
        }
        blocks.push(lines.slice(i, j + 1).join('\n'));
        i = j + 1;
        continue;
      }

      let j = i;
      const buffer = [];
      while (j < lines.length) {
        const current = lines[j];
        if (current.trim() === '') break;
        if (j > i && startsBlock(current)) break;
        buffer.push(current);
        j += 1;
      }
      blocks.push(buffer.join('\n'));
      i = j;
    }

    if (blocks.length === 0) blocks.push('');
    return blocks;
  }

  function kind(md) {
    const text = String(md == null ? '' : md);
    const trimmed = text.trim();
    if (!trimmed) return 'text';
    if (/^---\s*\n[\s\S]*\n---\s*$/.test(text) && text.trimStart().startsWith('---')) {
      return 'frontmatter';
    }
    if (isFence(text)) return 'code';
    if (isTable(text)) return 'table';
    if (isMathStart(text)) return 'math';
    if (isToc(text)) return 'toc';
    if (isFootnoteDef(text)) return 'footnote';
    if (isHeading(text)) return 'heading';
    if (text.split('\n').every((line) => line.trim() === '' || HR_RE.test(line))) {
      return 'hr';
    }
    if (isQuote(text)) return 'quote';
    if (isList(text)) return 'list';
    return 'text';
  }

  function serialize(blocks) {
    let out = '';
    blocks.forEach((md, index) => {
      if (index > 0) {
        const prev = kind(blocks[index - 1]);
        const current = kind(md);
        out += prev === 'list' && current === 'list' ? '\n' : '\n\n';
      }
      out += md;
    });
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* 标题 / 目录 / 脚注                                                   */
  /* ------------------------------------------------------------------ */

  function collectHeadings(blocks) {
    const headings = [];
    blocks.forEach((md, index) => {
      const match = /^(#{1,6})\s+(.*)$/.exec(String(md).trim());
      if (match) {
        headings.push({
          level: match[1].length,
          text: match[2].replace(/[*_`~\[\]]/g, '').trim(),
          index,
        });
      }
    });
    return headings;
  }

  function renderToc(headings) {
    const items = headings.length
      ? headings
          .map(
            (heading) =>
              `<li class="toc-level-${heading.level}"><a href="#h-${heading.index}">${escapeHTML(
                heading.text || '（空标题）'
              )}</a></li>`
          )
          .join('')
      : '<li class="toc-empty">（当前文档没有标题）</li>';
    return `<nav class="toc-block"><div class="toc-title">目录</div><ul>${items}</ul></nav>`;
  }

  function renderFootnoteDef(md) {
    const match = /^\[\^([^\]]+)\]:\s*([\s\S]*)$/.exec(String(md).trim());
    if (!match) return '';
    const body = match[2].replace(/\n\s*/g, ' ');
    let bodyHTML;
    try {
      bodyHTML = hasMarked ? window.marked.parseInline(body) : escapeHTML(body);
    } catch (err) {
      bodyHTML = escapeHTML(body);
    }
    return `<div class="footnote-def" id="fn-${escapeAttr(match[1])}"><span class="fn-label">^${escapeHTML(
      match[1]
    )}</span><span class="fn-body">${bodyHTML}</span></div>`;
  }

  /* ------------------------------------------------------------------ */
  /* 渲染单个块                                                          */
  /* ------------------------------------------------------------------ */

  function renderMathBlock(md) {
    const inner = String(md)
      .trim()
      .replace(/^\$\$/, '')
      .replace(/\$\$$/, '')
      .trim();
    if (hasKatex) {
      try {
        return `<div class="math-block">${window.katex.renderToString(inner, {
          displayMode: true,
          throwOnError: false,
        })}</div>`;
      } catch (err) {
        /* fallthrough */
      }
    }
    return `<pre class="math-fallback">${escapeHTML(md)}</pre>`;
  }

  function renderCodeBlock(md) {
    if (!hasMarked) return `<pre><code>${escapeHTML(md)}</code></pre>`;
    const fence = /^\s*```([^\n`]*)\n?([\s\S]*?)\n?\s*```\s*$/.exec(md);
    if (!fence) return `<pre><code>${escapeHTML(md)}</code></pre>`;
    const lang = fence[1].trim().split(/\s+/)[0];
    const custom =
      window.TyporaPlus &&
      typeof window.TyporaPlus.getFenceRenderers === 'function' &&
      window.TyporaPlus.getFenceRenderers()[lang];
    if (custom) {
      try {
        const output = custom(fence[2], lang);
        if (typeof output === 'string' && output) return output;
      } catch (err) {
        /* fall through */
      }
    }
    if (lang === 'mermaid') {
      return `<div class="mermaid-block"><div class="mermaid" data-mermaid="1">${escapeHTML(
        fence[2]
      )}</div></div>`;
    }
    try {
      return window.marked.parse(md);
    } catch (err) {
      return `<pre><code>${escapeHTML(fence[2])}</code></pre>`;
    }
  }

  function renderBlock(md, ctx) {
    const context = ctx || {};
    const k = kind(md);
    if (k === 'text' && String(md).trim() === '') return '';

    switch (k) {
      case 'frontmatter':
        return `<pre class="frontmatter"><code>${escapeHTML(md)}</code></pre>`;
      case 'toc':
        return renderToc(context.headings || []);
      case 'footnote':
        return renderFootnoteDef(md);
      case 'math':
        return renderMathBlock(md);
      case 'code':
        return renderCodeBlock(md);
      case 'hr':
        return '<hr />';
      default: {
        if (!hasMarked) return `<pre>${escapeHTML(md)}</pre>`;
        let html;
        try {
          html = window.marked.parse(md);
        } catch (err) {
          return `<pre>${escapeHTML(md)}</pre>`;
        }
        if (k === 'heading') {
          html = html.replace(/<h([1-6])>/, `<h$1 id="h-${Number(context.index) || 0}">`);
        }
        return html;
      }
    }
  }

  function renderDocument(text) {
    const blocks = splitBlocks(text);
    const headings = collectHeadings(blocks);
    return blocks
      .map((md, index) => renderBlock(md, { index, headings }))
      .join('\n');
  }

  /* ------------------------------------------------------------------ */
  /* 表格模型                                                            */
  /* ------------------------------------------------------------------ */

  function splitRow(line) {
    let text = String(line).trim();
    text = text.replace(/^\|/, '').replace(/\|$/, '');
    return text.split('|').map((cell) => cell.trim());
  }

  function isAlignRow(line) {
    return /^\s*\|?\s*:?-{2,}/.test(line) && line.includes('-');
  }

  function parseAlign(cell) {
    const starts = cell.startsWith(':');
    const ends = cell.endsWith(':');
    if (starts && ends) return 'center';
    if (ends) return 'right';
    if (starts) return 'left';
    return null;
  }

  function formatAlign(align) {
    if (align === 'center') return ':---:';
    if (align === 'right') return '---:';
    if (align === 'left') return ':---';
    return '---';
  }

  function parseTable(md) {
    const lines = String(md)
      .split('\n')
      .filter((line) => line.trim() !== '');
    if (!lines.length) return null;
    const header = splitRow(lines[0]);
    let aligns = header.map(() => null);
    let body = [];
    if (lines[1] && isAlignRow(lines[1])) {
      aligns = splitRow(lines[1]).map(parseAlign);
      body = lines.slice(2).map(splitRow);
    } else {
      body = lines.slice(1).map(splitRow);
    }
    const width = Math.max(
      header.length,
      aligns.length,
      ...body.map((row) => row.length),
      1
    );
    while (header.length < width) header.push('');
    while (aligns.length < width) aligns.push(null);
    body = body.map((row) => {
      const next = row.slice(0, width);
      while (next.length < width) next.push('');
      return next;
    });
    return { header, aligns, body, width };
  }

  function tableToMarkdown(model) {
    const width = model.width;
    const line = (cells) => {
      const row = cells.slice(0, width);
      while (row.length < width) row.push('');
      return `| ${row.join(' | ')} |`;
    };
    const aligns = model.aligns.slice(0, width);
    while (aligns.length < width) aligns.push(null);
    return [
      line(model.header),
      line(aligns.map(formatAlign)),
      ...model.body.map(line),
    ].join('\n');
  }

  function renderInline(text) {
    if (!hasMarked) return escapeHTML(text);
    try {
      return window.marked.parseInline(String(text));
    } catch (err) {
      return escapeHTML(text);
    }
  }

  /* ------------------------------------------------------------------ */
  /* 编辑态装饰                                                          */
  /* ------------------------------------------------------------------ */

  function marker(text, inline) {
    return `<span class="md-marker" data-inline="${inline ? '1' : '0'}">${escapeHTML(
      text
    )}</span>`;
  }

  const INLINE_RE = /`([^`\n]+)`|\*\*([^\n]+?)\*\*|__([^_\n]+?)__|~~([^\n]+?)~~|==([^\n]+?)==|!\[([^\]\n]*)\]\(([^)\n]*)\)|\[([^\]\n]*)\]\(([^)\n]*)\)|\[\^([^\]\n]+)\]|\*([^*\n]+?)\*|_([^_\n]+?)_|\$([^$\n]+?)\$|<u>([^<\n]+)<\/u>|\^([^^\n]+)\^|~([^~\n]+)~/g;

  function renderInlineToken(match) {
    if (match[1] !== undefined) {
      return `${marker('`', true)}<span class="md-code">${escapeHTML(match[1])}</span>${marker(
        '`',
        true
      )}`;
    }
    if (match[2] !== undefined) {
      return `${marker('**', true)}<strong>${escapeHTML(match[2])}</strong>${marker('**', true)}`;
    }
    if (match[3] !== undefined) {
      return `${marker('__', true)}<strong>${escapeHTML(match[3])}</strong>${marker('__', true)}`;
    }
    if (match[4] !== undefined) {
      return `${marker('~~', true)}<del>${escapeHTML(match[4])}</del>${marker('~~', true)}`;
    }
    if (match[5] !== undefined) {
      return `${marker('==', true)}<mark>${escapeHTML(match[5])}</mark>${marker('==', true)}`;
    }
    if (match[6] !== undefined) {
      return `${marker('![', true)}<span class="md-alt">${escapeHTML(
        match[6]
      )}</span>${marker(`](${match[7]})`, true)}<span class="md-img" data-atomic="1" contenteditable="false"><img src="${escapeAttr(
        match[7]
      )}" alt="${escapeAttr(match[6])}" /></span>`;
    }
    if (match[8] !== undefined) {
      return `${marker('[', true)}<span class="md-link">${escapeHTML(
        match[8]
      )}</span>${marker(`](${match[9]})`, true)}`;
    }
    if (match[10] !== undefined) {
      return `${marker('[^', true)}<sup class="fn-ref">${escapeHTML(match[10])}</sup>${marker(
        ']',
        true
      )}`;
    }
    if (match[11] !== undefined) {
      return `${marker('*', true)}<em>${escapeHTML(match[11])}</em>${marker('*', true)}`;
    }
    if (match[12] !== undefined) {
      return `${marker('_', true)}<em>${escapeHTML(match[12])}</em>${marker('_', true)}`;
    }
    if (match[13] !== undefined) {
      const raw = `<span class="md-math">${escapeHTML(match[13])}</span>`;
      let preview = '';
      if (hasKatex) {
        try {
          preview = `<span class="md-math-preview" data-atomic="1" contenteditable="false">${window.katex.renderToString(
            match[13],
            { throwOnError: false }
          )}</span>`;
        } catch (err) {
          preview = '';
        }
      }
      return `${marker('$', true)}${raw}${marker('$', true)}${preview}`;
    }
    if (match[14] !== undefined) {
      return `${marker('<u>', true)}<u>${escapeHTML(match[14])}</u>${marker('</u>', true)}`;
    }
    if (match[15] !== undefined) {
      return `${marker('^', true)}<sup>${escapeHTML(match[15])}</sup>${marker('^', true)}`;
    }
    if (match[16] !== undefined) {
      return `${marker('~', true)}<sub>${escapeHTML(match[16])}</sub>${marker('~', true)}`;
    }
    return escapeHTML(match[0]);
  }

  function decorateInline(text) {
    let out = '';
    let last = 0;
    let match;
    INLINE_RE.lastIndex = 0;
    while ((match = INLINE_RE.exec(text))) {
      out += escapeHTML(text.slice(last, match.index));
      out += renderInlineToken(match);
      last = match.index + match[0].length;
    }
    out += escapeHTML(text.slice(last));
    return out;
  }

  function decorateLine(line, k) {
    if (!line) return '';
    if (k === 'code' || k === 'math' || k === 'table' || k === 'frontmatter') {
      return escapeHTML(line);
    }
    if (k === 'heading') {
      const heading = /^(#{1,6}\s+)(.*)$/.exec(line);
      if (heading) return `${marker(heading[1], false)}${decorateInline(heading[2])}`;
      return decorateInline(line);
    }
    if (k === 'list') {
      const item = /^(\s*)([-*+]|\d+[.)])(\s+)(\[[ xX]\]\s+)?(.*)$/.exec(line);
      if (item) return decorateInline(item[5]);
      const quote = /^(\s*>\s?)(.*)$/.exec(line);
      if (quote) return `${marker(quote[1], false)}${decorateInline(quote[2])}`;
      return decorateInline(line);
    }
    if (k === 'quote') {
      const quote = /^(\s*>\s?)(.*)$/.exec(line);
      if (quote) return `${marker(quote[1], false)}${decorateInline(quote[2])}`;
      return decorateInline(line);
    }
    if (k === 'footnote') {
      const def = /^(\[\^[^\]]+\]:\s*)(.*)$/.exec(line);
      if (def) return `${marker(def[1], false)}${decorateInline(def[2])}`;
      return decorateInline(line);
    }
    if (k === 'hr') return marker(line, false);
    return decorateInline(line);
  }

  function decorate(text, k) {
    if (text === '') return '<br>';
    return String(text)
      .split('\n')
      .map((line) => decorateLine(line, k))
      .join('\n');
  }

  window.Markdown = {
    escapeHTML,
    splitBlocks,
    serialize,
    kind,
    collectHeadings,
    renderBlock,
    renderDocument,
    renderInline,
    parseTable,
    tableToMarkdown,
    decorate,
    decorateInline,
  };
})();
