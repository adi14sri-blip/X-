// Pure-ish HTML builders for Ximi's chat surface.

import { icon } from './icons.js';
import { escapeHtml, escapeAttr, formatBytes } from './util.js';
import { renderMarkdown } from './markdown.js';

export const SUGGESTIONS = [
  {
    icon: 'lightbulb',
    title: 'Explain a concept',
    desc: 'How HTTPS keeps a connection secure',
    prompt: 'Explain how HTTPS works in simple terms.',
  },
  {
    icon: 'code',
    title: 'Write some code',
    desc: 'Python script to rename files in a folder',
    prompt: 'Write a Python script that renames every JPG file in a folder to vacation_001.jpg, vacation_002.jpg, and so on.',
  },
  {
    icon: 'calculator',
    title: 'Do quick math',
    desc: 'Percentages, sums, square roots',
    prompt: 'What is 15% of 240?',
  },
  {
    icon: 'file',
    title: 'Summarise text',
    desc: 'Paste an article after the prompt',
    prompt: 'Summarize: ',
    fill: true,
  },
  {
    icon: 'rocket',
    title: 'Brainstorm ideas',
    desc: 'Five angles on a weekend project',
    prompt: 'Give me 5 ideas for a productive weekend side project.',
  },
  {
    icon: 'sparkle',
    title: 'See what Ximi can do',
    desc: 'Capabilities in demo and API mode',
    prompt: 'What can you do?',
  },
];

export function emptyStateHtml() {
  const hour = new Date().getHours();
  const greeting = hour < 5 ? 'Good night' : hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  return `
    <div class="empty-hero">
      <div class="empty-mark" aria-hidden="true">${icon('sparkle', 32)}</div>
      <h1>${greeting}. <span class="grad">How can I help?</span></h1>
      <p>I'm Ximi — your AI assistant. Ask me anything, or start with one of these ideas.</p>
      <div class="suggestions">
        ${SUGGESTIONS.map(
          (s) => `
          <button class="suggestion" type="button" data-prompt="${escapeAttr(s.prompt)}"${s.fill ? ' data-fill="true"' : ''}>
            <span class="suggestion-icon">${icon(s.icon, 17)}</span>
            <span><strong>${escapeHtml(s.title)}</strong><span class="desc">${escapeHtml(s.desc)}</span></span>
          </button>`,
        ).join('')}
      </div>
    </div>`;
}

function attachChipsHtml(attachments) {
  if (!attachments?.length) return '';
  return `<div class="attach-chips">${attachments
    .map((a) => `<span class="attach-chip">${icon('file', 12)}<span>${escapeHtml(a.name)}</span></span>`)
    .join('')}</div>`;
}

function userMessageHtml(msg) {
  return `
    <div class="msg user" data-msg-id="${escapeAttr(msg.id)}">
      <div class="msg-body">
        <div class="user-bubble">
          ${msg.content ? `<div class="user-text">${escapeHtml(msg.content)}</div>` : ''}
          ${attachChipsHtml(msg.attachments)}
        </div>
        ${
          msg.content
            ? `<div class="msg-actions">
                <button class="msg-action" type="button" data-action="copy-msg" data-msg-id="${escapeAttr(msg.id)}">${icon('copy', 14)}<span>Copy</span></button>
              </div>`
            : ''
        }
      </div>
    </div>`;
}

function assistantMessageHtml(msg, isLastAssistant) {
  const streaming = Boolean(msg.streaming) && !msg.error;
  const meta = [];
  if (msg.mode === 'demo') meta.push(`<span class="chip-demo">${icon('sparkle', 11)} Demo response</span>`);
  if (msg.stopped) meta.push('<span class="chip-demo stopped">Stopped</span>');
  if (msg.error && msg.content) meta.push('<span class="chip-demo stopped">Incomplete</span>');

  const reasoning = msg.reasoning
    ? `<details class="reasoning"${streaming ? ' open' : ''}>
         <summary>${icon('sparkle', 14)} Thinking${streaming ? '…' : ''}</summary>
         <div class="reasoning-body">${escapeHtml(msg.reasoning)}</div>
       </details>`
    : '';

  let body = '';
  if (msg.content) {
    body = `<div class="md-body">${renderMarkdown(msg.content)}${streaming ? '<span class="cursor"></span>' : ''}</div>`;
  } else if (streaming) {
    body = `<div class="typing" role="status" aria-label="Ximi is thinking"><span></span><span></span><span></span></div>`;
  }

  const error = msg.error
    ? `<div class="error-box">
         ${icon('alert', 18)}
         <div>
           <strong>Couldn't get a response</strong>
           <p>${escapeHtml(msg.error)}</p>
           <div class="error-actions">
             <button class="btn btn-sm" type="button" data-action="retry" data-msg-id="${escapeAttr(msg.id)}">${icon('refresh', 13)} Try again</button>
             <button class="btn btn-sm btn-ghost" type="button" data-action="open-settings">Open settings</button>
           </div>
         </div>
       </div>`
    : '';

  const showActions = !streaming && (msg.content || msg.error || msg.stopped);
  const actions = showActions
    ? `<div class="msg-actions">
         ${msg.content ? `<button class="msg-action" type="button" data-action="copy-msg" data-msg-id="${escapeAttr(msg.id)}">${icon('copy', 14)}<span>Copy</span></button>` : ''}
         ${isLastAssistant || msg.error ? `<button class="msg-action" type="button" data-action="regenerate" data-msg-id="${escapeAttr(msg.id)}">${icon('refresh', 14)}<span>Regenerate</span></button>` : ''}
         ${msg.model ? `<span class="msg-model">${escapeHtml(msg.model)}</span>` : ''}
       </div>`
    : '';

  return `
    <div class="msg assistant${msg.error ? ' has-error' : ''}" data-msg-id="${escapeAttr(msg.id)}">
      <div class="avatar bot-avatar" aria-hidden="true">${icon('sparkle', 18)}</div>
      <div class="msg-body">
        ${meta.length ? `<div class="msg-meta">${meta.join('')}</div>` : ''}
        ${reasoning}
        ${body}
        ${error}
        ${actions}
      </div>
    </div>`;
}

export function messageHtml(msg, { isLastAssistant = false } = {}) {
  return msg.role === 'user' ? userMessageHtml(msg) : assistantMessageHtml(msg, isLastAssistant);
}

export function conversationHtml(chat, lastAssistantId) {
  const msgs = chat.messages;
  return `<div class="messages">${msgs
    .map((m) => messageHtml(m, { isLastAssistant: m.id === lastAssistantId }))
    .join('')}</div>`;
}

export function attachmentPillsHtml(attachments) {
  return attachments
    .map(
      (a) => `
      <span class="attach-pill">
        ${icon('file', 14)}
        <span class="name" title="${escapeAttr(a.name)}">${escapeHtml(a.name)}</span>
        <span class="size">${formatBytes(a.size)}</span>
        <button class="remove" type="button" data-remove-attach="${escapeAttr(a.id)}" title="Remove" aria-label="Remove ${escapeAttr(a.name)}">${icon('x', 12)}</button>
      </span>`,
    )
    .join('');
}
