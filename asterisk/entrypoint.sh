#!/bin/sh
# Renders *.conf from /etc/asterisk-templates with the container environment,
# so secrets and addresses are not baked into the repo.
set -eu
VARS='${ASTERISK_EXTERNAL_ADDRESS} ${ARI_USER} ${ARI_PASSWORD} ${POSTGRES_HOST} ${POSTGRES_USER} ${POSTGRES_PASSWORD} ${POSTGRES_DB} ${BOT_WS_URI} ${BOT_WS_USER} ${BOT_WS_PASSWORD} ${BOT_WS_TLS_ENABLED}'
for f in /etc/asterisk-templates/*.conf; do
  envsubst "$VARS" < "$f" > "/etc/asterisk/$(basename "$f")"
done
exec asterisk -f -vvv
