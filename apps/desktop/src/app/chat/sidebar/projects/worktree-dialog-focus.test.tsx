import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { $projectTree, $startWorkSessionRequest, $worktreeDialog } from '@/store/projects'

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
  $projectTree.set([])
  $startWorkSessionRequest.set(null)
  delete (window as { hermesDesktop?: unknown }).hermesDesktop
  ;(globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT = true
})

describe('new worktree dialog focus', () => {
  it('starts in the branch name field when the project picker is shown', async () => {
    const project = (id: string) => ({ id, isAuto: true, label: id, path: `/code/${id}`, repos: [], sessionCount: 0 })
    $projectTree.set([project('app'), project('other')] as never)

    // The input's `autoFocus` normally wins, and Radix then skips its open
    // autofocus. Drop that first call, as when the opener still holds focus, so
    // Radix has to choose.
    const focus = vi.spyOn(HTMLInputElement.prototype, 'focus').mockImplementationOnce(() => {})
    $worktreeDialog.set({ repoPath: '/code/app' })
    render(<WorktreeDialog />)

    await waitFor(() => expect(document.activeElement).toBe(screen.getByPlaceholderText('e.g. my-feature')))
    focus.mockRestore()
  })
})
