import { Database, SQLiteError } from 'bun:sqlite'
import { existsSync, mkdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { workspaceAddress, type RemoteWorkspaceTarget } from '@/lib/workspace-config'
import { presentationSchema, type WorkspacePresentation } from './remote-presentation'

type CachedThumbnail = { mime: string; bytes: Uint8Array<ArrayBuffer> }

// One store per visitor reference. Reading the list never loads image bytes.
// All methods close the database before returning. Network requests happen outside it.
export function remoteWorkspaceCache(workspacePath: string, remote: RemoteWorkspaceTarget) {
  const dir = join(workspacePath, '.moi', '.cache')
  const path = join(dir, 'remote-workspace.sqlite')
  const address = workspaceAddress(remote.workspace_id, remote.user_id)

  function read<T>(select: (db: Database) => T) {
    try {
      if (!existsSync(path)) return
      using db = new Database(path, { readonly: true })
      return select(db)
    } catch {
      // The next successful refresh can recreate a missing or unreadable cache.
      return undefined
    }
  }

  function write(update: (db: Database) => void) {
    // Don't recreate a workspace removed while its owner was waking.
    try {
      mkdirSync(dir)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    function commit() {
      using db = new Database(path, { create: true })
      db.transaction(() => {
        db.run(
          'CREATE TABLE IF NOT EXISTS entries (address TEXT, key TEXT, value BLOB NOT NULL, mime TEXT, position INTEGER, PRIMARY KEY(address, key))'
        )
        db.run('DELETE FROM entries WHERE address != ?', [address])
        update(db)
      })()
    }
    try {
      commit()
    } catch (error) {
      if (
        !(error instanceof SQLiteError) ||
        !(error.code === 'SQLITE_NOTADB' || error.code?.startsWith('SQLITE_CORRUPT'))
      )
        throw error
      // Only a confirmed corrupt derived database is discarded. Busy or read-only
      // databases keep their data and report the write failure.
      unlinkSync(path)
      commit()
    }
  }

  return {
    readPresentation() {
      return read(db => {
        const row = db
          .query<{ value: string }, [string]>(
            "SELECT value FROM entries WHERE address = ? AND key = 'details'"
          )
          .get(address)
        return row ? presentationSchema.parse(JSON.parse(row.value)) : undefined
      })
    },
    savePresentation(details: WorkspacePresentation) {
      write(db =>
        db.run("INSERT OR REPLACE INTO entries(address, key, value) VALUES (?, 'details', ?)", [
          address,
          JSON.stringify(details)
        ])
      )
    },
    thumbnailSources() {
      return (
        read(db =>
          db
            .query<{ key: string }, [string]>(
              'SELECT key FROM entries WHERE address = ? AND position IS NOT NULL ORDER BY position'
            )
            .all(address)
            .map(row => row.key)
        ) ?? []
      )
    },
    readThumbnail(source: string) {
      return read(
        db =>
          db
            .query<CachedThumbnail, [string, string]>(
              'SELECT mime, value AS bytes FROM entries WHERE address = ? AND key = ? AND position IS NOT NULL'
            )
            .get(address, source) ?? undefined
      )
    },
    saveThumbnails(sources: string[], downloads: Map<string, CachedThumbnail>) {
      write(db => {
        db.run(
          'DELETE FROM entries WHERE position IS NOT NULL AND key NOT IN (SELECT value FROM json_each(?))',
          [JSON.stringify(sources)]
        )
        for (const [position, source] of sources.entries()) {
          const image = downloads.get(source)
          if (image) {
            db.run(
              'INSERT OR REPLACE INTO entries(address, key, value, mime, position) VALUES (?, ?, ?, ?, ?)',
              [address, source, image.bytes, image.mime, position]
            )
          } else if (
            !db
              .query('UPDATE entries SET position = ? WHERE address = ? AND key = ?')
              .run(position, address, source).changes
          ) {
            throw new Error('Cached thumbnail disappeared during refresh')
          }
        }
      })
    }
  }
}
