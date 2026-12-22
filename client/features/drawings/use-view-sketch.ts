import { useCallback, useEffect, useRef, useState } from 'react'

import {
  stageDrawing,
  stageDrawingDraft
} from '@/client/features/chat/composer/attachments/draft-attachments'
import { attachmentKey, liveStore } from '@/client/features/chat/chat-store'
import type { WorkspaceTabId } from '@/lib/types'

import { useDrawingLayer } from './use-drawing-layer'

type UseViewSketchOptions = {
  active: boolean
  viewId: string
  sessionId: string
  source: WorkspaceTabId
  workspaceId: string
  onEditingStart: () => void
}

export type ViewSketchController = ReturnType<typeof useViewSketch>

export function useViewSketch({
  active,
  viewId,
  sessionId,
  source,
  workspaceId,
  onEditingStart
}: UseViewSketchOptions) {
  const attachmentIdRef = useRef(`sketch:${viewId}`)
  const uploadRevisionRef = useRef(0)
  const uploadedBlobRef = useRef<Blob | null>(null)
  const pendingStageRef = useRef<Promise<void> | null>(null)
  const acceptExportsRef = useRef(true)
  const [finishing, setFinishing] = useState(false)

  // While drawing, every commit only refreshes the chip's local preview. The
  // single upload happens when the sketching session ends: prepareForSend
  // (submit) or deactivate (tab switch, continue in chat).
  const change = useCallback(
    (blob: Blob | null) => {
      if (!acceptExportsRef.current) return
      if (!blob) {
        uploadRevisionRef.current += 1
        uploadedBlobRef.current = null
        pendingStageRef.current = null
        liveStore.getState().removeAttachment(workspaceId, attachmentIdRef.current)
        return
      }

      stageDrawingDraft({
        workspaceId,
        sessionId,
        localId: attachmentIdRef.current,
        purpose: 'sketch',
        source,
        blob
      })
    },
    [sessionId, source, workspaceId]
  )

  // Exports are cached per history version, so an unchanged sketch comes back
  // as the same Blob instance — the identity check is what makes repeated
  // deactivations free instead of re-uploading the same image. A failed
  // upload removes the attachment, so "same blob but not staged" retries.
  const uploadIfNeeded = useCallback(
    (blob: Blob | null): Promise<void> => {
      if (!blob) return pendingStageRef.current ?? Promise.resolve()
      if (blob === uploadedBlobRef.current) {
        const staged = liveStore
          .getState()
          .attachments[attachmentKey(workspaceId, sessionId)]?.some(
            attachment =>
              attachment.localId === attachmentIdRef.current &&
              attachment.kind !== 'text' &&
              (attachment.status === 'ready' || attachment.status === 'uploading')
          )
        if (staged) return pendingStageRef.current ?? Promise.resolve()
      }
      uploadedBlobRef.current = blob
      const revision = ++uploadRevisionRef.current
      const pending = stageDrawing({
        workspaceId,
        sessionId,
        localId: attachmentIdRef.current,
        purpose: 'sketch',
        source,
        blob,
        isCurrent: () => uploadRevisionRef.current === revision
      })
      pendingStageRef.current = pending
      return pending
    },
    [sessionId, source, workspaceId]
  )

  const drawing = useDrawingLayer({
    mode: 'sketch',
    onChange: change,
    onEditingStart
  })
  const { controls } = drawing

  const prepareForSend = useCallback(async () => {
    await uploadIfNeeded(await controls.flush())
  }, [controls, uploadIfNeeded])

  const deactivate = useCallback(async () => {
    await uploadIfNeeded(await controls.deactivate())
  }, [controls, uploadIfNeeded])

  const finish = useCallback(async () => {
    if (finishing) return
    setFinishing(true)
    try {
      await deactivate()
    } finally {
      setFinishing(false)
    }
  }, [finishing, deactivate])

  const resetDocument = useCallback(async () => {
    acceptExportsRef.current = false
    uploadRevisionRef.current += 1
    uploadedBlobRef.current = null
    pendingStageRef.current = null
    liveStore.getState().removeAttachment(workspaceId, attachmentIdRef.current)
    try {
      await controls.cancel()
    } finally {
      acceptExportsRef.current = true
    }
  }, [controls, workspaceId])

  useEffect(() => {
    if (!active && controls.active) void deactivate()
  }, [active, controls.active, deactivate])

  return {
    ...drawing,
    finishing,
    finish,
    prepareForSend,
    resetDocument
  }
}
