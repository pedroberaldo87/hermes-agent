import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { $startWorkSessionRequest, $worktreeDialog } from '@/store/projects'

import { WorktreeDialog } from './worktree-dialog'

type ActGlobal = typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }

beforeEach(() => {
  ;(globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT = false
  ;(window as { hermesDesktop?: unknown }).hermesDesktop = {
    git: {
      baseBranchList: vi.fn(async () => []),
      branchList: vi.fn(async () => []),
      worktreeAdd: vi.fn(() => new Promise(() => {})),
      worktreeList: vi.fn(async () => [])
    }
  }
})

afterEach(() => {
  cleanup()
  $worktreeDialog.set(null)
  $startWorkSessionRequest.set(null)
  delete (window as { hermesDesktop?: unknown }).hermesDesktop
  ;(globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT = true
})

describe('new worktree dialog hand-off', () => {
  it("gives the new worktree to the opener's hand-off instead of starting an empty session", async () => {
    const onCreated = vi.fn()
    const git = (window as unknown as { hermesDesktop: { git: Record<string, unknown> } }).hermesDesktop.git
    git.worktreeAdd = vi.fn(async () => ({ branch: 'my-work', path: '/code/app/.worktrees/my-work' }))
    $worktreeDialog.set({ onCreated, repoPath: '/code/app' })
    render(<WorktreeDialog />)

    const input = screen.getByPlaceholderText('e.g. my-feature')
    fireEvent.change(input, { target: { value: 'my-work' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('/code/app/.worktrees/my-work'))
    expect($startWorkSessionRequest.get()).toBeNull()
  })
})
