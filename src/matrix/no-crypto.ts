/**
 * Stands in for the encryption part of matrix-js-sdk in the build
 * (`vite.config.ts` points the imports of `rust-crypto` and of the WASM package
 * here). The rooms are not encrypted and the server refuses encryption, so the
 * app never initialises it; without this module the build would still ship
 * five megabytes of WebAssembly that nobody loads.
 */
const refuse = (): never => {
  throw new Error('Encryption is not part of the chat app');
};

export const initRustCrypto = refuse;
export const preloadRustCrypto = refuse;
