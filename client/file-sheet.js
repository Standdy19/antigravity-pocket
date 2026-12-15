  function initMobileFileSheet() {
    const isMobilePickerEnv =
      window === window.top &&
      typeof HTMLInputElement !== 'undefined' &&
      HTMLInputElement.prototype &&
      (window.matchMedia?.('(pointer: coarse)')?.matches ||
        /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || ''));

    if (!isMobilePickerEnv || window.__agyMobileFilePickerPatched) return;
    window.__agyMobileFilePickerPatched = true;
    const origInputClick = HTMLInputElement.prototype.click;
    const origElFocus = HTMLElement.prototype.focus;
    let isFileSheetOpen = false;
    let suppressEditableFocusUntil = 0;

    const isEditableEl = (el) => {
      if (!el || el.nodeType !== 1) return false;
      const tag = el.tagName;
      if (tag === 'TEXTAREA') return true;
      if (tag === 'INPUT') {
        const t = (el.type || 'text').toLowerCase();
        return t !== 'file' && t !== 'button' && t !== 'submit' && t !== 'reset' && t !== 'checkbox' && t !== 'radio';
      }
      return Boolean(
        el.isContentEditable ||
        el.closest?.('[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]'),
      );
    };

    const blurActiveEditable = () => {
      try {
        const active = document.activeElement;
        if (isEditableEl(active)) active.blur();
        navigator?.virtualKeyboard?.hide?.();
      } catch {}
    };

    const armFocusSuppression = (ms = 800) => {
      suppressEditableFocusUntil = Math.max(suppressEditableFocusUntil, Date.now() + ms);
      blurActiveEditable();
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(blurActiveEditable);
      }
    };

    HTMLElement.prototype.focus = function(...args) {
      try {
        if ((isFileSheetOpen || Date.now() < suppressEditableFocusUntil) && isEditableEl(this)) {
          return;
        }
      } catch {}
      return origElFocus.apply(this, args);
    };

    document.addEventListener(
      'pointerdown',
      (ev) => {
        try {
          if (!isFileSheetOpen && isEditableEl(ev.target)) {
            suppressEditableFocusUntil = 0;
          }
        } catch {}
      },
      true,
    );

    // Avoid */*, image/*, video/*, audio/*, .ts (video/mp2ts) and .svg (image/svg+xml)
    // so Chrome Android opens DocumentsUI directly instead of showing Camera/Camcorder/Recorder chooser
    const DOC_FILE_ACCEPT =
      'application/*,text/*,application/octet-stream,.pdf,.txt,.md,.markdown,.json,.csv,.tsv,.xml,.yaml,.yml,.toml,.ini,.cfg,.conf,.log,.py,.js,.mjs,.cjs,.jsx,.tsx,.go,.rs,.java,.kt,.kts,.c,.cpp,.cc,.h,.hpp,.cs,.rb,.php,.swift,.sh,.bash,.sql,.html,.htm,.css,.scss,.zip,.tar,.gz,.7z,.rar,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.apk,.bin';

    const makeSvgIcon = (kind) => {
      const ns = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', '1.65');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
      svg.setAttribute('aria-hidden', 'true');
      const addEl = (tag, attrs) => {
        const node = document.createElementNS(ns, tag);
        for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
        svg.appendChild(node);
      };
      if (kind === 'photo') {
        addEl('rect', { x: '3', y: '3', width: '18', height: '18', rx: '2' });
        addEl('circle', { cx: '9', cy: '9', r: '2' });
        addEl('path', { d: 'm21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21' });
      } else if (kind === 'video') {
        addEl('path', { d: 'm16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5' });
        addEl('rect', { x: '2', y: '6', width: '14', height: '12', rx: '2' });
      } else if (kind === 'camera') {
        addEl('path', { d: 'M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3z' });
        addEl('circle', { cx: '12', cy: '13', r: '3' });
      } else if (kind === 'upload') {
        addEl('path', { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' });
        addEl('polyline', { points: '17 8 12 3 7 8' });
        addEl('line', { x1: '12', y1: '3', x2: '12', y2: '15' });
      } else if (kind === 'folder') {
        addEl('path', { d: 'M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z' });
      } else {
        addEl('path', { d: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z' });
        addEl('path', { d: 'M14 2v4a2 2 0 0 0 2 2h4' });
      }
      return svg;
    };

    const fmtBytes = (n) => {
      if (!Number.isFinite(n) || n < 0) return '';
      if (n < 1024) return n + ' B';
      if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
      if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
      return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
    };

    const copyToClipboard = async (text) => {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
          return true;
        }
      } catch {}
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        origElFocus.call(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return Boolean(ok);
      } catch {
        return false;
      }
    };

    const buildUploadPrompt = (uploaded) => {
      if (!uploaded || uploaded.length === 0) return '';
      if (uploaded.length === 1) {
        const f = uploaded[0];
        return '我已上传文件到项目目录：' + f.fullPath + '（相对路径 ' + f.relPath + '），请查看并处理。';
      }
      const firstDir = uploaded[0].relPath.includes('/')
        ? uploaded[0].relPath.slice(0, uploaded[0].relPath.lastIndexOf('/'))
        : '';
      const lines = uploaded.slice(0, 20).map((f) => '- ' + f.relPath);
      if (uploaded.length > 20) lines.push('- ... 等共 ' + uploaded.length + ' 个文件');
      return (
        '我已批量上传 ' +
        uploaded.length +
        ' 个文件到项目目录' +
        (firstDir ? '（' + firstDir + '/）' : '') +
        '：\n' +
        lines.join('\n') +
        '\n请查看并处理。'
      );
    };

    const insertTextIntoComposer = (text) => {
      if (!text) return false;
      try {
        suppressEditableFocusUntil = 0;
        isFileSheetOpen = false;
        const editor =
          document.querySelector('[data-lexical-editor="true"][contenteditable="true"]') ||
          document.querySelector('div[contenteditable="true"][role="textbox"]') ||
          document.querySelector('textarea:not([disabled])') ||
          document.querySelector('[contenteditable="true"]');
        if (!editor) return false;

        origElFocus.call(editor);

        if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
          const prev = editor.value || '';
          const next = prev ? prev + '\n' + text : text;
          const proto = editor.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const desc = Object.getOwnPropertyDescriptor(proto, 'value');
          if (desc && desc.set) desc.set.call(editor, next);
          else editor.value = next;
          editor.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        }

        // Move caret to end of contenteditable (Lexical)
        try {
          const sel = window.getSelection?.();
          if (sel) {
            const range = document.createRange();
            range.selectNodeContents(editor);
            range.collapse(false);
            sel.removeAllRanges();
            sel.addRange(range);
          }
        } catch {}

        const existingLen = (editor.textContent || '').trim().length;
        const toInsert = existingLen > 0 ? '\n' + text : text;

        // Primary path for Lexical: synthetic ClipboardEvent('paste')
        try {
          if (typeof DataTransfer !== 'undefined' && typeof ClipboardEvent !== 'undefined') {
            const dt = new DataTransfer();
            dt.setData('text/plain', toInsert);
            const ev = new ClipboardEvent('paste', {
              bubbles: true,
              cancelable: true,
              clipboardData: dt,
            });
            editor.dispatchEvent(ev);
            if ((editor.textContent || '').includes(text.slice(0, Math.min(18, text.length)))) {
              return true;
            }
          }
        } catch {}

        // Fallback: execCommand('insertText')
        try {
          if (document.execCommand && document.execCommand('insertText', false, toInsert)) {
            return true;
          }
        } catch {}

        return false;
      } catch {
        return false;
      }
    };

    const uploadOneToProject = (rootId, targetDir, file, onProgress) =>
      new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        const url =
          '/relay-files/upload?root=' +
          encodeURIComponent(rootId) +
          '&dir=' +
          encodeURIComponent(targetDir) +
          '&filename=' +
          encodeURIComponent(file.name || 'file');
        xhr.open('POST', url, true);
        xhr.setRequestHeader('Content-Type', 'application/octet-stream');
        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable && ev.total > 0) onProgress(ev.loaded / ev.total);
        };
        xhr.onload = () => {
          try {
            const data = JSON.parse(xhr.responseText || '{}');
            if (xhr.status >= 200 && xhr.status < 300 && data.ok) resolve(data.file);
            else reject(new Error(data.error || 'HTTP ' + xhr.status));
          } catch {
            reject(new Error('HTTP ' + xhr.status));
          }
        };
        xhr.onerror = () => reject(new Error('网络中断'));
        xhr.onabort = () => reject(new Error('已取消'));
        xhr.send(file);
      });

    const openProjectFilesDrawer = (initialTab = 'upload') => {
      const existing = document.getElementById('agy-relay-files-backdrop');
      if (existing) existing.remove();
      if (!document.body) return;

      isFileSheetOpen = true;
      armFocusSuppression(600);

      const STORAGE_ROOT_KEY = 'agy_relay_files_root_v1';
      let roots = [];
      let currentRootId = '';
      let currentPath = '';
      let activeTab = initialTab;
      const sessionUploaded = [];
      let uploading = false;

      const backdrop = document.createElement('div');
      backdrop.id = 'agy-relay-files-backdrop';
      backdrop.setAttribute('role', 'dialog');
      backdrop.setAttribute('aria-modal', 'true');

      const panel = document.createElement('div');
      panel.id = 'agy-relay-files-panel';

      const closeDrawer = () => {
        isFileSheetOpen = false;
        backdrop.dataset.visible = '0';
        setTimeout(() => backdrop.remove(), 200);
      };

      // Header
      const header = document.createElement('div');
      header.className = 'agy-pf-header';
      const titleWrap = document.createElement('div');
      titleWrap.className = 'agy-pf-title';
      titleWrap.textContent = '项目文件直传与下载';
      const headerRight = document.createElement('div');
      headerRight.className = 'agy-pf-header-actions';
      const fullLink = document.createElement('a');
      fullLink.href = '/files';
      fullLink.className = 'agy-pf-chip';
      fullLink.textContent = '完整页';
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'agy-pf-chip';
      closeBtn.textContent = '关闭';
      closeBtn.onclick = closeDrawer;
      headerRight.append(fullLink, closeBtn);
      header.append(titleWrap, headerRight);

      // Root bar
      const rootBar = document.createElement('div');
      rootBar.className = 'agy-pf-rootbar';
      const rootSelect = document.createElement('select');
      rootSelect.className = 'agy-pf-select';
      rootSelect.style.display = 'none';
      const rootLabel = document.createElement('div');
      rootLabel.className = 'agy-pf-root-label';
      rootLabel.textContent = '正在加载项目目录…';
      rootBar.append(rootSelect, rootLabel);

      // Tabs
      const tabs = document.createElement('div');
      tabs.className = 'agy-pf-tabs';
      const tabUpload = document.createElement('button');
      tabUpload.type = 'button';
      tabUpload.className = 'agy-pf-tab';
      tabUpload.textContent = '大文件 / 批量上传';
      const tabBrowse = document.createElement('button');
      tabBrowse.type = 'button';
      tabBrowse.className = 'agy-pf-tab';
      tabBrowse.textContent = '浏览 / 下载文件';
      tabs.append(tabUpload, tabBrowse);

      // Body container
      const body = document.createElement('div');
      body.className = 'agy-pf-body';

      // --- Upload Tab ---
      const uploadPane = document.createElement('div');
      uploadPane.className = 'agy-pf-pane';

      const uploadHint = document.createElement('div');
      uploadHint.className = 'agy-pf-muted';
      uploadHint.textContent = '不限数量、单文件最高 500MB，直传到电脑项目目录 uploads/，Agent 可直接读取分析。';

      const pickRow = document.createElement('div');
      pickRow.className = 'agy-pf-btn-row';
      const btnMedia = document.createElement('button');
      btnMedia.type = 'button';
      btnMedia.className = 'agy-pf-btn primary';
      btnMedia.textContent = '选照片 / 视频（多选）';
      const btnDocs = document.createElement('button');
      btnDocs.type = 'button';
      btnDocs.className = 'agy-pf-btn';
      btnDocs.textContent = '选文档 / 压缩包（多选）';
      pickRow.append(btnMedia, btnDocs);

      const inpMedia = document.createElement('input');
      inpMedia.type = 'file';
      inpMedia.accept = 'image/*,video/*';
      inpMedia.multiple = true;
      inpMedia.dataset.agyDirectUpload = '1';
      inpMedia.style.display = 'none';

      const inpDocs = document.createElement('input');
      inpDocs.type = 'file';
      inpDocs.multiple = true;
      inpDocs.dataset.agyDirectUpload = '1';
      inpDocs.style.display = 'none';

      const progBox = document.createElement('div');
      progBox.className = 'agy-pf-prog';
      progBox.style.display = 'none';
      const progText = document.createElement('div');
      progText.className = 'agy-pf-prog-text';
      const progTrack = document.createElement('div');
      progTrack.className = 'agy-pf-prog-track';
      const progFill = document.createElement('div');
      progFill.className = 'agy-pf-prog-fill';
      progTrack.appendChild(progFill);
      progBox.append(progText, progTrack);

      const uploadedList = document.createElement('div');
      uploadedList.className = 'agy-pf-uploaded';

      const footerActions = document.createElement('div');
      footerActions.className = 'agy-pf-btn-row';
      footerActions.style.display = 'none';
      const btnInsert = document.createElement('button');
      btnInsert.type = 'button';
      btnInsert.className = 'agy-pf-btn primary';
      btnInsert.textContent = '填入对话框并关闭';
      const btnCopy = document.createElement('button');
      btnCopy.type = 'button';
      btnCopy.className = 'agy-pf-btn';
      btnCopy.textContent = '复制路径';
      footerActions.append(btnInsert, btnCopy);

      const statusMsg = document.createElement('div');
      statusMsg.className = 'agy-pf-muted';

      uploadPane.append(uploadHint, pickRow, inpMedia, inpDocs, progBox, uploadedList, footerActions, statusMsg);

      // --- Browse Tab ---
      const browsePane = document.createElement('div');
      browsePane.className = 'agy-pf-pane';

      const browseToolbar = document.createElement('div');
      browseToolbar.className = 'agy-pf-toolbar';
      const crumbsEl = document.createElement('div');
      crumbsEl.className = 'agy-pf-crumbs';
      const btnRefresh = document.createElement('button');
      btnRefresh.type = 'button';
      btnRefresh.className = 'agy-pf-chip';
      btnRefresh.textContent = '刷新';
      browseToolbar.append(crumbsEl, btnRefresh);

      const listEl = document.createElement('div');
      listEl.className = 'agy-pf-list';
      browsePane.append(browseToolbar, listEl);

      body.append(uploadPane, browsePane);
      panel.append(header, rootBar, tabs, body);
      backdrop.appendChild(panel);
      document.body.appendChild(backdrop);

      const renderUploadedBatch = () => {
        uploadedList.innerHTML = '';
        if (sessionUploaded.length === 0) {
          footerActions.style.display = 'none';
          return;
        }
        footerActions.style.display = 'flex';
        btnInsert.textContent = '填入对话框（共 ' + sessionUploaded.length + ' 个文件）';
        const recent = sessionUploaded.slice(-12);
        for (const f of recent) {
          const row = document.createElement('div');
          row.className = 'agy-pf-uploaded-item';
          row.textContent = '✓ ' + f.name + ' (' + fmtBytes(f.size) + ')';
          uploadedList.appendChild(row);
        }
        if (sessionUploaded.length > 12) {
          const more = document.createElement('div');
          more.className = 'agy-pf-muted';
          more.textContent = '... 共已上传 ' + sessionUploaded.length + ' 个文件（可继续添加或点下方填入对话框）';
          uploadedList.appendChild(more);
        }
      };

      const runUploadBatch = async (fileList, targetDir = 'auto') => {
        const files = Array.from(fileList || []);
        if (!files.length || !currentRootId || uploading) return;
        uploading = true;
        btnMedia.disabled = true;
        btnDocs.disabled = true;
        progBox.style.display = 'block';
        statusMsg.textContent = '';
        let okCount = 0;
        const errors = [];
        for (let i = 0; i < files.length; i++) {
          const f = files[i];
          progText.textContent = '上传中 (' + (i + 1) + '/' + files.length + ')：' + f.name;
          progFill.style.width = Math.round((i / files.length) * 100) + '%';
          try {
            const saved = await uploadOneToProject(currentRootId, targetDir, f, (ratio) => {
              progFill.style.width = Math.round(((i + ratio) / files.length) * 100) + '%';
            });
            sessionUploaded.push(saved);
            okCount++;
            renderUploadedBatch();
          } catch (err) {
            errors.push(f.name + ': ' + (err?.message || err));
          }
        }
        progFill.style.width = '100%';
        progText.textContent =
          '本批完成：成功 ' + okCount + ' 个' + (errors.length ? '，失败 ' + errors.length + ' 个' : '');
        if (errors.length) {
          statusMsg.textContent = '部分失败：' + errors.slice(0, 3).join('；');
        }
        uploading = false;
        btnMedia.disabled = false;
        btnDocs.disabled = false;
      };

      const loadBrowse = async (relPath = '') => {
        if (!currentRootId) return;
        currentPath = relPath;
        listEl.textContent = '加载中…';
        crumbsEl.innerHTML = '';
        const rootCrumb = document.createElement('button');
        rootCrumb.type = 'button';
        rootCrumb.className = 'agy-pf-chip';
        rootCrumb.textContent = '根目录';
        rootCrumb.onclick = () => loadBrowse('');
        crumbsEl.appendChild(rootCrumb);
        if (currentPath) {
          let acc = '';
          for (const seg of currentPath.split('/').filter(Boolean)) {
            acc = acc ? acc + '/' + seg : seg;
            const target = acc;
            const sep = document.createElement('span');
            sep.className = 'agy-pf-muted';
            sep.textContent = '/';
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'agy-pf-chip';
            b.textContent = seg;
            b.onclick = () => loadBrowse(target);
            crumbsEl.append(sep, b);
          }
        }
        try {
          const r = await fetch(
            '/relay-files/list?root=' + encodeURIComponent(currentRootId) + '&path=' + encodeURIComponent(currentPath),
            { credentials: 'same-origin', cache: 'no-store' },
          );
          const data = await r.json();
          if (!r.ok) throw new Error(data.error || 'HTTP ' + r.status);
          listEl.innerHTML = '';

          if (data.parentPath !== null) {
            const up = document.createElement('button');
            up.type = 'button';
            up.className = 'agy-pf-item-up';
            up.textContent = '↩ 返回上一级';
            up.onclick = () => loadBrowse(data.parentPath);
            listEl.appendChild(up);
          }

          const entries = Array.isArray(data.entries) ? data.entries : [];
          if (entries.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'agy-pf-muted';
            empty.style.padding = '12px 0';
            empty.textContent = '当前目录为空。';
            listEl.appendChild(empty);
            return;
          }

          for (const item of entries) {
            const row = document.createElement('div');
            row.className = 'agy-pf-item';
            const info = document.createElement('div');
            info.className = 'agy-pf-item-main';
            const nm = document.createElement('div');
            nm.className = 'agy-pf-item-name';
            nm.textContent = (item.isDir ? '📁 ' : '📄 ') + item.name;
            const meta = document.createElement('div');
            meta.className = 'agy-pf-muted';
            meta.textContent = item.isDir ? '文件夹' : fmtBytes(item.size);
            info.append(nm, meta);

            const acts = document.createElement('div');
            acts.className = 'agy-pf-item-acts';
            if (item.isDir) {
              info.onclick = () => loadBrowse(item.relPath);
              const openBtn = document.createElement('button');
              openBtn.type = 'button';
              openBtn.className = 'agy-pf-chip';
              openBtn.textContent = '打开';
              openBtn.onclick = () => loadBrowse(item.relPath);
              acts.appendChild(openBtn);
            } else {
              const dlUrl =
                '/relay-files/download?root=' +
                encodeURIComponent(currentRootId) +
                '&path=' +
                encodeURIComponent(item.relPath);
              const dl = document.createElement('a');
              dl.className = 'agy-pf-chip primary';
              dl.href = dlUrl;
              dl.download = item.name;
              dl.textContent = '下载';
              const refBtn = document.createElement('button');
              refBtn.type = 'button';
              refBtn.className = 'agy-pf-chip';
              refBtn.textContent = '引用';
              refBtn.onclick = async () => {
                const refText = '请查看项目文件：' + item.fullPath + '（相对路径 ' + item.relPath + '）';
                closeDrawer();
                const ok = insertTextIntoComposer(refText);
                if (!ok) await copyToClipboard(refText);
              };
              acts.append(dl, refBtn);
            }
            row.append(info, acts);
            listEl.appendChild(row);
          }
        } catch (err) {
          listEl.textContent = '加载失败：' + (err?.message || err);
        }
      };

      const switchTab = (tab) => {
        activeTab = tab;
        tabUpload.dataset.active = tab === 'upload' ? '1' : '0';
        tabBrowse.dataset.active = tab === 'browse' ? '1' : '0';
        uploadPane.style.display = tab === 'upload' ? 'flex' : 'none';
        browsePane.style.display = tab === 'browse' ? 'flex' : 'none';
        if (tab === 'browse' && currentRootId) void loadBrowse(currentPath);
      };

      tabUpload.onclick = () => switchTab('upload');
      tabBrowse.onclick = () => switchTab('browse');
      btnRefresh.onclick = () => loadBrowse(currentPath);
      btnMedia.onclick = () => { inpMedia.value = ''; origInputClick.call(inpMedia); };
      btnDocs.onclick = () => { inpDocs.value = ''; origInputClick.call(inpDocs); };
      inpMedia.addEventListener('change', () => runUploadBatch(inpMedia.files, 'auto'));
      inpDocs.addEventListener('change', () => runUploadBatch(inpDocs.files, 'auto'));

      btnInsert.onclick = async () => {
        const promptText = buildUploadPrompt(sessionUploaded);
        if (!promptText) return;
        closeDrawer();
        const ok = insertTextIntoComposer(promptText);
        if (!ok) {
          await copyToClipboard(promptText);
        }
      };

      btnCopy.onclick = async () => {
        const promptText = buildUploadPrompt(sessionUploaded);
        if (!promptText) return;
        const ok = await copyToClipboard(promptText);
        statusMsg.textContent = ok ? '已复制路径到剪贴板，可直接粘贴到输入框发送。' : '复制失败，请手动复制。';
      };

      rootSelect.addEventListener('change', () => {
        currentRootId = rootSelect.value;
        try { localStorage.setItem(STORAGE_ROOT_KEY, currentRootId); } catch {}
        const found = roots.find((x) => x.id === currentRootId);
        if (found) rootLabel.textContent = found.dir;
        if (activeTab === 'browse') void loadBrowse('');
      });

      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop && !uploading) closeDrawer();
      });

      switchTab(initialTab);
      requestAnimationFrame(() => {
        backdrop.dataset.visible = '1';
      });

      fetch('/relay-files/roots', { credentials: 'same-origin', cache: 'no-store' })
        .then((r) => r.json())
        .then((data) => {
          roots = Array.isArray(data?.roots) ? data.roots : [];
          if (roots.length === 0) {
            rootLabel.textContent = '暂无可用项目目录，请先确认电脑端项目已就绪';
            btnMedia.disabled = true;
            btnDocs.disabled = true;
            return;
          }
          let saved = '';
          try { saved = localStorage.getItem(STORAGE_ROOT_KEY) || ''; } catch {}
          currentRootId = roots.some((x) => x.id === saved) ? saved : roots[0].id;
          const active = roots.find((x) => x.id === currentRootId) || roots[0];
          if (roots.length === 1) {
            rootSelect.style.display = 'none';
            rootLabel.textContent = active.name + ' · ' + active.dir;
          } else {
            rootSelect.style.display = 'block';
            rootSelect.innerHTML = '';
            for (const rt of roots) {
              const opt = document.createElement('option');
              opt.value = rt.id;
              opt.textContent = rt.name;
              rootSelect.appendChild(opt);
            }
            rootSelect.value = currentRootId;
            rootLabel.textContent = active.dir;
          }
          if (activeTab === 'browse') void loadBrowse('');
        })
        .catch(() => {
          rootLabel.textContent = '读取项目目录失败，请重试';
        });
    };

    const openMobileFileSheet = (input) => {
      const existing = document.getElementById('agy-relay-file-sheet-backdrop');
      if (existing) existing.remove();
      if (!document.body) {
        armFocusSuppression(850);
        origInputClick.call(input);
        return;
      }

      const prevAccept = input.getAttribute('accept');
      const prevCapture = input.getAttribute('capture');
      isFileSheetOpen = true;
      armFocusSuppression(900);

      const backdrop = document.createElement('div');
      backdrop.id = 'agy-relay-file-sheet-backdrop';
      backdrop.setAttribute('role', 'dialog');
      backdrop.setAttribute('aria-modal', 'true');

      const sheet = document.createElement('div');
      sheet.id = 'agy-relay-file-sheet';

      const grabber = document.createElement('div');
      grabber.className = 'agy-relay-sheet-grabber';
      const grabberBar = document.createElement('div');
      grabberBar.className = 'agy-relay-sheet-grabber-bar';
      grabber.appendChild(grabberBar);

      const group = document.createElement('div');
      group.className = 'agy-relay-sheet-group';

      const title = document.createElement('div');
      title.className = 'agy-relay-sheet-title';
      title.textContent = 'Files';
      group.appendChild(title);

      let closed = false;
      const closeSheet = () => {
        if (closed) return;
        closed = true;
        isFileSheetOpen = false;
        armFocusSuppression(450);
        document.removeEventListener('keydown', onKeyDown, true);
        backdrop.dataset.visible = '0';
        sheet.style.transform = '';
        setTimeout(() => backdrop.remove(), 220);
      };

      const onKeyDown = (ev) => {
        if (ev.key === 'Escape') closeSheet();
      };
      document.addEventListener('keydown', onKeyDown, true);

      const restoreAttrs = () => {
        if (prevAccept === null) input.removeAttribute('accept');
        else input.setAttribute('accept', prevAccept);
        if (prevCapture === null) input.removeAttribute('capture');
        else input.setAttribute('capture', prevCapture);
      };

      const pickWith = (acceptVal, captureVal) => {
        if (acceptVal) input.setAttribute('accept', acceptVal);
        else input.removeAttribute('accept');
        if (captureVal) input.setAttribute('capture', captureVal);
        else input.removeAttribute('capture');

        const cleanup = () => {
          input.removeEventListener('change', cleanup);
          input.removeEventListener('cancel', cleanup);
          window.removeEventListener('focus', onWinFocus);
          armFocusSuppression(450);
          restoreAttrs();
        };
        const onWinFocus = () => {
          armFocusSuppression(550);
          setTimeout(cleanup, 600);
        };
        input.addEventListener('change', cleanup, { once: true });
        input.addEventListener('cancel', cleanup, { once: true });
        window.addEventListener('focus', onWinFocus, { once: true });

        closeSheet();
        armFocusSuppression(900);
        origInputClick.call(input);
      };

      const options = [
        { icon: 'photo', label: '相册照片', accept: 'image/*', capture: '' },
        { icon: 'video', label: '相册视频', accept: 'video/*', capture: '' },
        { icon: 'camera', label: '相机拍照', accept: 'image/*', capture: 'environment' },
        { icon: 'file', label: '本地文件', accept: DOC_FILE_ACCEPT, capture: '' },
      ];

      for (const opt of options) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'agy-relay-sheet-btn';
        const labelSpan = document.createElement('span');
        labelSpan.textContent = opt.label;
        btn.append(makeSvgIcon(opt.icon), labelSpan);
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          pickWith(opt.accept, opt.capture);
        });
        group.appendChild(btn);
      }

      const divider = document.createElement('div');
      divider.className = 'agy-relay-sheet-divider';
      group.appendChild(divider);

      const directTitle = document.createElement('div');
      directTitle.className = 'agy-relay-sheet-title';
      directTitle.textContent = '项目目录直传（不限数量和大小）';
      group.appendChild(directTitle);

      const directOptions = [
        { icon: 'upload', label: '批量 / 大文件直传到项目', tab: 'upload' },
        { icon: 'folder', label: '项目文件浏览与下载', tab: 'browse' },
      ];
      for (const opt of directOptions) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'agy-relay-sheet-btn agy-relay-sheet-btn-accent';
        const labelSpan = document.createElement('span');
        labelSpan.textContent = opt.label;
        btn.append(makeSvgIcon(opt.icon), labelSpan);
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          closeSheet();
          openProjectFilesDrawer(opt.tab);
        });
        group.appendChild(btn);
      }

      let dragStartY = 0;
      let dragDeltaY = 0;
      sheet.addEventListener('touchstart', (e) => {
        if (e.touches.length !== 1) return;
        dragStartY = e.touches[0].clientY;
        dragDeltaY = 0;
        sheet.style.transition = 'none';
      }, { passive: true });
      sheet.addEventListener('touchmove', (e) => {
        if (!dragStartY || e.touches.length !== 1) return;
        dragDeltaY = Math.max(0, e.touches[0].clientY - dragStartY);
        if (dragDeltaY > 0) {
          sheet.style.transform = 'translateY(' + dragDeltaY + 'px)';
        }
      }, { passive: true });
      const endDrag = () => {
        if (!dragStartY) return;
        dragStartY = 0;
        sheet.style.transition = '';
        if (dragDeltaY > 72) {
          closeSheet();
        } else {
          sheet.style.transform = '';
        }
        dragDeltaY = 0;
      };
      sheet.addEventListener('touchend', endDrag, { passive: true });
      sheet.addEventListener('touchcancel', endDrag, { passive: true });

      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) closeSheet();
      });

      sheet.append(grabber, group);
      backdrop.appendChild(sheet);
      document.body.appendChild(backdrop);
      requestAnimationFrame(() => {
        backdrop.dataset.visible = '1';
      });
    };

    HTMLInputElement.prototype.click = function(...args) {
      try {
        if (this && this.type === 'file') {
          if (this.dataset?.agyDirectUpload === '1') {
            return origInputClick.apply(this, args);
          }
          armFocusSuppression(900);
          if (
            !this.hasAttribute('webkitdirectory') &&
            (this.hasAttribute('multiple') || !this.getAttribute('accept') || this.getAttribute('accept').trim() === '')
          ) {
            openMobileFileSheet(this);
            return;
          }
        }
      } catch {}
      return origInputClick.apply(this, args);
    };
  }
