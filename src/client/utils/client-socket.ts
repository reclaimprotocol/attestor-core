import { encodeBase64 } from 'ethers'

import { DEFAULT_METADATA, DEFAULT_RPC_TIMEOUT_MS, MAX_WS_INIT_QUERY_LENGTH } from '#src/config/index.ts'
import type { InitResponse, RPCMessage } from '#src/proto/api.ts'
import { RPCMessages } from '#src/proto/api.ts'
import type { IAttestorClient, IAttestorClientCreateOpts, RPCEvent, RPCRequestData, RPCResponseData, RPCType } from '#src/types/index.ts'
import { AttestorError, generateRpcMessageId, getRpcRequest, getRpcRequestType, logger as LOGGER, packRpcMessages } from '#src/utils/index.ts'
import { AttestorSocket } from '#src/utils/socket-base.ts'
import { makeWebSocket as defaultMakeWebSocket } from '#src/utils/ws.ts'

export class AttestorClient extends AttestorSocket implements IAttestorClient {

	private waitForInitPromise: Promise<void>

	public initResponse?: InitResponse

	constructor({
		url,
		initMessages = [],
		signatureType = DEFAULT_METADATA.signatureType,
		logger = LOGGER,
		authRequest,
		makeWebSocket = defaultMakeWebSocket
	}: IAttestorClientCreateOpts) {
		const initRequest = {
			...DEFAULT_METADATA,
			signatureType,
			auth: authRequest
		}
		url = new URL(url.toString())
		let msg = packRpcMessages({ initRequest }, ...initMessages)
		setUrlMessages(url, msg)

		// the init messages may carry a full TLS ClientHello, which can
		// push the URL past the limits of proxies/WAFs in front of the
		// attestor (e.g. with a post-quantum key share). In that case,
		// only send the init request in the URL, and the rest once the
		// client is initialised -- same as when a client is reused.
		let deferredMessages: Partial<RPCMessage>[] = []
		if(initMessages.length && url.search.length > MAX_WS_INIT_QUERY_LENGTH) {
			deferredMessages = initMessages
			msg = packRpcMessages({ initRequest })
			setUrlMessages(url, msg)
		}

		super(
			makeWebSocket(url) as WebSocket,
			initRequest,
			logger
		)

		const initReqId = msg.messages[0].id
		this.waitForInitPromise = this
			.waitForResponse<'init'>(initReqId, DEFAULT_RPC_TIMEOUT_MS)
			.then(res => {
				logger.info('client initialised')
				this.isInitialised = true
				this.initResponse = res
			})
		// swallow the error if anything bad happens, and we've no
		// catch block to handle it
		this.waitForInitPromise
			.catch(() => { })

		if(deferredMessages.length) {
			logger.debug(
				{ count: deferredMessages.length },
				'init messages too large for URL, sending after init'
			)
			this.waitForInitPromise
				.then(() => this.sendDeferredInitMessages(deferredMessages))
				.catch(async err => {
					logger.error({ err }, 'error in deferred init msgs')
					// the attestor terminates the connection when an init
					// message sent in the URL fails, keep the same behaviour
					// so a failed client isn't reused
					if(!this.isClosed) {
						await this.terminateConnection(err)
							.catch(() => { })
					}
				})
		}

		this.addEventListener('connection-terminated', ev => (
			logger.info({ err: ev.data }, 'connection terminated')
		))
	}

	async rpc<T extends RPCType>(
		type: T,
		request: Partial<RPCRequestData<T>>,
		timeoutMs: number = DEFAULT_RPC_TIMEOUT_MS
	) {
		const msgId = generateRpcMessageId()
		this.logger.debug({ type, id: msgId }, 'sending rpc request')
		const now = Date.now()
		try {
			const rslt = this.waitForResponse<T>(msgId, timeoutMs)
			await this.sendMessage({ id: msgId, [getRpcRequestType(type)]: request })

			return await rslt
		} finally {
			const timeTakenMs = Date.now() - now
			this.logger.debug({ type, timeTakenMs }, 'received rpc response')
		}
	}

	waitForResponse<T extends RPCType>(
		id: number,
		timeoutMs: number = DEFAULT_RPC_TIMEOUT_MS
	) {
		if(this.isClosed) {
			throw new AttestorError(
				'ERROR_NETWORK_ERROR',
				'Client connection already closed'
			)
		}

		// setup a promise to wait for the response
		return new Promise<RPCResponseData<T>>((resolve, reject) => {
			const handler = (event: RPCEvent<'rpc-response'>) => {
				if(event.data.id !== id) {
					return
				}

				removeHandlers()
				if('error' in event.data) {
					reject(event.data.error)
					return
				}

				// @ts-expect-error
				resolve(event.data.data)
			}

			const terminateHandler = (event: RPCEvent<'connection-terminated'>) => {
				removeHandlers()
				// if the connection was terminated, reject the promise
				// but update the error code to reflect the network error
				if(event.data.code === 'ERROR_NO_ERROR') {
					reject(
						new AttestorError(
							'ERROR_NETWORK_ERROR',
							event.data.message,
							event.data.data
						)
					)
					return
				}

				reject(event.data)
			}

			const timeout = setTimeout(() => {
				removeHandlers()
				reject(
					new AttestorError(
						'ERROR_TIMEOUT',
						`RPC request timed out after ${timeoutMs}ms`,
						{ id }
					)
				)
			}, timeoutMs)

			const removeHandlers = () => {
				clearTimeout(timeout)
				this.removeEventListener('rpc-response', handler)
				this.removeEventListener('connection-terminated', terminateHandler)
			}

			this.addEventListener('rpc-response', handler)
			this.addEventListener('connection-terminated', terminateHandler)
		})
	}

	/**
	 * Sends init messages that didn't fit in the URL,
	 * and waits for the responses to any requests among them
	 */
	private async sendDeferredInitMessages(msgs: Partial<RPCMessage>[]) {
		const withIds = msgs.map(msg => ({
			...msg,
			id: msg.id || generateRpcMessageId()
		}))
		const responses = Promise.all(
			withIds
				.filter(msg => getRpcRequest(msg as RPCMessage)?.direction === 'request')
				.map(msg => this.waitForResponse(msg.id))
		)
		// avoid an unhandled rejection if sending fails first
		responses.catch(() => { })

		await this.sendMessage(...withIds)
		await responses
	}

	waitForInit = () => {
		if(this.isClosed) {
			throw new AttestorError(
				'ERROR_NETWORK_ERROR',
				'Client connection already closed'
			)
		}

		return this.waitForInitPromise
	}
}

function setUrlMessages(url: URL, msg: RPCMessages) {
	url.searchParams.set(
		'messages',
		encodeBase64(RPCMessages.encode(msg).finish())
	)
}
