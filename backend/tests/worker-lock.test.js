import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { lstat, readFile, unlink, writeFile } from 'node:fs/promises'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import prisma from '../src/config/database.js'
import { acquireWorkerLock } from '../src/worker.js'

afterAll(() => prisma.$disconnect())

const unix = it.skipIf(process.platform === 'win32')
const uniqueName = () => 'rce-' + randomUUID().slice(0, 16)
const close = lock => new Promise(resolve => lock.close(resolve))

async function checkListener(lock) {
  const client = net.createConnection(lock.address())
  try {
    await once(client, 'connect')
  } finally {
    client.destroy()
  }
}

it('rejects an active lock without disrupting the listener', async () => {
  const name = uniqueName()
  const lock = await acquireWorkerLock(name)
  try {
    await expect(acquireWorkerLock(name)).rejects.toMatchObject({ code: 'EADDRINUSE' })
    await checkListener(lock)
  } finally {
    await close(lock)
  }
})

it('releases the lock on clean shutdown and allows independent names', async () => {
  const name = uniqueName()
  const lock = await acquireWorkerLock(name)
  try {
    await close(await acquireWorkerLock(name + '-other'))
  } finally {
    await close(lock)
  }
  await close(await acquireWorkerLock(name))
})

async function race(name) {
  const results = await Promise.allSettled(Array.from({ length: 4 }, () => acquireWorkerLock(name)))
  const winners = results.filter(result => result.status === 'fulfilled')
  try {
    expect(winners).toHaveLength(1)
    for (const result of results) {
      if (result.status === 'rejected') expect(result.reason.code).toBe('EADDRINUSE')
    }
    await checkListener(winners[0].value)
  } finally {
    await Promise.all(winners.map(result => close(result.value)))
  }
}

it('allows exactly one concurrent startup', () => race(uniqueName()))

function crash(path) {
  const child = spawnSync(process.execPath, ['-e',
    "require('node:net').createServer().listen(process.argv[1], () => process.kill(process.pid, 'SIGKILL'))", path])
  expect(child.signal).toBe('SIGKILL')
}

unix('recovers a crashed worker socket once under concurrent startup', async () => {
  const name = uniqueName()
  const path = join(tmpdir(), name + '.sock')
  crash(path)
  expect((await lstat(path)).isSocket()).toBe(true)
  await race(name)
  await expect(lstat(path)).rejects.toMatchObject({ code: 'ENOENT' })
})

unix('keeps the socket on an inconclusive probe error', async () => {
  const name = uniqueName()
  const path = join(tmpdir(), name + '.sock')
  crash(path)
  const probe = vi.spyOn(net, 'createConnection').mockImplementationOnce(() => {
    const socket = new net.Socket()
    queueMicrotask(() => socket.destroy(Object.assign(new Error('Denied'), { code: 'EACCES' })))
    return socket
  })
  try {
    await expect(acquireWorkerLock(name)).rejects.toMatchObject({ code: 'EACCES' })
    expect((await lstat(path)).isSocket()).toBe(true)
  } finally {
    probe.mockRestore()
    await unlink(path)
  }
})

unix('leaves unrelated files untouched', async () => {
  const name = uniqueName()
  const path = join(tmpdir(), name + '.sock')
  await writeFile(path, 'marker', { flag: 'wx' })
  try {
    await expect(acquireWorkerLock(name)).rejects.toMatchObject({ code: 'EADDRINUSE' })
    expect(await readFile(path, 'utf8')).toBe('marker')
  } finally {
    await unlink(path)
  }
})
