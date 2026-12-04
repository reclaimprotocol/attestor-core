import assert from 'node:assert'
import { describe, it } from 'node:test'

import { decodeBase64 } from 'ethers'

import { AttestorClient } from '#src/client/index.ts'
import { MAX_WS_INIT_QUERY_LENGTH } from '#src/config/index.ts'
import type { RPCMessage } from '#src/proto/api.ts'
import { RPCMessages } from '#src/proto/api.ts'
import { logger } from '#src/utils/index.ts'

// never connects, just captures the URL the client opens
class FakeWebSocket extends EventTarget {
	readonly CONNECTING = 0
	readonly OPEN = 1
	readonly CLOSING = 2
	readonly CLOSED = 3
	readyState = 0
	send() {}
	close() {}
}

describe('Attestor Client Init URL', () => {
	it('should send small init messages in the URL', () => {
		const url = createClient([tunnelMessage(100)])
		const messages = decodeUrlMessages(url)
		assert.equal(messages.length, 2)
		assert.ok(messages[0].initRequest)
		assert.ok(messages[1].tunnelMessage)
	})

	// e.g. a TLS ClientHello with a post-quantum key share would
	// otherwise exceed the query string limit of proxies & WAFs
	it('should keep large init messages out of the URL', () => {
		const url = createClient([tunnelMessage(2000)])
		assert.ok(url.search.length <= MAX_WS_INIT_QUERY_LENGTH)
		const messages = decodeUrlMessages(url)
		assert.equal(messages.length, 1)
		assert.ok(messages[0].initRequest)
	})
})

function createClient(initMessages: Partial<RPCMessage>[]) {
	let url: URL | undefined
	new AttestorClient({
		url: 'wss://attestor.example.com/ws',
		initMessages,
		logger,
		makeWebSocket(u) {
			url = new URL(u.toString())
			return new FakeWebSocket() as unknown as WebSocket
		},
	})

	return url!
}

function tunnelMessage(size: number): Partial<RPCMessage> {
	return {
		tunnelMessage: { tunnelId: 1, message: new Uint8Array(size).fill(1) }
	}
}

function decodeUrlMessages(url: URL) {
	const b64 = url.searchParams.get('messages')!
	return RPCMessages.decode(decodeBase64(b64)).messages
}
