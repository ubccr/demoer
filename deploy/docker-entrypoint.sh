#!/bin/sh
set -e

demoer migrate
exec demoer "$@"
