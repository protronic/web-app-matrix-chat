<script lang="ts">
import {defineComponent, h, type PropType, type VNode, type VNodeChild} from 'vue';
import type {MarkdownBlock, MarkdownInline, MarkdownListItem} from '../ui/markdown';

type Alignment = 'left' | 'center' | 'right' | null;

function renderInlineChildren(children: MarkdownInline[]): VNodeChild[] {
  return children.map(renderInline);
}

function renderInline(inline: MarkdownInline): VNodeChild {
  switch (inline.type) {
    case 'text':
      return inline.text;
    case 'strong':
      return h('strong', null, renderInlineChildren(inline.children));
    case 'emphasis':
      return h('em', null, renderInlineChildren(inline.children));
    case 'strikethrough':
      return h('del', null, renderInlineChildren(inline.children));
    case 'code':
      return h('code', {class: 'matrix-chat-markdown-inline-code'}, inline.text);
    case 'link':
      return h(
        'a',
        {
          href: inline.href,
          target: '_blank',
          rel: 'noopener noreferrer',
          title: inline.href,
        },
        renderInlineChildren(inline.children),
      );
    case 'break':
      return h('br');
  }
}

function renderCell(children: MarkdownInline[], header: boolean, align: Alignment | undefined): VNode {
  return h(
    header ? 'th' : 'td',
    {class: align ? `matrix-chat-markdown-align-${align}` : undefined},
    renderInlineChildren(children),
  );
}

function renderListItem(item: MarkdownListItem): VNode {
  const children = item.children.map(renderBlock);
  if (item.checked === undefined) return h('li', null, children);
  return h('li', {class: 'matrix-chat-markdown-task'}, [
    h('input', {
      class: 'matrix-chat-markdown-checkbox',
      type: 'checkbox',
      disabled: true,
      checked: item.checked,
    }),
    h('div', {class: 'matrix-chat-markdown-task-content'}, children),
  ]);
}

function renderBlock(block: MarkdownBlock): VNode {
  switch (block.type) {
    case 'paragraph':
      return h('p', null, renderInlineChildren(block.children));
    case 'heading':
      // A heading is an emphasized line, not a new level in the host outline.
      return h(
        'p',
        {class: 'matrix-chat-markdown-heading', 'data-level': block.level},
        renderInlineChildren(block.children),
      );
    case 'code':
      return h('pre', {class: 'matrix-chat-markdown-pre'}, [
        h(
          'code',
          {
            class: block.language
              ? `matrix-chat-markdown-code-block language-${block.language}`
              : 'matrix-chat-markdown-code-block',
            ...(block.language === undefined ? {} : {'data-language': block.language}),
          },
          block.text,
        ),
      ]);
    case 'list':
      return h(
        block.ordered ? 'ol' : 'ul',
        {
          class: 'matrix-chat-markdown-list',
          ...(block.ordered && block.start !== undefined ? {start: block.start} : {}),
        },
        block.items.map(renderListItem),
      );
    case 'quote':
      return h('blockquote', null, block.children.map(renderBlock));
    case 'rule':
      return h('hr');
    case 'table':
      return h('div', {class: 'matrix-chat-markdown-table-wrapper'}, [
        h('table', {class: 'matrix-chat-markdown-table'}, [
          h('thead', null, [
            h(
              'tr',
              null,
              block.header.map((cell, index) => renderCell(cell, true, block.align[index])),
            ),
          ]),
          h('tbody', null,
            block.rows.map((row) =>
              h(
                'tr',
                null,
                row.map((cell, index) => renderCell(cell, false, block.align[index])),
              ),
            ),
          ),
        ]),
      ]);
  }
}

export default defineComponent({
  name: 'MarkdownContent',
  props: {
    blocks: {
      type: Array as PropType<MarkdownBlock[]>,
      required: true,
    },
  },
  setup(props) {
    return () =>
      h(
        'div',
        {class: 'matrix-chat-markdown', 'data-testid': 'matrix-chat-message-markdown'},
        props.blocks.map(renderBlock),
      );
  },
});
</script>

<style>
.matrix-chat-markdown {
  box-sizing: border-box;
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.matrix-chat-markdown *,
.matrix-chat-markdown *::before,
.matrix-chat-markdown *::after {
  box-sizing: border-box;
}

.matrix-chat-markdown > :first-child {
  margin-top: 0;
}

.matrix-chat-markdown > :last-child {
  margin-bottom: 0;
}

.matrix-chat-markdown p {
  min-width: 0;
  margin: 0.5rem 0;
}

.matrix-chat-markdown .matrix-chat-markdown-heading {
  font-size: 1.05rem;
  font-weight: 700;
  line-height: 1.35;
}

.matrix-chat-markdown strong {
  font-weight: 700;
}

.matrix-chat-markdown em {
  font-style: italic;
}

.matrix-chat-markdown del {
  text-decoration: line-through;
}

.matrix-chat-markdown a {
  color: inherit;
  text-decoration: underline;
  overflow-wrap: anywhere;
}

.matrix-chat-markdown a:focus-visible {
  outline: 2px solid var(--oc-role-outline, currentColor);
  outline-offset: 2px;
}

.matrix-chat-markdown .matrix-chat-markdown-inline-code,
.matrix-chat-markdown .matrix-chat-markdown-code-block {
  font-family: monospace;
  background-color: var(--oc-role-surface-container, #f6f8fa);
  background-color: color-mix(in srgb, currentColor 8%, transparent);
  border-radius: 0.25rem;
}

.matrix-chat-markdown .matrix-chat-markdown-inline-code {
  padding: 0.125rem 0.25rem;
  overflow-wrap: anywhere;
}

.matrix-chat-markdown .matrix-chat-markdown-pre {
  min-width: 0;
  max-width: 100%;
  margin: 0.5rem 0;
  padding: 0.5rem;
  overflow-x: auto;
  white-space: pre;
  background-color: var(--oc-role-surface-container, #f6f8fa);
  background-color: color-mix(in srgb, currentColor 8%, transparent);
  border-radius: 0.375rem;
}

.matrix-chat-markdown .matrix-chat-markdown-code-block {
  display: block;
  min-width: max-content;
  padding: 0;
  overflow-wrap: normal;
  white-space: pre;
  background: transparent;
}

.matrix-chat-markdown .matrix-chat-markdown-list {
  min-width: 0;
  margin: 0.5rem 0;
  padding-left: 1.5rem;
}

.matrix-chat-markdown ul.matrix-chat-markdown-list {
  list-style: disc;
}

.matrix-chat-markdown ol.matrix-chat-markdown-list {
  list-style: decimal;
}

.matrix-chat-markdown li {
  min-width: 0;
  margin: 0.25rem 0;
  padding-left: 0.125rem;
}

.matrix-chat-markdown li > .matrix-chat-markdown-list {
  margin: 0.25rem 0;
}

.matrix-chat-markdown .matrix-chat-markdown-task {
  display: flex;
  align-items: flex-start;
  list-style: none;
}

.matrix-chat-markdown .matrix-chat-markdown-task-content {
  flex: 1;
  min-width: 0;
}

.matrix-chat-markdown .matrix-chat-markdown-task-content > :first-child {
  margin-top: 0;
}

.matrix-chat-markdown .matrix-chat-markdown-task-content > :last-child {
  margin-bottom: 0;
}

.matrix-chat-markdown .matrix-chat-markdown-checkbox {
  flex: 0 0 auto;
  margin: 0.175rem 0.375rem 0 0;
  vertical-align: top;
  accent-color: var(--oc-role-primary, currentColor);
}

.matrix-chat-markdown blockquote {
  min-width: 0;
  margin: 0.5rem 0;
  padding: 0.125rem 0 0.125rem 0.75rem;
  color: inherit;
  border-left: 3px solid var(--oc-role-outline-variant, #79747e);
}

.matrix-chat-markdown hr {
  margin: 0.75rem 0;
  border: 0;
  border-top: 1px solid var(--oc-role-outline-variant, #79747e);
}

.matrix-chat-markdown .matrix-chat-markdown-table-wrapper {
  display: block;
  min-width: 0;
  max-width: 100%;
  margin: 0.5rem 0;
  overflow-x: auto;
}

.matrix-chat-markdown .matrix-chat-markdown-table {
  width: max-content;
  min-width: 100%;
  margin: 0;
  font: inherit;
  border-spacing: 0;
  border-collapse: collapse;
}

.matrix-chat-markdown .matrix-chat-markdown-table th,
.matrix-chat-markdown .matrix-chat-markdown-table td {
  min-width: 0;
  padding: 0.25rem 0.5rem;
  text-align: left;
  vertical-align: top;
  border: 1px solid var(--oc-role-outline-variant, #79747e);
}

.matrix-chat-markdown .matrix-chat-markdown-table th {
  font-weight: 600;
  background-color: color-mix(in srgb, currentColor 8%, transparent);
}

.matrix-chat-markdown .matrix-chat-markdown-table .matrix-chat-markdown-align-left {
  text-align: left;
}

.matrix-chat-markdown .matrix-chat-markdown-table .matrix-chat-markdown-align-center {
  text-align: center;
}

.matrix-chat-markdown .matrix-chat-markdown-table .matrix-chat-markdown-align-right {
  text-align: right;
}
</style>
