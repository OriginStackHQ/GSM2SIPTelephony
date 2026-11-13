# PLAN open question #1: no official Asterisk image. andrius/asterisk publishes
# Debian-based builds; the tag below is the verified pin (`ASTERISK_TAG` overrides
# it). VERIFY any bumped tag ships res_config_pgsql.so and chan_websocket.so
# (`asterisk -rx "module show like pgsql"`), otherwise build from source
# (--with-pgsql) and replace this FROM.
# PJSIP Realtime needs res_config_pgsql. Asterisk 22+ loads its config from
# res_pgsql.conf (the module name is res_config_pgsql.so, but the file was
# renamed); the old res_config_pgsql.conf is ignored and realtime stays down.
ARG ASTERISK_TAG=22.10.1_debian-trixie
FROM andrius/asterisk:${ASTERISK_TAG}

USER root
RUN apt-get update \
 && apt-get install -y --no-install-recommends gettext-base \
 && rm -rf /var/lib/apt/lists/*

COPY conf/ /etc/asterisk-templates/
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

EXPOSE 5060/udp 8088/tcp 10000-10100/udp
ENTRYPOINT ["/entrypoint.sh"]
