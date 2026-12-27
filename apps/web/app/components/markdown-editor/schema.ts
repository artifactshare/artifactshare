import {
  Schema,
  type Attrs,
  type Mark,
  type MarkType,
  type Node,
  type NodeType,
} from 'prosemirror-model'

export type ItemKind = 'bullet' | 'ordered' | 'task'

const source = {
  id: { default: null },
  src: { default: null },
  before: { default: null },
}

const inline = { group: 'block', content: 'inline*' }

export const schema = new Schema({
  nodes: {
    doc: {
      content: 'block+',
      attrs: {
        tail: { default: '\n' },
        last: { default: null },
        eol: { default: '\n' },
      },
    },
    paragraph: {
      ...inline,
      attrs: source,
      parseDOM: [{ tag: 'p' }],
      toDOM: () => ['p', 0],
    },
    heading: {
      ...inline,
      defining: true,
      attrs: { ...source, level: { default: 1 } },
      parseDOM: [1, 2, 3, 4, 5, 6].map((level) => ({
        tag: `h${level}`,
        attrs: { level },
      })),
      toDOM: (node) => [`h${node.attrs.level}`, 0],
    },
    item: {
      ...inline,
      defining: true,
      attrs: {
        ...source,
        kind: { default: 'bullet' },
        level: { default: 0 },
        checked: { default: false },
        lead: { default: null },
        marker: { default: null },
        num: { default: null },
        pad: { default: ' ' },
      },
      toDOM: () => ['div', 0],
    },
    quote: {
      ...inline,
      defining: true,
      attrs: source,
      parseDOM: [{ tag: 'blockquote' }],
      toDOM: () => ['blockquote', 0],
    },
    codeblock: {
      group: 'block',
      content: 'text*',
      marks: '',
      code: true,
      defining: true,
      attrs: { ...source, info: { default: '' }, fence: { default: '```' } },
      parseDOM: [{ tag: 'pre', preserveWhitespace: 'full' }],
      toDOM: () => ['pre', ['code', 0]],
    },
    rule: {
      group: 'block',
      attrs: source,
      parseDOM: [{ tag: 'hr' }],
      toDOM: () => ['hr'],
    },
    raw: {
      group: 'block',
      atom: true,
      attrs: { ...source, kind: { default: 'other' }, text: { default: '' } },
      toDOM: () => ['div'],
    },
    text: { group: 'inline' },
    soft: {
      group: 'inline',
      inline: true,
      selectable: false,
      toDOM: () => ['span', ' '],
      leafText: () => '\n',
    },
    hard: {
      group: 'inline',
      inline: true,
      selectable: false,
      attrs: { src: { default: '\\' } },
      parseDOM: [{ tag: 'br' }],
      toDOM: () => ['br'],
      leafText: () => '\n',
    },
    chip: {
      group: 'inline',
      inline: true,
      atom: true,
      attrs: { src: {} },
      toDOM: (node) => ['span', node.attrs.src],
      leafText: (node) => String(node.attrs.src),
    },
  },
  marks: {
    link: {
      attrs: {
        href: {},
        title: { default: null },
        form: { default: 'inline' },
      },
      inclusive: false,
      parseDOM: [
        {
          tag: 'a[href]',
          getAttrs: (element) => ({ href: element.getAttribute('href') }),
        },
      ],
      toDOM: (mark) => [
        'a',
        { href: mark.attrs.href, title: mark.attrs.title },
        0,
      ],
    },
    strong: {
      attrs: { d: { default: '**' } },
      parseDOM: [{ tag: 'strong' }, { tag: 'b' }],
      toDOM: () => ['strong', 0],
    },
    em: {
      attrs: { d: { default: '*' } },
      parseDOM: [{ tag: 'em' }, { tag: 'i' }],
      toDOM: () => ['em', 0],
    },
    strike: {
      attrs: { d: { default: '~~' } },
      parseDOM: [{ tag: 'del' }, { tag: 's' }],
      toDOM: () => ['del', 0],
    },
    code: {
      inclusive: false,
      parseDOM: [{ tag: 'code' }],
      toDOM: () => ['code', 0],
    },
  },
})

export const N = schema.nodes as Record<
  | 'doc'
  | 'paragraph'
  | 'heading'
  | 'item'
  | 'quote'
  | 'codeblock'
  | 'rule'
  | 'raw'
  | 'soft'
  | 'hard'
  | 'chip',
  NodeType
>
export const M = schema.marks as Record<
  'link' | 'strong' | 'em' | 'strike' | 'code',
  MarkType
>

type SourceAttrs = {
  id: number | null
  src: string | null
  before: string | null
}
export type ItemAttrs = SourceAttrs & {
  kind: ItemKind
  level: number
  checked: boolean
  lead: string | null
  marker: string | null
  num: number | null
  pad: string
}

export const sourceOf = ({ attrs }: Node): SourceAttrs => ({
  id: attrs.id,
  src: attrs.src,
  before: attrs.before,
})
export const itemAttrs = (node: Node) => node.attrs as ItemAttrs
export const hasMark = (marks: readonly Mark[], type: MarkType) =>
  marks.some((mark) => mark.type === type)

export type { Attrs }
