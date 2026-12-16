import assert from 'node:assert'
import { execFileSync } from 'node:child_process'
import { describe, it } from 'node:test'

// The test runner preloads mocks.ts, which sets a crypto backend, so the Node
// entry is checked in a fresh process that loads nothing else.
describe('Node entry', () => {

	it('should set a default crypto backend', () => {
		const out = runFresh(`
			import { tls, generateRpcMessageId } from '#src/setup-node.ts'
			console.log(typeof tls.crypto.randomBytes, typeof generateRpcMessageId())
		`)
		assert.equal(out, 'function number')
	})

	it('should keep a backend set before it loads', () => {
		const out = runFresh(`
			import { setCryptoImplementation } from '@reclaimprotocol/tls'
			import { pureJsCrypto } from '@reclaimprotocol/tls/purejs-crypto'
			setCryptoImplementation(pureJsCrypto)
			const { tls } = await import('#src/setup-node.ts')
			console.log(tls.crypto.randomBytes === pureJsCrypto.randomBytes)
		`)
		assert.equal(out, 'true')
	})
})

function runFresh(source: string) {
	return execFileSync(
		process.execPath,
		['--experimental-strip-types', '--input-type=module', '-e', source],
		{ cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' } },
	).trim()
}
