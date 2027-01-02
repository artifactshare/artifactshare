export function CodeBlock({ children }: { children: string }) {
  return (
    <pre className="bg-muted rounded-[var(--r-md)] px-4 py-3 font-mono text-xs leading-(--lh-prose) wrap-anywhere whitespace-pre-wrap">
      {children.split('\n').map((line, at, lines) => (
        <CodeLine key={lines.slice(0, at + 1).join('\n')} line={line} />
      ))}
    </pre>
  )
}

function CodeLine({ line }: { line: string }) {
  const indent = line.search(/\S/) + 2
  return (
    <span
      className="block"
      style={{ paddingLeft: `${indent}ch`, textIndent: `-${indent}ch` }}
    >
      {line}
    </span>
  )
}

export function PromptText({ text, slots }: { text: string; slots: string[] }) {
  return (
    <div className="border-border flex flex-col gap-4 rounded-[var(--r-md)] border p-5 text-sm leading-(--lh-prose)">
      {text.split('\n\n').map((block) => (
        <Block key={block} block={block} slots={slots} />
      ))}
    </div>
  )
}

function Block({ block, slots }: { block: string; slots: string[] }) {
  if (block.startsWith('{')) return <CodeBlock>{block}</CodeBlock>
  if (block.startsWith('## '))
    return <h3 className="-mb-2 pt-2 font-semibold">{block.slice(3)}</h3>
  if (block.startsWith('# '))
    return <h3 className="text-base font-semibold">{block.slice(2)}</h3>
  if (block.startsWith('1. '))
    return (
      <ol className="marker:text-muted-foreground flex list-decimal flex-col gap-3 pl-5">
        {block.split(/\n(?=\d+\. )/).map((item) => (
          <li key={item} className="pl-1 text-pretty">
            {item.split('\n').map((line) => (
              <Line
                key={line}
                line={line.replace(/^(\d+\.)? +/, '')}
                slots={slots}
              />
            ))}
          </li>
        ))}
      </ol>
    )
  if (block.startsWith('- '))
    return (
      <ul className="marker:text-faint flex list-disc flex-col gap-1.5 pl-5">
        {block.split('\n').map((line) => (
          <li key={line} className="pl-1 text-pretty">
            <Words text={line.slice(2)} />
          </li>
        ))}
      </ul>
    )
  return (
    <p className="text-pretty">
      {block.split('\n').map((line) => (
        <Line key={line} line={line} slots={slots} />
      ))}
    </p>
  )
}

function Line({ line, slots }: { line: string; slots: string[] }) {
  const slot = slots.find((text) => line.endsWith(text))
  if (!slot)
    return (
      <span className="block">
        <Words text={line} />
      </span>
    )
  return (
    <span className="block">
      {line.slice(0, -slot.length)}
      <span className="border-border text-muted-foreground inline-block rounded-[var(--r-sm)] border border-dashed px-2 py-0.5">
        {slot}
      </span>
    </span>
  )
}

function Words({ text }: { text: string }) {
  const parts = text.split('`')
  return parts.map((part, at) =>
    at % 2 === 1 ? (
      <code
        key={parts.slice(0, at + 1).join('`')}
        className="bg-muted inline-block max-w-full rounded-[var(--r-sm)] px-1 font-mono text-xs leading-(--lh-prose) wrap-anywhere"
      >
        {part}
      </code>
    ) : (
      part
    ),
  )
}
