import { crypto, setCryptoImplementation } from '@reclaimprotocol/tls'
import { webcryptoCrypto } from '@reclaimprotocol/tls/webcrypto'

/**
 * Node entry of the package (`lib/index.js`). `@reclaimprotocol/tls` ships an
 * empty crypto backend, and attestor-core reads the copy it resolves itself,
 * which a caller can't always reach: when npm installs two tls copies, the
 * caller sets up its own copy and attestor-core fails with
 * `crypto.randomBytes is not a function`. Default to Node's webcrypto here,
 * unless a backend was already set; a caller can still replace it through
 * the `tls` export (`tls.setCryptoImplementation(...)`).
 *
 * The browser and JSC bundles set their own backend in
 * `external-rpc/setup-browser.ts` and `external-rpc/setup-jsc.ts`, so this
 * file is only the Node entry and is not imported by `index.ts`.
 */
if(!crypto.randomBytes) {
	setCryptoImplementation(webcryptoCrypto)
}

export * from '#src/index.ts'
