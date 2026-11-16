#!/bin/sh
# Container entrypoint: apply pending DB migrations, then run the server.
set -e

demoer migrate
exec demoer "$@"
