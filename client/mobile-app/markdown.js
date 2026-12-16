  // Lightweight, XSS-safe Markdown + Syntax Highlighter for /m mobile app
  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function highlightCode(code, lang) {
    const escaped = escapeHtml(code);
    const l = String(lang || '').toLowerCase();
    if (!l || l === 'text' || l === 'txt' || l === 'plain') return escaped;
    const tokenRe =
      /(\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\b(const|let|var|function|return|async|await|if|else|for|while|switch|case|break|continue|class|extends|new|try|catch|finally|throw|import|from|export|default|def|elif|pass|None|True|False|true|false|null|undefined|SELECT|FROM|WHERE|INSERT|UPDATE|DELETE|JOIN|ORDER|GROUP|BY|CREATE|TABLE|func|struct|type|package|pub|fn|match|impl)\b|\b(\d+(?:\.\d+)?)\b/g;
    return escaped.replace(tokenRe, (m, cmt, str, kw, num) => {
      if (cmt) return '<span class="tok-cmt">' + cmt + '</span>';
      if (str) return '<span class="tok-str">' + str + '</span>';
      if (kw) return '<span class="tok-kw">' + kw + '</span>';
      if (num) return '<span class="tok-num">' + num + '</span>';
      return m;
    });
  }

  function renderInline(raw) {
    const codeSpans = [];
    let s = String(raw || '').replace(/`([^`\n]+)`/g, (_, inner) => {
      const idx = codeSpans.length;
      codeSpans.push('<code class="inline-code">' + escapeHtml(inner) + '</code>');
      return '\u0000CODE' + idx + '\u0000';
    });

    s = escapeHtml(s);

    // Inline Images: ![alt](url) — supports brain images, local file:// / Windows image paths, and HTTP(S)
    const IMG_EXT_RE = /\.(?:png|jpe?g|webp|gif)(?:#.*)?$/i;
    s = s.replace(/!\[([^\]]*)\]\(([^)\n]+)\)/g, (_, alt, url) => {
      const cleanUrl = url.trim().replace(/&amp;/g, '&');
      const noHash = cleanUrl.split('#')[0];
      const brainImg = /\/brain\/([0-9a-f-]{36})\/.*\.(?:png|jpe?g|webp|gif)$/i.exec(noHash.replace(/\\/g, '/'));
      if (brainImg) {
        const src =
          '/m/api/media?uri=' + encodeURIComponent(noHash) + '&cascadeId=' + encodeURIComponent(brainImg[1]);
        return '<img class="md-inline-img" src="' + src + '" alt="' + alt + '" decoding="async" data-preview-img="' + src + '" />';
      }
      if ((/^file:\/\//i.test(noHash) || /^[a-zA-Z]:[\\/]/.test(noHash)) && IMG_EXT_RE.test(noHash)) {
        const src = '/m/api/media?uri=' + encodeURIComponent(noHash);
        return '<img class="md-inline-img" src="' + src + '" alt="' + alt + '" decoding="async" data-preview-local="' + escapeHtml(noHash) + '" />';
      }
      if (/^https?:\/\//i.test(cleanUrl) || cleanUrl.startsWith('/')) {
        const esc = escapeHtml(cleanUrl);
        return '<img class="md-inline-img" src="' + esc + '" alt="' + alt + '" decoding="async" data-preview-img="' + esc + '" />';
      }
      return alt || '';
    });

    // Links: [text](url) — supports ALL local .md / readable docs / Office / PDF + ALL local images + web links
    const READABLE_LINK_RE = /\.(?:md|markdown|mdx|txt|json|jsonl|csv|tsv|log|yaml|yml|toml|ini|xml|html|htm|css|sql|js|mjs|cjs|ts|tsx|jsx|py|sh|ps1|bat|docx?|xlsx?|pptx?|pdf)(?:#.*)?$/i;
    s = s.replace(/\[([^\]]+)\]\(([^)\n]+)\)/g, (_, label, url) => {
      const cleanUrl = url.trim().replace(/&amp;/g, '&');
      const isLocalRef = /^file:\/\//i.test(cleanUrl) || /^[a-zA-Z]:[\\/]/.test(cleanUrl);
      if (isLocalRef) {
        const noHash = cleanUrl.split('#')[0];
        if (READABLE_LINK_RE.test(cleanUrl)) {
          const icon = /\.docx?$/i.test(noHash)
            ? '📘 '
            : /\.xlsx?$/i.test(noHash)
              ? '📗 '
              : /\.pptx?$/i.test(noHash)
                ? '📙 '
                : /\.pdf$/i.test(noHash)
                  ? '📕 '
                  : /\.mdx?$|\.markdown$/i.test(noHash)
                    ? '📄 '
                    : '📝 ';
          return (
            '<a href="#" class="md-file-link" data-artifact-uri="' +
            escapeHtml(noHash) +
            '">' +
            icon +
            label +
            '</a>'
          );
        }
        if (IMG_EXT_RE.test(noHash)) {
          const isBrainImg = /\/brain\/([0-9a-f-]{36})\/.*\.(?:png|jpe?g|webp|gif)$/i.exec(noHash.replace(/\\/g, '/'));
          if (isBrainImg) {
            const src =
              '/m/api/media?uri=' + encodeURIComponent(noHash) + '&cascadeId=' + encodeURIComponent(isBrainImg[1]);
            return '<a href="#" class="md-file-link" data-preview-img="' + src + '" data-preview-name="' + escapeHtml(label) + '">🖼 ' + label + '</a>';
          }
          return '<a href="#" class="md-file-link" data-preview-local="' + escapeHtml(noHash) + '" data-preview-name="' + escapeHtml(label) + '">🖼 ' + label + '</a>';
        }
        return '<code class="inline-code">' + label + '</code>';
      }
      if (/^https?:\/\//i.test(cleanUrl) || cleanUrl.startsWith('/')) {
        let sameApp = cleanUrl === '/m' || cleanUrl.startsWith('/m/');
        if (!sameApp && typeof location !== 'undefined' && /^https?:\/\//i.test(cleanUrl)) {
          try {
            const u = new URL(cleanUrl);
            if (u.origin === location.origin && (u.pathname === '/m' || u.pathname.startsWith('/m/'))) {
              sameApp = true;
            }
          } catch {}
        }
        return (
          '<a href="' +
          escapeHtml(cleanUrl) +
          '"' +
          (sameApp ? '' : ' target="_blank" rel="noopener noreferrer"') +
          '>' +
          label +
          '</a>'
        );
      }
      return label;
    });

    // Bold, italic, strikethrough
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    s = s.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');

    // Clean escaped dollar \$
    s = s.replace(/\\\$/g, '$');

    // Restore inline code spans
    s = s.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeSpans[Number(idx)] || '');
    return s;
  }

  function isTableSep(line) {
    return /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(line);
  }

  function splitTableRow(line) {
    let t = line.trim();
    if (t.startsWith('|')) t = t.slice(1);
    if (t.endsWith('|')) t = t.slice(0, -1);
    return t.split('|').map((c) => c.trim());
  }

  function renderMarkdown(md) {
    if (!md) return '';
    const lines = String(md).replace(/\r\n/g, '\n').split('\n');
    const out = [];
    let i = 0;

    // Cleanly format Obsidian / YAML frontmatter if present at line 0
    if (lines[0]?.trim() === '---') {
      let endIdx = -1;
      for (let k = 1; k < Math.min(lines.length, 40); k++) {
        if (lines[k].trim() === '---') {
          endIdx = k;
          break;
        }
      }
      if (endIdx > 1) {
        const fmLines = lines
          .slice(1, endIdx)
          .map((l) => l.trim())
          .filter(Boolean);
        if (fmLines.length > 0) {
          out.push(
            '<div class="md-frontmatter">' +
              fmLines.map((l) => '<div>' + escapeHtml(l) + '</div>').join('') +
              '</div>',
          );
        }
        i = endIdx + 1;
      }
    }

    while (i < lines.length) {
      const line = lines[i];

      // Fenced code blocks
      const fenceMatch = /^(\s*)(`{3,}|~{3,})\s*([a-zA-Z0-9_+-]*)/.exec(line);
      if (fenceMatch) {
        const fenceChar = fenceMatch[2][0];
        const fenceLen = fenceMatch[2].length;
        const lang = fenceMatch[3] || 'text';
        const codeLines = [];
        i++;
        while (i < lines.length) {
          const endRe = new RegExp('^\\s*' + fenceChar + '{' + fenceLen + ',}\\s*$');
          if (endRe.test(lines[i])) {
            i++;
            break;
          }
          codeLines.push(lines[i]);
          i++;
        }
        const rawCode = codeLines.join('\n');
        const encoded = encodeURIComponent(rawCode);
        const isProse = /^(text|txt|plain|markdown|md)$/i.test(lang);
        out.push(
          '<div class="md-code-wrap">' +
            '<div class="md-code-head">' +
            '<span class="md-code-lang">' + escapeHtml(lang) + '</span>' +
            '<div class="md-code-acts">' +
            (!isProse ? '<button type="button" class="md-mini-btn" data-toggle-wrap="1">不换行</button>' : '') +
            '<button type="button" class="md-mini-btn" data-copy-code="' + encoded + '">复制</button>' +
            '<button type="button" class="md-mini-btn" data-expand-code="' + encoded + '" data-expand-lang="' + escapeHtml(lang) + '">全屏</button>' +
            '</div>' +
            '</div>' +
            '<pre class="md-code-pre' + (isProse ? ' prose-block' : '') + '"><code>' + highlightCode(rawCode, lang) + '</code></pre>' +
            '</div>',
        );
        continue;
      }

      // Blank line
      if (!line.trim()) {
        i++;
        continue;
      }

      // Horizontal rule
      if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
        out.push('<hr />');
        i++;
        continue;
      }

      // Headings (# through ######)
      const hMatch = /^(#{1,6})\s+(.+)$/.exec(line);
      if (hMatch) {
        const lvl = Math.min(4, hMatch[1].length);
        out.push('<h' + lvl + '>' + renderInline(hMatch[2].trim()) + '</h' + lvl + '>');
        i++;
        continue;
      }

      // GFM Table
      if (i + 1 < lines.length && line.includes('|') && isTableSep(lines[i + 1])) {
        const headers = splitTableRow(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
          rows.push(splitTableRow(lines[i]));
          i++;
        }
        const thHtml = headers.map((h) => '<th>' + renderInline(h) + '</th>').join('');
        const bodyHtml = rows
          .map((r) => '<tr>' + headers.map((_, ci) => '<td>' + renderInline(r[ci] || '') + '</td>').join('') + '</tr>')
          .join('');
        const tableHtml = '<table class="md-table"><thead><tr>' + thHtml + '</tr></thead><tbody>' + bodyHtml + '</tbody></table>';
        out.push(
          '<div class="md-table-wrap">' +
            '<div class="md-table-bar"><span>表格 · ' + rows.length + ' 行</span>' +
            '<button type="button" class="md-mini-btn" data-expand-html="' + encodeURIComponent(tableHtml) + '" data-expand-title="表格预览">全屏</button></div>' +
            '<div class="md-table-scroll">' + tableHtml + '</div>' +
            '</div>',
        );
        continue;
      }

      // Blockquote & GitHub Alerts
      if (/^\s*>/.test(line)) {
        const bqLines = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) {
          bqLines.push(lines[i].replace(/^\s*>\s?/, ''));
          i++;
        }
        const alertMatch = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i.exec(bqLines[0] || '');
        if (alertMatch) {
          const kind = alertMatch[1].toLowerCase();
          const bodyText = [alertMatch[2], ...bqLines.slice(1)].filter(Boolean).join('\n');
          out.push(
            '<div class="md-alert ' + kind + '">' +
              '<div class="md-alert-title">' + escapeHtml(alertMatch[1].toUpperCase()) + '</div>' +
              '<div>' + renderInline(bodyText).replace(/\n/g, '<br />') + '</div>' +
              '</div>',
          );
        } else {
          out.push('<blockquote>' + bqLines.map((l) => renderInline(l)).join('<br />') + '</blockquote>');
        }
        continue;
      }

      // Unordered / Ordered Lists
      const ulMatch = /^\s*[-*+]\s+(.+)$/.exec(line);
      const olMatch = /^\s*\d+[.)]\s+(.+)$/.exec(line);
      if (ulMatch || olMatch) {
        const isOl = Boolean(olMatch);
        const items = [];
        while (i < lines.length) {
          const m = isOl ? /^\s*\d+[.)]\s+(.+)$/.exec(lines[i]) : /^\s*[-*+]\s+(.+)$/.exec(lines[i]);
          if (!m) break;
          let content = m[1];
          const taskMatch = /^\[( |x|X)\]\s+(.*)$/.exec(content);
          if (taskMatch) {
            const done = taskMatch[1].toLowerCase() === 'x';
            content = (done ? '✅ ' : '⬜ ') + taskMatch[2];
          }
          items.push('<li>' + renderInline(content) + '</li>');
          i++;
        }
        out.push((isOl ? '<ol>' : '<ul>') + items.join('') + (isOl ? '</ol>' : '</ul>'));
        continue;
      }

      // Paragraph
      const pLines = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^(#{1,4}\s+|```|~~~|\s*>|\s*[-*+]\s+|\s*\d+[.)]\s+|\s*(?:-{3,}|\*{3,}|_{3,})\s*$)/.test(lines[i])
      ) {
        if (i + 1 < lines.length && lines[i].includes('|') && isTableSep(lines[i + 1])) break;
        pLines.push(lines[i]);
        i++;
      }
      if (pLines.length > 0) {
        out.push('<p>' + pLines.map((l) => renderInline(l)).join('<br />') + '</p>');
      } else {
        i++;
      }
    }

    return out.join('\n');
  }
