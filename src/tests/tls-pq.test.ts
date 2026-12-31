import assert from 'node:assert'
import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:https'
import { connect } from 'node:net'
import { describe, it } from 'node:test'

import {
	concatenateUint8Arrays,
	makeTLSClient,
	PACKET_TYPE,
	parseClientHello,
	parseServerHello,
	SUPPORTED_NAMED_CURVES,
	type TLSConnectionOptions,
} from '@reclaimprotocol/tls'

import { X509Certificate } from '#src/server/utils/peculiar-x509.ts'
import { getDefaultTlsOptions } from '#src/utils/tls.ts'

const SERVER_KEY = readFileSync('./cert/private-key.pem')
const SERVER_CERT = readFileSync('./cert/public-cert.pem')

// X25519MLKEM768 hybrid ServerHello key_share = ML-KEM-768 ciphertext (1088B) + X25519 pubkey (32B)
const X25519MLKEM768_SERVER_SHARE_BYTES = 1088 + 32

function splitTlsRecords(buf: Uint8Array): Uint8Array[] {
	const records: Uint8Array[] = []
	let offset = 0
	while(offset + 5 <= buf.length) {
		const len = (buf[offset + 3] << 8) | buf[offset + 4]
		if(offset + 5 + len > buf.length) {
			break
		}

		records.push(buf.subarray(offset, offset + 5 + len))
		offset += 5 + len
	}

	return records
}

async function startHttpsServer(ecdhCurve: string, responseBody: string): Promise<{
	server: Server
	port: number
}> {
	const server = createServer(
		{
			key: SERVER_KEY,
			cert: SERVER_CERT,
			ecdhCurve,
			minVersion: 'TLSv1.3',
			maxVersion: 'TLSv1.3',
		},
		(_req, res) => {
			res.writeHead(200, {
				'Content-Type': 'text/plain',
				'Content-Length': Buffer.byteLength(responseBody).toString(),
				'Connection': 'close',
			})
			res.end(responseBody)
		}
	)

	await new Promise<void>((resolve, reject) => {
		server.once('error', reject)
		server.listen(0, '127.0.0.1', () => resolve())
	})

	const addr = server.address()
	if(!addr || typeof addr === 'string') {
		throw new Error('Failed to bind ephemeral port')
	}

	return { server, port: addr.port }
}

async function runTlsExchange(
	port: number,
	tlsOpts: Partial<TLSConnectionOptions>,
	path = '/pq-check'
) {
	const clientWireChunks: Uint8Array[] = []
	const serverWireChunks: Uint8Array[] = []
	let receivedAppData = ''
	let handshakeDone = false
	let tlsVersion: string | undefined
	let cipherSuite: string | undefined

	const socket = connect(port, '127.0.0.1')

	const result = await new Promise<{ error?: Error }>((resolve) => {
		let settled = false
		let recvChain = Promise.resolve()
		const finish = (error?: Error) => {
			if(settled) {
				return
			}

			settled = true
			socket.destroy()
			resolve({ error })
		}

		const tls = makeTLSClient({
			host: 'localhost',
			verifyServerCertificate: false,
			...getDefaultTlsOptions(),
			...tlsOpts,
			write({ header, content }) {
				const raw = concatenateUint8Arrays([header, content])
				clientWireChunks.push(raw)
				socket.write(raw)
			},
			onHandshake() {
				handshakeDone = true
				const meta = tls.getMetadata()
				tlsVersion = meta.version
				cipherSuite = meta.cipherSuite

				void tls.write(
					new TextEncoder().encode(
						`GET ${path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`
					)
				)
			},
			onApplicationData(data) {
				receivedAppData += new TextDecoder().decode(data)
			},
			onTlsEnd(err) {
				finish(err)
			},
		})

		socket.on('connect', () => {
			recvChain = recvChain.then(() => tls.startHandshake()).catch(finish)
		})
		socket.on('data', (chunk) => {
			const buf = new Uint8Array(chunk)
			serverWireChunks.push(buf)
			recvChain = recvChain.then(() => tls.handleReceivedBytes(buf)).catch(finish)
		})
		socket.on('error', finish)
		socket.on('close', () => {
			void recvChain.finally(() => finish())
		})
	})

	return {
		...result,
		handshakeDone,
		tlsVersion,
		cipherSuite,
		receivedAppData,
		clientRecords: splitTlsRecords(concatenateUint8Arrays(clientWireChunks)),
		serverRecords: splitTlsRecords(concatenateUint8Arrays(serverWireChunks)),
	}
}

describe('Post-Quantum TLS & Default TLS Options', () => {
	it('getDefaultTlsOptions includes X25519MLKEM768 and ZK-supported cipher suites', () => {
		const opts = getDefaultTlsOptions()
		assert.ok(opts.namedCurves, 'namedCurves should be defined')
		assert.ok(
			opts.namedCurves.includes('X25519MLKEM768'),
			'default namedCurves should include hybrid post-quantum X25519MLKEM768'
		)
		assert.deepStrictEqual(opts.namedCurves, SUPPORTED_NAMED_CURVES)

		assert.ok(opts.cipherSuites, 'cipherSuites should be defined')
		assert.ok(opts.cipherSuites.includes('TLS_CHACHA20_POLY1305_SHA256'))
		assert.ok(opts.cipherSuites.includes('TLS_AES_256_GCM_SHA384'))
		assert.ok(opts.cipherSuites.includes('TLS_AES_128_GCM_SHA256'))
		assert.strictEqual(opts.cipherSuites.length, 10)
	})

	it('peculiar-x509 wrapper loads reflect-metadata and parses PEM certificates', () => {
		assert.strictEqual(typeof Reflect.getMetadata, 'function')
		const cert = new X509Certificate(SERVER_CERT.toString('utf8'))
		assert.ok(cert.subject.length > 0)
		assert.ok(cert.notAfter instanceof Date)
	})

	it('completes hybrid post-quantum X25519MLKEM768 TLS 1.3 handshake and parses ServerHello key share', async() => {
		const payload = 'pq-x25519mlkem768-ok'
		const { server, port } = await startHttpsServer('X25519MLKEM768', payload)
		try {
			const res = await runTlsExchange(port, {
				namedCurves: ['X25519MLKEM768'],
				supportedProtocolVersions: ['TLS1_3'],
			})

			assert.strictEqual(res.error, undefined)
			assert.strictEqual(res.handshakeDone, true)
			assert.strictEqual(res.tlsVersion, 'TLS1_3')
			assert.ok(res.receivedAppData.includes(payload))

			// Parse raw ClientHello and ServerHello handshake records
			// using the same @reclaimprotocol/tls parsers used by processHandshake()
			const clientHelloRec = res.clientRecords.find(r => r[0] === PACKET_TYPE['HELLO'])
			assert.ok(clientHelloRec, 'ClientHello record should be present')
			const clientHello = parseClientHello(clientHelloRec.subarray(5))
			assert.strictEqual(clientHello.extensions.SERVER_NAME?.serverName, 'localhost')

			const serverHelloRec = res.serverRecords.find(r => r[0] === PACKET_TYPE['HELLO'])
			assert.ok(serverHelloRec, 'ServerHello record should be present')
			const serverHello = await parseServerHello(serverHelloRec.subarray(5 + 4))
			assert.strictEqual(serverHello.serverTlsVersion, 'TLS1_3')
			assert.ok(serverHello.publicKeyType, 'ServerHello should contain a key_share group')
			assert.strictEqual(serverHello.publicKeyType, 'X25519MLKEM768')
			assert.strictEqual(serverHello.publicKey?.length, X25519MLKEM768_SERVER_SHARE_BYTES)

			assert.ok(serverHello.extensions['KEY_SHARE'], 'ServerHello KEY_SHARE extension should be present')
		} finally {
			server.close()
		}
	})

	it('falls back cleanly to classical key exchange when server does not offer PQ groups', async() => {
		const payload = 'classical-fallback-ok'
		const { server, port } = await startHttpsServer('prime256v1', payload)
		try {
			const res = await runTlsExchange(port, {
				supportedProtocolVersions: ['TLS1_3'],
			})

			assert.strictEqual(res.error, undefined)
			assert.strictEqual(res.handshakeDone, true)
			assert.strictEqual(res.tlsVersion, 'TLS1_3')
			assert.ok(res.receivedAppData.includes(payload))

			const serverHelloRec = res.serverRecords.find(r => r[0] === PACKET_TYPE['HELLO'])
			assert.ok(serverHelloRec, 'ServerHello record should be present')
			const serverHello = await parseServerHello(serverHelloRec.subarray(5 + 4))
			assert.strictEqual(serverHello.publicKeyType, 'SECP256R1')
		} finally {
			server.close()
		}
	})

	it('rejects handshake when client requires X25519MLKEM768 but server only supports P-256', async() => {
		const { server, port } = await startHttpsServer('prime256v1', 'should-not-succeed')
		try {
			const res = await runTlsExchange(port, {
				namedCurves: ['X25519MLKEM768'],
				supportedProtocolVersions: ['TLS1_3'],
			})

			assert.strictEqual(res.handshakeDone, false)
			assert.ok(res.error, 'Expected TLS handshake failure on disjoint named curves')
		} finally {
			server.close()
		}
	})
})
