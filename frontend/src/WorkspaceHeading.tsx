import type { ReactNode } from 'react'

export default function WorkspaceHeading({ title, id, description, children }: {
  title: string
  id?: string
  description?: string
  children?: ReactNode
}) {
  return (
    <header className="workspace-heading">
      <div>
        <h1 id={id}>{title}</h1>
        {description && <p className="muted">{description}</p>}
      </div>
      {children && <div className="workspace-heading-controls">{children}</div>}
    </header>
  )
}
