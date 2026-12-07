# Upstream ERC-8537 vectors and the material schema

Copied from `garyyang-finchip/agent-coevolution` (CC0-1.0) at commit `7b35de0e0bcf10de0f575b1857c45ab37750e739` (v0.2.0), the commit `vendor/LOCK.json` pins: `assets/erc-8537/vectors/vectors.json` (roles, codes, the seed commitments, the purposes, the material hashes, the interface id) and `assets/erc-8537/schemas/coevolution-material.schema.json` (the off-chain envelopes). `test/coevolution.test.ts` holds `src/core/coevolution.ts` to them; the vendored tree is not committed, so the test carries its own copy.
