// Sidebar: chat history list, search, rename/delete/new-chat triggers.

import { $, escapeHtml, escapeAttr } from './util.js';
import { icon } from './icons.js';

function groupLabel(ts) {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = 86_400_000;
  if (ts >= startOfToday) return 'Today';
  if (ts >= startOfToday - day) return 'Yesterday';
  if (ts >= startOfToday - 7 * day) return 'Previous 7 days';
  if (ts >= startOfToday - 30 * day) return 'Previous 30 days';
  return 'Older';
}

export function createSidebar({ getChats, getActiveId, onSelect, onNew, onRename, onDelete }) {
  const listEl = $('#chatList');
  const searchEl = $('#chatSearch');
  let query = '';

  function render() {
    const q = query.trim().toLowerCase();
    const sorted = [...getChats()].sort((a, b) => b.updatedAt - a.updatedAt);
    const filtered = q
      ? sorted.filter(
          (c) =>
            c.title.toLowerCase().includes(q) ||
            c.messages.some((m) => (m.content || '').toLowerCase().includes(q)),
        )
      : sorted;

    if (!filtered.length) {
      listEl.innerHTML = `<div class="chat-list-empty">${icon('message', 22)}<span>${
        q ? 'No chats match your search.' : 'No conversations yet.<br>Start a new chat to begin.'
      }</span></div>`;
      return;
    }

    const activeId = getActiveId();
    let html = '';
    let group = '';
    for (const c of filtered) {
      const g = groupLabel(c.updatedAt);
      if (g !== group) {
        html += `<div class="chat-group-label">${g}</div>`;
        group = g;
      }
      const id = escapeAttr(c.id);
      html += `
        <div class="chat-item${c.id === activeId ? ' active' : ''}" data-chat-id="${id}" role="button" tabindex="0" title="${escapeAttr(c.title)}">
          <span class="chat-item-title">${escapeHtml(c.title)}</span>
          <span class="chat-item-actions">
            <button class="chat-action-btn" type="button" data-chat-action="rename" data-chat-id="${id}" title="Rename" aria-label="Rename chat">${icon('pencil', 14)}</button>
            <button class="chat-action-btn danger" type="button" data-chat-action="delete" data-chat-id="${id}" title="Delete" aria-label="Delete chat">${icon('trash', 14)}</button>
          </span>
        </div>`;
    }
    listEl.innerHTML = html;
  }

  searchEl.addEventListener('input', () => {
    query = searchEl.value;
    render();
  });

  $('#newChatBtn').addEventListener('click', onNew);
  $('#topNewChatBtn').addEventListener('click', onNew);
  $('#brandLink').addEventListener('click', (e) => {
    e.preventDefault();
    onNew();
  });

  listEl.addEventListener('click', (e) => {
    const action = e.target.closest('[data-chat-action]');
    if (action) {
      e.stopPropagation();
      if (action.dataset.chatAction === 'rename') onRename(action.dataset.chatId);
      else if (action.dataset.chatAction === 'delete') onDelete(action.dataset.chatId);
      return;
    }
    const item = e.target.closest('.chat-item');
    if (item) onSelect(item.dataset.chatId);
  });

  listEl.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const item = e.target.closest('.chat-item');
    if (item && e.target === item) {
      e.preventDefault();
      onSelect(item.dataset.chatId);
    }
  });

  return { render };
}
