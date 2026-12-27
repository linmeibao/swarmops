# Third-party components in the release package

SwarmOps itself is MIT licensed. Third-party components retain their own licenses. Their inclusion does not imply endorsement by their authors.

## Official MCP SDK bundle

The release build bundles the official `@modelcontextprotocol/sdk@1.32.1` and the dependencies actually included in its JavaScript input graph. SwarmOps does not replace or reimplement the MCP protocol.

The generated inventory and retained complete license/notice texts are shipped with the compiled SDK:

- [Bundled dependency inventory](<dist/mcp/bundled-dependencies.json>)
- [Complete dependency licenses and notices](<dist/mcp/THIRD-PARTY-LICENSES.txt>)

These are release-build artifacts. A release must retain them; the build fails if a bundled dependency has no license or notice file. The build tool is a development dependency, not an installation requirement for plugin users.

## MongoDB zstd binding 7.0.0

The package carries the official N-API 9 release binaries for the Windows x64 and Intel macOS targets. At runtime SwarmOps loads only the asset matching the current supported platform, never a binary from the user's PATH or another project. Additional platforms are not claimed as tested by the presence of an architecture slice in a universal binary.

The original binding JavaScript is copied byte-for-byte; its filename alone is changed from `lib/index.js` to `lib/index.cjs` for CommonJS isolation inside this ESM package. SwarmOps' own loader selects the fixed platform asset. No install-time binary download, compilation or global script approval is performed by SwarmOps.

- Upstream: [mongodb-js/zstd](https://github.com/mongodb-js/zstd/tree/v7.0.0)
- Official artifacts and published digests: [v7.0.0 release assets](https://github.com/mongodb-js/zstd/releases/expanded_assets/v7.0.0)
- [Source URLs, archive and extracted binary SHA-256 values](<vendor/zstd/manifest.json>)
- [MongoDB binding Apache-2.0 license](<vendor/zstd/LICENSE-MONGODB-APACHE-2.0.txt>)

The binding's package metadata identifies Zstandard 1.5.6. Its upstream software is distributed here under the BSD license option:

- [Retained Zstandard BSD license](<vendor/zstd/LICENSE-ZSTANDARD-BSD.txt>)
- [Upstream Zstandard v1.5.6 license](https://github.com/facebook/zstd/blob/v1.5.6/LICENSE)

The native addon also includes the header-only Node-API C++ wrapper, `node-addon-api`, under MIT. The upstream zstd 7.0.0 build manifest declares `^8.5.0`; the exact resolved header version used for the official prebuilt artifact has not been independently established. This attribution does not assert that the local development installation supplied the official release build. We retain the upstream declared-baseline license in full:

- [Node.js API collaborators' MIT license](<vendor/zstd/LICENSE-NODE-ADDON-API-MIT.md>)
- [Upstream tagged license source](https://github.com/nodejs/node-addon-api/blob/v8.5.0/LICENSE.md)

The native binary bytes are unmodified from the official release archives. Release archive hash verification, package integrity checks, same-runtime loading and multi-frame log tests are separate gates; a hash match alone is not a claim of runtime acceptance.
