#!/bin/sh
# Container entrypoint: apply pending DB migrations, then run the server.
set -e

/usr/bin/demoer migrate
exec /usr/bin/demoer "$@"
