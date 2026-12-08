#!/bin/sh
# Renders *.conf from /etc/asterisk-templates with the container environment,
# so secrets and addresses are not baked into the repo.
set -eu

# Asterisk treats `;` as the start of a comment, so a secret containing one
# would be silently truncated in the rendered .conf. Refuse to start instead.
for name in POSTGRES_PASSWORD ARI_PASSWORD MEDIA_EDGE_PASSWORD; do
  eval "value=\${$name:-}"
  case "$value" in
    *';'*)
      echo "error: $name must not contain ';' (Asterisk .conf comment)" >&2
      exit 1
      ;;
  esac
done

# Recording files are written here and read (then removed) by the control API,
# which runs as a different user in another container: keep the shared volume
# writable by both.
mkdir -p /var/spool/asterisk/recording
chmod 0777 /var/spool/asterisk/recording

VARS='${ASTERISK_EXTERNAL_ADDRESS} ${ARI_USER} ${ARI_PASSWORD} ${POSTGRES_HOST} ${POSTGRES_USER} ${POSTGRES_PASSWORD} ${POSTGRES_DB} ${MEDIA_EDGE_URI} ${MEDIA_EDGE_USER} ${MEDIA_EDGE_PASSWORD} ${MEDIA_EDGE_TLS_ENABLED} ${MEDIA_EDGE_VERIFY_CERT}'
for f in /etc/asterisk-templates/*.conf; do
  envsubst "$VARS" < "$f" > "/etc/asterisk/$(basename "$f")"
done
exec asterisk -f -vvv
