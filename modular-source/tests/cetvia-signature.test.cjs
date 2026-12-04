const assert = require('node:assert/strict')
const test = require('node:test')
const { createCetviaSignatureReader } = require('../electron/cetvia-signature.cjs')

test('development builds do not run Windows signature verification', async () => {
  const read = createCetviaSignatureReader({
    version: '0.1.4',
    packaged: false,
    run() { assert.fail('development builds must not spawn Windows PowerShell') },
  })

  assert.deepEqual(await read(), {
    version: '0.1.4',
    status: 'NotApplicable',
    publisher: null,
    thumbprint: null,
    selfIssued: false,
  })
})

test('About caches the actual publisher and preserves an unverified Windows status', {
  skip: process.platform !== 'win32',
}, async () => {
  const executable = "D:\\签名样本\\Cetvia.exe"
  const thumbprint = '8bc5418f14ea93f11a29784aa7f9c94914b26b7d'
  let calls = 0
  const read = createCetviaSignatureReader({
    version: '0.1.4',
    packaged: true,
    executable,
    async run(command, args, options) {
      calls += 1
      assert.match(command, /System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i)
      assert.equal(options.windowsHide, true)
      assert.equal(options.env.CETVIA_SIGNATURE_EXE, executable)
      assert.equal(args.join(' ').includes(executable), false)
      return {
        stdout: JSON.stringify({
          status: 'UnknownError',
          publisher: 'Cetvia Test Publisher',
          thumbprint,
          selfIssued: true,
        }),
      }
    },
  })

  const first = read()
  assert.equal(read(), first)
  assert.deepEqual(await first, {
    version: '0.1.4',
    status: 'UnknownError',
    publisher: 'Cetvia Test Publisher',
    thumbprint: thumbprint.toUpperCase(),
    selfIssued: true,
  })
  assert.equal(calls, 1)
})
