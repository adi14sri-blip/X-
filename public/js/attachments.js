// File attachments for the composer: reads text/code files locally and keeps
// them in memory until the message is sent (contents are never uploaded as-is).

import { $, uid } from './util.js';
import { attachmentPillsHtml } from './render.js';

const TEXT_EXT_RE =
  /^(txt|md|markdown|json|js|mjs|cjs|ts|tsx|jsx|py|csv|log|html|css|xml|yml|yaml|sh|sql|java|go|rs|c|h|cpp|ini|toml|env)$/;
const MAX_FILES = 5;
const MAX_FILE_BYTES = 200 * 1024;

export function createAttachments({ onChange, toast, isBusy }) {
  let items = [];
  const input = $('#fileInput');
  const listEl = $('#attachList');
  const composer = $('#composer');

  function render() {
    listEl.innerHTML = attachmentPillsHtml(items);
  }

  async function addFiles(fileList) {
    if (isBusy()) {
      toast('Wait for the current reply to finish before attaching files.');
      return;
    }
    for (const file of fileList) {
      if (items.length >= MAX_FILES) {
        toast(`You can attach up to ${MAX_FILES} files per message.`);
        break;
      }
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      const isText = file.type.startsWith('text/') || file.type === 'application/json' || TEXT_EXT_RE.test(ext);
      if (!isText) {
        toast(`"${file.name}" isn't a text file — only text and code files can be attached.`);
        continue;
      }
      if (file.size > MAX_FILE_BYTES) {
        toast(`"${file.name}" is too large (max 200 KB per text file).`);
        continue;
      }
      let content = '';
      try {
        content = await file.text();
      } catch {
        toast(`Could not read "${file.name}".`);
        continue;
      }
      if (!content.trim()) {
        toast(`"${file.name}" is empty.`);
        continue;
      }
      if (items.some((a) => a.name === file.name && a.content === content)) {
        toast(`"${file.name}" is already attached.`);
        continue;
      }
      items.push({ id: uid(), name: file.name, size: file.size, content });
    }
    render();
    onChange();
  }

  function take() {
    const out = items.map((a) => ({ name: a.name, size: a.size, content: a.content }));
    items = [];
    render();
    return out;
  }

  function clear() {
    items = [];
    render();
  }

  const count = () => items.length;

  $('#attachBtn').addEventListener('click', () => {
    if (!isBusy()) input.click();
  });

  input.addEventListener('change', async () => {
    const files = [...input.files];
    input.value = '';
    await addFiles(files);
  });

  listEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-remove-attach]');
    if (!btn) return;
    items = items.filter((a) => a.id !== btn.dataset.removeAttach);
    render();
    onChange();
  });

  // drag & drop onto the composer
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());
  composer.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    composer.classList.add('drag');
  });
  composer.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  composer.addEventListener('dragleave', (e) => {
    if (!composer.contains(e.relatedTarget)) composer.classList.remove('drag');
  });
  composer.addEventListener('drop', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    composer.classList.remove('drag');
    await addFiles([...(e.dataTransfer?.files || [])]);
  });

  return { addFiles, take, clear, render, count };
}
