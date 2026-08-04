# Vendored Compose specification schema

`compose-spec.json` drives completion, hover documentation and validation in the
compose editor.

| | |
|---|---|
| Upstream | https://github.com/compose-spec/compose-spec |
| File | `schema/compose-spec.json` |
| Commit | `11296e387ba76c77db1db768b9153a4304a3c9bd` |
| Retrieved | 2026-07-30 |
| Licence | Apache-2.0 — see `compose-spec.LICENSE` |

## Why it is committed rather than fetched

The build must work with no network. Packaged builds run from a clean checkout
and produce a deb, an rpm and a container image, and an air-gapped operator must
be able to build the same artefacts. A build step that reaches the network would
break both.

## How to update it

Run the refresh script and read the diff before committing:

```sh
./scripts/update-compose-schema.sh
```

The script only writes the file and prints the difference. It is deliberately
not wired into `pnpm build`, `scripts/build-sea.sh`, or CI, so no automated
build can ever depend on the network.

Update the commit hash and date in the table above when you refresh it.
