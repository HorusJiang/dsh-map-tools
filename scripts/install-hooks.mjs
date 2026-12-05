#!/usr/bin/env node
/**
 * Install the pre-commit secret guard into this repository's git hooks.
 *
 * Writes .git/hooks/pre-commit (git-native hook, no husky dependency). Runs
 * on `postinstall` for contributors, but only inside a git working tree —
 * consumers who install dsh-map-tools from npm never get it.
 */

import { existsSync, mkdirSync, writeFileSync, chmodSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = join(__dirname, '..')
const gitDir = join(root, '.git')

if (!existsSync(gitDir)) {
  console.log('[install-hooks] not a git working tree; skipping pre-commit hook install')
  process.exit(0)
}

const hookPath = join(gitDir, 'hooks', 'pre-commit')
// 钩子**必须**用相对路径，不能用 `join(root, …)` 的绝对路径。
//
// git 在执行钩子前会把工作目录切到仓库根，所以 `scripts/check-secrets.mjs`
// 总是可解析的。而绝对路径会把仓库所在目录写进钩子文件——仓库放在含中文的路径
// 下时（本项目就在 `…/代码与插件/…`），`sh` 在 Windows 上按系统 locale 解释这行，
// UTF-8 写出的中文路径变成乱码，commit 直接以 `MODULE_NOT_FOUND` 失败，
// 而且报错与"密钥检查"毫无关系，很容易被误判成守卫本身坏了。
const hook = `#!/bin/sh
# Installed by dsh-map-tools scripts/install-hooks.mjs — secret-leak guard.
# Runs scripts/check-secrets.mjs on staged files; refuses the commit on a hit.
# Path is relative on purpose: git runs hooks from the repo root, and an absolute
# path breaks when the checkout lives under a non-ASCII directory on Windows.
node "scripts/check-secrets.mjs"
`

try {
  mkdirSync(join(gitDir, 'hooks'), { recursive: true })
  writeFileSync(hookPath, hook, { mode: 0o755 })
  if (process.platform !== 'win32') chmodSync(hookPath, 0o755)
  console.log(`[install-hooks] ✅ pre-commit hook installed: ${hookPath}`)
} catch (error) {
  console.error(`[install-hooks] ❌ failed to install hook: ${error}`)
  process.exit(1)
}
