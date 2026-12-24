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

describe('new worktree dialog close button', () => {
  it('is not offered while the worktree is being created', async () => {
    $worktreeDialog.set({ repoPath: '/code/app' })
    render(<WorktreeDialog />)

    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy()

    const input = screen.getByPlaceholderText('e.g. my-feature')
    fireEvent.change(input, { target: { value: 'my-work' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Close' })).toBeNull())
  })
})
