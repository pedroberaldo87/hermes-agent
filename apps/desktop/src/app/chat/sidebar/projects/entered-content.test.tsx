import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SidebarProvider } from '@/components/ui/sidebar'

import { EnteredProjectContent } from './entered-content'
import type { SidebarProjectTree } from './workspace-groups'

afterEach(cleanup)

describe('EnteredProjectContent', () => {
  it('offers a new session in a single folder that has none yet', () => {
    const project = {
      id: 'empty',
      label: 'app',
      path: '/code/app',
      repos: [{ groups: [], id: '/code/app', label: 'app', path: '/code/app', sessionCount: 0 }],
      sessionCount: 0
    } as unknown as SidebarProjectTree

    render(
      <SidebarProvider>
        <EnteredProjectContent onNewSession={vi.fn()} project={project} renderRows={() => null} />
      </SidebarProvider>
    )

    expect(screen.getByRole('button', { name: /new session/i })).toBeTruthy()
  })
})
