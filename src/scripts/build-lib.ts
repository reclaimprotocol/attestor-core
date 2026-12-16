import * as esbuild from 'esbuild'

await esbuild.build({
	entryPoints: [
		// The Node entry sets a default crypto backend, then re-exports index.ts
		{ in: 'src/setup-node.ts', out: 'index' },
		{ in: 'src/external-rpc/index.ts', out: 'external-rpc/index' },
	],
	outdir: 'lib',
	format: 'esm',
	platform: 'node',
	target: 'es2022',
	bundle: true,
	splitting: false,
	external: [
		'@reclaimprotocol/tls',
		'@reclaimprotocol/zk-symmetric-crypto',
		'@bufbuild/protobuf',
		'@peculiar/asn1-schema',
		'@peculiar/asn1-x509',
		'@peculiar/webcrypto',
		'@peculiar/x509',
		'ajv',
		'bs58',
		'canonicalize',
		'cbor-x',
		'dotenv',
		'elastic-apm-node',
		'esprima-next',
		'ethers',
		'https-proxy-agent',
		'ip-address',
		'jsonpath-plus',
		'koffi',
		'p-queue',
		'parse5',
		'pino',
		're2',
		'reflect-metadata',
		'serve-static',
		'snarkjs',
		'ws',
		'xpath',
	],
})

console.log('Built lib/')
