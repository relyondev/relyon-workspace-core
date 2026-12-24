#!/bin/sh
cd "$(dirname "$0")/.." && [ "$(docker compose ps --format '{{.Health}}' | grep -c '^healthy$')" -ge 3 ]
