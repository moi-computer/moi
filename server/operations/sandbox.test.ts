import { expect, spyOn, test } from 'bun:test'
import { chmod, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as config from '../app-config'
import { clearScratch, spawnShell } from './sandbox'

test.skipIf(process.env.MOI_TEST_BWRAP !== '1')(
  'managed shell resolves tools and its own account with empty procfs',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'moi-shell-'))
    const launcher = join(root, 'agent-run')
    const original = config.getAppConfig()
    const settings = spyOn(config, 'getAppConfig').mockReturnValue({
      ...original,
      agentLauncher: launcher
    })
    try {
      await symlink(Bun.which('bwrap')!, join(root, 'bwrap'))
      await Bun.write(
        launcher,
        `#!/bin/sh
test "$1" = /usr/bin/bwrap || exit 1
shift
for arg do
  if [ "$arg" = --proc ]; then exit 1; fi
done
exec "$(dirname "$0")/bwrap" "$@"
`
      )
      await chmod(launcher, 0o755)
      const child = spawnShell(
        'runtime',
        root,
        `set -e
test -z "$(ls -A /proc)"
which awk
if [ -L /usr/bin/cc ]; then cc --version >/dev/null; fi
if [ -L /usr/bin/lzma ]; then lzma --version >/dev/null; fi
if [ -L /usr/bin/nawk ]; then nawk 'BEGIN { exit 0 }'; fi
printf 'item 21\\n' | awk '{print 2 * $2}'
whoami
id -gn
python3 -c 'import os, pwd, grp, zipfile
user = pwd.getpwuid(os.getuid())
assert user.pw_dir == os.environ["HOME"]
assert user.pw_gid == os.getgid()
assert grp.getgrgid(user.pw_gid).gr_name == user.pw_name
with zipfile.ZipFile("sample.zip", "w") as z: z.writestr("sample.txt", "fixture")'
unzip -q sample.zip -d /tmp
node -e 'console.log(require("fs").readFileSync("/tmp/sample.txt", "utf8"), require("os").userInfo().username)'`
      )
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text()
      ])
      expect(stderr).toBe('')
      expect(code).toBe(0)
      expect(stdout).toBe('/usr/bin/awk\n42\nagent\nagent\nfixture agent\n')
    } finally {
      settings.mockRestore()
      clearScratch('runtime')
      await rm(root, { recursive: true, force: true })
    }
  }
)
