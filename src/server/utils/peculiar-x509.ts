// @peculiar/x509 (via tsyringe) needs the Reflect metadata polyfill
// to be loaded before it. x509 < 2.0 imported it internally, newer
// versions expect the consumer to load it.
// Kept in its own module so import sorting can't reorder the two:
// ES modules evaluate their imports in source order.
import 'reflect-metadata'

export * from '@peculiar/x509'
